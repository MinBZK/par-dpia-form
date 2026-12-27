import { config } from '../config.js'
import { db } from '../db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../db/schema.js'
import { eq, and, lte, asc, sql } from 'drizzle-orm'
import { rebuildCacheKey, getCachedRebuild, setCachedRebuild } from './rebuildStateCache.js'
import { giveRebuildTurn, RebuildAbandoned, takeRebuildTurn } from './rebuildTurns.js'
import { answersById, isParentLink, type HeldAnswer } from './answersById.js'
import { buildInstanceId, parseFieldUrn, parseInstanceId } from './fieldId.js'
import { unwrapLegacyState } from './legacyState.js'
import { STATE_BODY_LIMIT } from './routeSchemas.js'

/**
 * Rebuild the full assessment state by replaying edits from version 1 up to `upToVersion`.
 * Used for version restore — normal reads use cachedState on the instance.
 *
 * Falls back to cachedState if no edits exist (legacy data created before
 * the initial_state edit was introduced).
 *
 * `opts.immutable` marks a rebuild of a frozen (older-than-current) version as
 * cacheable, so repeated views of the same historical version skip the replay.
 *
 * Throws ReplayTooLong for a history with more edits or more bytes of field ids
 * and values than a rebuild may read, before any is read, and for one that
 * takes more steps or more time than rebuildLimits gives a rebuild. The edits
 * after the one that ends a replay are not read. A statement that the database
 * ends for its time counts as time that ran out, and so does a connection that
 * answers nothing until rebuildLimits.graceMs after that time.
 *
 * A version that is not in the cache waits for its turn to rebuild: see
 * takeRebuildTurn for what it throws when it gets none. `opts.user` is who
 * asks, and rebuilds without one share a turn. When `opts.signal` aborts, the
 * rebuild throws RebuildAbandoned before it reads its next batch. `opts.now`
 * is the clock, in milliseconds.
 */
export async function rebuildState(
  assessmentInstanceId: string,
  upToVersion: number,
  opts: { immutable?: boolean; now?: () => number; user?: string; signal?: AbortSignal } = {},
): Promise<unknown> {
  const cacheKey = rebuildCacheKey(assessmentInstanceId, upToVersion)
  if (opts.immutable) {
    const cached = getCachedRebuild(cacheKey)
    if (cached !== undefined) return cached
  }

  const user = opts.user ?? ''
  await takeRebuildTurn(user, opts.signal)
  const now = opts.now ?? (() => performance.now())
  let rebuilt: { state: unknown; replayed: boolean }
  let late: ReturnType<typeof setTimeout> | undefined
  try {
    // A connection that went silent answers no statement and ends none. The
    // turn comes back all the same: what still runs then ends at its next
    // look at the clock, or with its connection.
    rebuilt = await Promise.race([
      readAndReplay(assessmentInstanceId, upToVersion, { now, deadline: now() + rebuildLimits.ms, signal: opts.signal }),
      new Promise<never>((_resolve, reject) => {
        late = setTimeout(() => reject(new ReplayTooLong('time')), rebuildLimits.ms + rebuildLimits.graceMs)
      }),
    ])
  } finally {
    clearTimeout(late)
    giveRebuildTurn(user)
  }

  // Only cache the deterministic replay result, never the cachedState fallback
  // (that path depends on the mutable instance state).
  if (opts.immutable && rebuilt.replayed) setCachedRebuild(cacheKey, rebuilt.state)

  return rebuilt.state
}

// The database ended a statement for its time. The code is query_canceled,
// which a statement that an operator cancelled gets too.
export function endedForItsTime(error: unknown): boolean {
  return (error as { cause?: { code?: unknown } } | null)?.cause?.code === '57014'
}

function readAndReplay(
  assessmentInstanceId: string,
  upToVersion: number,
  { now, deadline, signal }: { now: () => number; deadline: number; signal?: AbortSignal },
) {
  // One moment of the database for the count, the batches and the cursor: the
  // batches are cut from the edits that the cursor then gives.
  return db.transaction(async (tx) => {
    // Before each statement that reads the history. The pool gives a statement
    // its own time. One that could outlast the rebuild gets what is left of
    // the rebuild's time, for this transaction only.
    const beforeReading = async () => {
      if (signal?.aborted) throw new RebuildAbandoned()
      const left = Math.ceil(deadline - now())
      if (left <= 0) throw new ReplayTooLong('time')
      if (left < config.db.statementTimeout * 1000) {
        await tx.execute(sql`select set_config('statement_timeout', ${`${left}ms`}, true)`)
      }
    }

    await beforeReading()
    const [history] = await tx
      .select({ edits: sql<number>`count(*)`.mapWith(Number) })
      .from(assessmentEdits)
      .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
      .where(ofVersionsUpTo(assessmentInstanceId, upToVersion))
    if (history.edits > rebuildLimits.edits) throw new ReplayTooLong('edits')

    if (history.edits === 0) {
      const [instance] = await tx
        .select({ cachedState: assessmentInstances.cachedState })
        .from(assessmentInstances)
        .where(eq(assessmentInstances.id, assessmentInstanceId))
        .limit(1)
      return { state: instance?.cachedState ?? {}, replayed: false }
    }

    await beforeReading()
    const batches = await editBatches(tx, assessmentInstanceId, upToVersion)
    const bytes = batches.reduce((sum, batch) => sum + batch.bytes, 0)
    if (bytes > rebuildLimits.bytes) throw new ReplayTooLong('bytes')

    const replay = new Replay(rebuildLimits.steps)
    await eachEdit(tx, assessmentInstanceId, upToVersion, batches, edit => replay.apply(edit), beforeReading)
    return { state: replay.finish(), replayed: true }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' }).catch((error) => {
    throw endedForItsTime(error) ? new ReplayTooLong('time') : error
  })
}

type Reader = Parameters<Parameters<typeof db.transaction>[0]>[0]

function ofVersionsUpTo(assessmentInstanceId: string, upToVersion: number) {
  return and(eq(assessmentVersions.assessmentInstanceId, assessmentInstanceId), lte(assessmentVersions.version, upToVersion))
}

// The replay reads the old value of a removed row and of nothing else.
const oldValueOfRemovedRow = sql<unknown>`case when ${assessmentEdits.editType} = 'instance_removed' then ${assessmentEdits.oldValue} end`
// The edits of one save carry one time, and its version with that time is
// theirs alone.
const saveOfEdit = sql<string>`concat(${assessmentVersions.version}, ' ', ${assessmentEdits.editedAt})`
// replayRank says the same in code.
const rankInSave = sql`case ${assessmentEdits.editType} when 'instance_removed' then 0 when 'instance_added' then 1 else 2 end`

const EDITS_CURSOR = sql.raw('rebuild_edits')

/**
 * The batches a rebuild reads the edits of the versions up to `upToVersion`
 * in, in the order of a replay: of each the number of edits and the bytes of
 * their field ids and values, as text, which is how they arrive here.
 */
export async function editBatches(
  tx: Reader,
  assessmentInstanceId: string,
  upToVersion: number,
): Promise<Array<{ edits: number; bytes: number }>> {
  // The windows count through the last edit that ties with an edit, so edits
  // that tie fall in one batch, whichever of them the cursor gives first.
  // OFFSET 0 keeps the size of an edit from being worked out twice.
  const batches = await tx.execute<{ edits: number; bytes: number }>(sql`
    select count(*)::int as edits, sum(bytes)::float8 as bytes
    from (
      select bytes, count(*) over replayed as place, sum(bytes) over replayed as upto
      from (
        select
          ${assessmentVersions.version} as version,
          ${assessmentEdits.editedAt} as edited_at,
          ${rankInSave} as rank,
          octet_length(${assessmentEdits.fieldId})
            + coalesce(octet_length(${assessmentEdits.newValue}::text), 0)
            + coalesce(octet_length((${oldValueOfRemovedRow})::text), 0) as bytes
        from ${assessmentEdits}
        inner join ${assessmentVersions} on ${assessmentEdits.assessmentVersionId} = ${assessmentVersions.id}
        where ${ofVersionsUpTo(assessmentInstanceId, upToVersion)}
        offset 0
      ) sized
      window replayed as (order by version, edited_at, rank)
    ) placed
    group by (upto - 1) / ${sql.raw(String(rebuildLimits.batchBytes))}, (place - 1) / ${sql.raw(String(rebuildLimits.batchEdits))}
    order by min(place)`)
  return [...batches]
}

/**
 * Hands the edits of the versions up to `upToVersion` to `handle`, in the order
 * of a replay, reading them through a cursor in the `batches` that editBatches
 * gave in this transaction. `beforeBatch` runs before each batch is read. When
 * it or `handle` throws or rejects, no further batch is read.
 */
export async function eachEdit(
  tx: Reader,
  assessmentInstanceId: string,
  upToVersion: number,
  batches: Array<{ edits: number }>,
  handle: (edit: ReplayedEdit) => void,
  beforeBatch?: () => void | Promise<void>,
): Promise<void> {
  const edits = tx
    .select({
      fieldId: assessmentEdits.fieldId,
      editType: assessmentEdits.editType,
      oldValue: oldValueOfRemovedRow.as('old_value'),
      newValue: assessmentEdits.newValue,
      save: saveOfEdit.as('save'),
    })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(ofVersionsUpTo(assessmentInstanceId, upToVersion))
    .orderBy(asc(assessmentVersions.version), asc(assessmentEdits.editedAt), rankInSave)

  await tx.execute(sql`declare ${EDITS_CURSOR} no scroll cursor for ${edits}`)
  for (const batch of batches) {
    await beforeBatch?.()
    const rows = await tx.execute<{ field_id: string; edit_type: string; old_value: unknown; new_value: unknown; save: string }>(
      sql`fetch ${sql.raw(String(batch.edits))} from ${EDITS_CURSOR}`,
    )
    for (const row of rows) {
      handle({
        fieldId: row.field_id,
        editType: row.edit_type,
        oldValue: row.old_value,
        // Read as drizzle reads the column in a select, so that an edit is
        // here what it was when the edits were selected at once.
        newValue: row.new_value === null ? null : assessmentEdits.newValue.mapFromDriverValue(row.new_value),
        save: row.save,
      })
    }
  }
}

// What a rebuild of a version may cost. The times named here were measured on
// one development machine, and another database takes other times.
export const rebuildLimits = {
  // Far more than years of daily work on one assessment leave.
  edits: 400_000,
  // An edit of an answer takes about five steps. Replaying this many took
  // about one and a half seconds.
  steps: 2_000_000,
  // The field ids and values of all those edits together, which the database
  // reads twice: once to measure them and once to send them. Memory does not
  // set this limit, time does: at this size a rebuild took eleven seconds,
  // and fifteen while the machine did other work. It is forty times the limit
  // of one save, which is about 750 saves of the largest picture the editor
  // takes.
  bytes: 40 * STATE_BODY_LIMIT,
  // A rebuild holds a connection and a snapshot of the database for as long
  // as it lasts. With the edits, the bytes and the steps all at their limits
  // one took fourteen seconds, and twenty-six while the machine did other
  // work.
  ms: 45_000,
  // How long after that time the turn of a rebuild comes back when its
  // connection answers nothing.
  graceMs: 5_000,
  // A history holds every value an answer ever had, a picture again for every
  // change of its title. A rebuild reads it in batches and keeps none: what
  // it holds is the state it builds and one batch. A batch ends at this many
  // edits or bytes, but never between edits of one save that the order leaves
  // free: those stay together, so a batch can be as large as one save.
  batchEdits: 500,
  batchBytes: 16 * 1024 * 1024,
}

// A task id in the forms has at most 5 segments and 30 characters. An id
// beyond these sizes is not looked up above: it has no group.
const MAX_TASK_SEGMENTS = 32
const MAX_TASK_ID_LENGTH = 256

export type ReplayedEdit = {
  fieldId: string
  editType: string
  oldValue: unknown
  newValue: unknown
  // What the edits of one save share and no other edit of the history has.
  // Edits without it are the edits of one save.
  save?: string
}

// The order of the edits of one save in a replay: the rows that went, the rows
// that came, then the answers. diffStates records the answers of a save on
// that footing.
export function replayRank(editType: string): number {
  if (editType === 'instance_removed') return 0
  return editType === 'instance_added' ? 1 : 2
}

/**
 * The state that the edits of one save lead to from the state stored before
 * it, replayed as a rebuild of the history replays them. Leaves the state and
 * the edits it is given alone. Null when the replay takes more than `maxSteps`
 * steps: a step is about one row, one answer or one edit that it handles.
 */
export function replaySave(previousState: unknown, edits: ReplayedEdit[], maxSteps = Infinity): unknown {
  const replay = new Replay(maxSteps)
  try {
    replay.start(previousState)
    for (const edit of [...edits].sort((a, b) => replayRank(a.editType) - replayRank(b.editType))) replay.apply(edit)
    return replay.finish()
  } catch (error) {
    if (error instanceof ReplayTooLong) return null
    throw error
  }
}

export class ReplayTooLong extends Error {}

type Row = Record<string, any>

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The rows of one group while edits are replayed over it.
type Group = {
  key: string
  rows: unknown[]
  // The rows by their _index, in the order of the array.
  at: Map<unknown, Row[]>
  // The rows that left. They stay in the array until the group is settled.
  left: Set<unknown>
  unsorted: boolean
}

// A row that came is appended and a row that left is marked: the array is put
// right once, when the replay is done with the group. The order is the one a
// sort after every row that comes would give.
function settle(group: Group): void {
  if (group.left.size > 0) {
    let kept = 0
    for (const row of group.rows) {
      if (!group.left.has(row)) group.rows[kept++] = row
    }
    group.rows.length = kept
    group.left.clear()
  }
  if (group.unsorted) {
    group.rows.sort((a: any, b: any) => a._index - b._index)
    group.unsorted = false
  }
}

// The id of the answer that a row of a group holds under a key. A row without
// a number holds none: no edit can name it.
function heldId(group: string, row: Row, childKey: string): string | null {
  if (childKey === '_index' || typeof row._index !== 'number' || isParentLink(group, childKey, row[childKey])) return null
  return buildInstanceId(childKey, row._index)
}

// The answers that rows of a group hold, each with its id, one at a time.
function* heldAnswers(group: string, rows: Row[]): Generator<[string, unknown]> {
  for (const row of rows) {
    for (const childKey of Object.keys(row)) {
      const id = heldId(group, row, childKey)
      if (id !== null) yield [id, row[childKey]]
    }
  }
}

/**
 * Replays edits over a state. It keeps beside the state where every row and
 * every answer is, so that an edit does not search the state for them. The
 * state is its own copy down to the rows: the answers in it are the ones it
 * was given, and no edit changes an answer in place.
 */
class Replay {
  private state: any = {}
  private readonly groups = new Map<string, Group>()
  // The rows that hold an answer, by the id of that answer ("2.1.1[0]").
  private readonly holders = new Map<string, Row[]>()
  // The keys with an index that sit beside the groups, by every task id above
  // theirs: a group that comes finds the answers that belong in its rows here.
  private readonly loose = new Map<string, Set<string>>()
  // The answers of rows that the save being replayed gave a value, by their id.
  private readonly given = new Set<string>()
  private save: string | undefined

  constructor(private steps: number) {}

  private spend(steps: number): void {
    this.steps -= steps
    if (this.steps < 0) throw new ReplayTooLong('steps')
  }

  start(source: unknown): void {
    this.groups.clear()
    this.holders.clear()
    this.loose.clear()
    // Normalize old namespace-wrapped format so subsequent flat-key edits align
    const from = unwrapLegacyState(source)
    this.state = isRow(from) ? { ...from } : {}
    const { metadata, answers } = this.state
    if (isRow(metadata)) {
      this.state.metadata = { ...metadata }
      if (Array.isArray(metadata.completedTasks)) {
        this.spend(metadata.completedTasks.length)
        this.state.metadata.completedTasks = [...metadata.completedTasks]
      }
    }
    if (isRow(answers)) {
      this.state.answers = {}
      // One copy of every answer, the one answersById counts. A row can go
      // and a group can come or go without an edit that names an answer they
      // hold: that answer moves, and a copy that did not count would be the
      // one that is read after it.
      const held = answersById(answers)
      for (const [key, value] of Object.entries(answers)) {
        if (Array.isArray(value) || held.get(key)!.group === null) this.put(key, value, held)
      }
    }
  }

  finish(): unknown {
    for (const group of this.groups.values()) {
      // No edit says that a first row came. The answer to a question that is a
      // row itself does.
      const first = buildInstanceId(group.key, 0)
      if (group.at.size > 0 && (Object.hasOwn(this.state.answers, first) || this.holders.has(first))) this.row(group, 0)
      settle(group)
    }
    return this.state
  }

  apply(edit: ReplayedEdit): void {
    this.spend(1)
    if (edit.save !== this.save) {
      this.save = edit.save
      this.given.clear()
    }
    if (edit.editType === 'initial_state') {
      this.start(edit.newValue)
      return
    }

    const parsed = parseFieldUrn(edit.fieldId)
    if (!parsed) return
    const key = parsed.key
    const state = this.state

    switch (edit.editType) {
      case 'answer_change': {
        if (!state.answers) state.answers = {}

        // Check if this is a child of a grouped array (key has [index] suffix)
        const { taskId: childTaskId, index } = parseInstanceId(key)
        if (index !== undefined) {
          // A state can hold an answer in two places, and a save from before
          // answers were compared by their id names each place on its own:
          // the one that lost the answer and the one that got it. The answer
          // is then what the save gave it, whichever of the two comes first.
          const id = buildInstanceId(childTaskId, index)
          if (edit.newValue !== null) this.given.add(id)
          else if (this.given.has(id)) return
          this.drop(childTaskId, index)
          const parentKey = edit.newValue === null ? null : this.parent(childTaskId)
          if (parentKey) {
            this.write(this.groups.get(parentKey)!, index, childTaskId, edit.newValue)
            return
          }
        }

        if (edit.newValue === null) {
          // Rows that took the key of a plain answer in the same save are
          // replayed before this edit, which records that the answer went.
          if (!this.groups.get(key)?.at.size) this.remove(key)
        } else {
          this.take(key, edit.newValue)
        }
        break
      }
      case 'section_complete': {
        if (!state.metadata) state.metadata = {}
        if (!state.metadata.completedTasks) state.metadata.completedTasks = []
        const taskId = key.startsWith('completed.') ? key.substring('completed.'.length) : key
        const completed: string[] = state.metadata.completedTasks
        this.spend(completed.length)
        if (edit.newValue === true) {
          if (!completed.includes(taskId)) completed.push(taskId)
        } else {
          const idx = completed.indexOf(taskId)
          if (idx !== -1) completed.splice(idx, 1)
        }
        break
      }
      case 'instance_added': {
        if (!state.answers) state.answers = {}
        const { taskId: parentKey, index } = parseInstanceId(key)
        const fields = edit.newValue && typeof edit.newValue === 'object' ? edit.newValue : {}
        if (index !== undefined) this.add(parentKey, index, fields)
        break
      }
      case 'instance_removed': {
        if (!state.answers) break
        const { taskId: parentKey, index } = parseInstanceId(key)
        if (index !== undefined) {
          // The edit carries the answers the row held, and those go with it,
          // wherever an earlier edit left them. Another answer that an earlier
          // edit put in this row belongs to a row of another group: it stays.
          const fields = edit.oldValue && typeof edit.oldValue === 'object' ? edit.oldValue : {}
          const group = this.groups.get(parentKey)
          if (group) {
            const rows = group.at.get(index) ?? []
            for (const row of rows) {
              group.left.add(row)
              this.release(group, row)
            }
            group.at.delete(index)
            if (group.left.size === group.rows.length) this.remove(parentKey)
            const row = rows[0] ?? {}
            for (const childKey of Object.keys(row)) {
              if (heldId(parentKey, row, childKey) !== null && !(childKey in fields)) this.put(buildInstanceId(childKey, index), row[childKey])
            }
            // A row that left stays in the array until the group is settled,
            // to mark its place. What it held goes now: a history can take a
            // row with a picture away many times.
            for (const gone of rows) {
              for (const childKey of Object.keys(gone)) delete gone[childKey]
            }
          }
          for (const childKey of Object.keys(fields)) this.drop(childKey, index)
        }
        break
      }
      case 'instance_moved': {
        const { taskId: parentKey, index } = parseInstanceId(key)
        if (index === undefined) break
        if (!state.answers) state.answers = {}
        for (const [parentTaskId, parentIndex] of Object.entries(edit.newValue as Record<string, unknown>)) {
          if (parentIndex !== null) this.add(parentKey, index, { [parentTaskId]: parentIndex })
          else for (const row of this.groups.get(parentKey)?.at.get(index) ?? []) delete row[parentTaskId]
        }
        break
      }
      // Legacy edit types — ignore
      case 'task_instance_add':
      case 'task_instance_remove':
        break
    }
  }

  // Gives a group a row with these fields. The row can be there already, made
  // by an earlier answer: it takes the fields as well. The first row of a group
  // gets no edit when it comes, only the edits of what it holds, so the edit of
  // a link can be what brings it.
  private add(parentKey: string, index: number, fields: object): void {
    const { answers } = this.state
    const groupIsNew = !this.groups.has(parentKey)
    if (groupIsNew) {
      // The rows can take the key of an answer of a row. No edit says that the
      // answer went, so the state that was saved holds it in its row.
      const answer = answers[parentKey]
      const { taskId, index: ofRow } = parseInstanceId(parentKey)
      this.put(parentKey, [])
      const above = answer !== undefined && ofRow !== undefined ? this.parent(taskId) : null
      if (above) this.write(this.groups.get(above)!, ofRow!, taskId, answer)
    }
    const group = this.groups.get(parentKey)!
    this.row(group, index)
    const bundled = Object.entries(fields).filter(([childKey]) => childKey !== '_index')
    for (const [childKey, value] of bundled) {
      if (isParentLink(parentKey, childKey, value)) continue
      this.given.add(buildInstanceId(childKey, index))
      this.drop(childKey, index)
    }
    for (const [childKey, value] of bundled) this.write(group, index, childKey, value)
    if (!groupIsNew) return
    // Answers written before the group had rows sit under loose keys. They move
    // into their rows now that there are rows to hold them.
    for (const looseKey of [...(this.loose.get(parentKey) ?? [])]) {
      this.spend(1)
      const loose = parseInstanceId(looseKey)
      if (this.groups.get(looseKey)?.at.size || this.parent(loose.taskId) !== parentKey) continue
      const value = answers[looseKey]
      this.remove(looseKey)
      this.write(group, loose.index!, loose.taskId, value)
    }
  }

  // Puts a value under a key of the answers. An array becomes a group of its
  // own: it can come from an edit, and a later edit changes the rows of a group.
  // With `counted`, its rows leave out the answers that count in another place.
  private put(key: string, value: unknown, counted?: Map<string, HeldAnswer>): void {
    this.spend(1)
    this.ungroup(key)
    if (Array.isArray(value)) {
      const group: Group = { key, rows: [], at: new Map(), left: new Set(), unsorted: false }
      for (const entry of value) {
        const row = isRow(entry) ? { ...entry } : entry
        group.rows.push(row)
        if (!isRow(row)) continue
        const childKeys = Object.keys(row)
        this.spend(childKeys.length)
        const same = group.at.get(row._index)
        if (same) same.push(row)
        else group.at.set(row._index, [row])
        for (const childKey of childKeys) {
          // answersById reads the rows with a whole number, and no other row.
          const elsewhere = counted && heldId(key, row, childKey) !== null && Number.isInteger(row._index)
            && counted.get(buildInstanceId(childKey, row._index))!.group !== key
          if (elsewhere) delete row[childKey]
          else this.hold(group, row, childKey)
        }
      }
      this.groups.set(key, group)
      value = group.rows
    }
    this.state.answers[key] = value
    const { taskId, index } = parseInstanceId(key)
    if (index === undefined) return
    for (const prefix of this.above(taskId)) {
      const keys = this.loose.get(prefix)
      if (keys) keys.add(key)
      else this.loose.set(prefix, new Set([key]))
    }
  }

  // A plain answer takes a key, which can be the key of a group. No edit took
  // away what the rows of that group still hold: the state that was saved
  // holds it in another place. So it stays, under loose keys, which can be
  // the keys of groups in their turn. Those are kept in a list and not in
  // calls within calls: they can follow each other as deep as the state has
  // groups.
  private take(key: string, value: unknown): void {
    const taking: { key: string; value: unknown; held: Iterator<[string, unknown]> }[] = []
    const clear = (key: string, value: unknown) => {
      const rows = [...(this.groups.get(key)?.at.values() ?? [])].flat()
      this.remove(key)
      taking.push({ key, value, held: heldAnswers(key, rows) })
    }
    clear(key, value)
    while (taking.length > 0) {
      const last = taking.at(-1)!
      const next = last.held.next()
      if (!next.done) {
        clear(...next.value)
        continue
      }
      taking.pop()
      this.put(last.key, last.value)
    }
  }

  private remove(key: string): void {
    if (!Object.hasOwn(this.state.answers, key)) return
    this.ungroup(key)
    delete this.state.answers[key]
    const { taskId, index } = parseInstanceId(key)
    if (index === undefined) return
    for (const prefix of this.above(taskId)) this.loose.get(prefix)?.delete(key)
  }

  // The array under a key stops being a group: the key goes, or gets another
  // value. It can live on as the value of an answer, so it is put right first.
  private ungroup(key: string): void {
    const group = this.groups.get(key)
    if (!group) return
    settle(group)
    for (const rows of group.at.values()) rows.forEach(row => this.release(group, row))
    this.groups.delete(key)
  }

  // The row of a group with this index, which comes when the group has none.
  private row(group: Group, index: number): Row {
    const rows = group.at.get(index)
    if (rows) return rows[0]
    this.spend(1)
    const row = { _index: index }
    group.rows.push(row)
    group.at.set(index, [row])
    group.unsorted = true
    return row
  }

  private write(group: Group, index: number, childKey: string, value: unknown): void {
    const row = this.row(group, index)
    const held = Object.hasOwn(row, childKey) && heldId(group.key, row, childKey) !== null
    row[childKey] = value
    if (!held) this.hold(group, row, childKey)
  }

  private hold(group: Group, row: Row, childKey: string): void {
    const id = heldId(group.key, row, childKey)
    if (id === null) return
    const rows = this.holders.get(id)
    if (rows) rows.push(row)
    else this.holders.set(id, [row])
  }

  // A row leaves its group: it holds no answer for the edits that follow.
  private release(group: Group, row: Row): void {
    for (const childKey of Object.keys(row)) {
      const id = heldId(group.key, row, childKey)
      if (id === null) continue
      const others = this.holders.get(id)!.filter(other => other !== row)
      if (others.length > 0) this.holders.set(id, others)
      else this.holders.delete(id)
    }
  }

  // An edit names an answer, not the place that holds it, and an earlier edit
  // can have left the answer under a loose key or in the row of another group.
  // So an edit that writes or removes an answer first takes it out of every
  // place.
  private drop(taskId: string, index: number): void {
    const id = buildInstanceId(taskId, index)
    this.spend(1)
    // Rows under the key are a group of their own, and not this answer.
    if (!this.groups.get(id)?.at.size) this.remove(id)
    for (const row of this.holders.get(id) ?? []) delete row[taskId]
    this.holders.delete(id)
  }

  // The task ids above a task id, the nearest first, one at a time.
  private *above(taskId: string): Generator<string> {
    if (taskId.length > MAX_TASK_ID_LENGTH) return
    const parts = taskId.split('.')
    if (parts.length > MAX_TASK_SEGMENTS) return
    for (let segments = parts.length - 1; segments >= 1; segments--) {
      this.spend(1)
      yield parts.slice(0, segments).join('.')
    }
  }

  // Find the parent grouped array key that would contain a child task ID.
  private parent(childTaskId: string): string | null {
    for (const candidate of this.above(childTaskId)) {
      if (this.groups.has(candidate)) return candidate
    }
    return null
  }
}
