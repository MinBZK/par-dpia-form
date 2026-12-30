import { eq, sql } from 'drizzle-orm'
import type { db } from '../db/connection.js'
import { assessmentEditAuthors, assessmentEdits } from '../db/schema.js'
import { isTextFor } from '../documents/textTasks.js'
import type { EditRecord } from './diffStates.js'
import { parseFieldUrn, parseInstanceId } from './fieldId.js'
import { removedCharacters } from './removedCharacters.js'
import { isEmpty } from './versionHash.js'

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Run = {
  id: string
  editedBy: string | null
  // What went from the text since someone else joined, null until then.
  removed: number | null
  // Whether anyone can go on in it now.
  open: boolean
}

// The edits that can run on. Every other type adds, removes or moves a row.
const RUNNING_TYPES = ['answer_change', 'section_complete']

// Within the number of values that one statement takes.
const ROWS_PER_STATEMENT = 5_000

// Two people type together when no more than this lies between their changes.
const TOGETHER_SECONDS = 60

// The characters that may go from the text of a row of several people, which is
// never more than half of the text. What went is in no row, and neither is who
// removed it.
const MAX_REMOVED = 50

// What one save compares closely, in characters. Nobody types more than this.
const MAX_COMPARED = 100_000

// What the TOGETHER_SECONDS are measured with: the clock of the database, and
// later than the lock of the assessment. The time of an edit is no measure of
// how long ago it was, since it can lie ahead of the clock, see timeAfter.
const WRITTEN_AT = sql`statement_timestamp()`

const valueOf = (answer: unknown): unknown => (answer as { value?: unknown } | null)?.value

// Whether an answer says nothing. White space does not either, though it counts
// for the hash of a version.
function isBlank(answer: unknown): boolean {
  const value = valueOf(answer)
  return isEmpty(typeof value === 'string' ? value.trim() : value)
}

// Whether the edit takes away or clears an answer that said something.
function empties({ editType, oldValue, newValue }: EditRecord): boolean {
  return editType === 'answer_change' && isBlank(newValue) && !isBlank(oldValue)
}

// The text that can go from an answer. The API takes any value for an open
// question.
function textOf(answer: unknown): string {
  if (isBlank(answer)) return ''
  const value = valueOf(answer)
  return typeof value === 'string' ? value : JSON.stringify(value)
}

// Whether a colleague can go on in a row that begins with this edit.
function takesCompany(edit: EditRecord): boolean {
  if (edit.editType !== 'answer_change' || empties(edit)) return false
  const [urn] = edit.fieldId.split('?=')
  return isTextFor(urn)(parseInstanceId(parseFieldUrn(edit.fieldId)?.key ?? '').taskId)
}

/**
 * Writes the edits of one save into the running version, one row per run of
 * typing: an edit that goes on with a run replaces the new value of its row.
 * The row keeps the old value and the time of the start of the run.
 *
 * A run is what one person changes in one field of a version, one save after
 * another. It ends when someone else changes that field, when a save adds,
 * removes or moves a row, whoever does it and in whatever group, and when a
 * save comes from another version of the form. The first row of a group, and a
 * key that switches between an answer and rows, come and go without an edit of
 * a row, so they end nothing. A rebuild replays the new value at the time the
 * run began, so nothing that decides where an answer goes, or whether it
 * stays, may lie between that time and the edit.
 *
 * In an answer to an open question people type together: someone else goes on
 * with a run within TOGETHER_SECONDS of its last change. The row then names
 * both. A run of several people ends when that time passes without a change,
 * also for who made the last one. Until then the row names everyone who wrote
 * in it, also when only one of them still types.
 *
 * It also ends when text would go without a trace. What is removed counts from
 * the first edit of the second person on, that one included. The edit that
 * brings it above MAX_REMOVED, or above half of the text before that edit,
 * starts a row of its author, with that text as the old value.
 *
 * An edit that empties an answer always starts a run: its old value is what
 * was in the field, which the version history can give back. Nobody else goes
 * on with that run, so that it says who emptied the answer.
 *
 * The caller holds the row lock of the assessment. Gives back the time of the
 * edits, which is the same for all of them.
 */
export async function writeEdits(tx: Transaction, versionId: string, edits: EditRecord[]): Promise<string | undefined> {
  if (edits.length === 0) return undefined
  const runs = await openRuns(tx, versionId, edits)
  let compared = 0
  const goesOnWith = (edit: EditRecord): Run | undefined => {
    const run = empties(edit) ? undefined : runs.get(edit.fieldId)
    if (!run || (run.editedBy === edit.editedBy && run.removed === null)) return run
    if (!run.open) return undefined
    const [before, after] = [textOf(edit.oldValue), textOf(edit.newValue)]
    compared += before.length + after.length
    const removed = (run.removed ?? 0) + removedCharacters(before, after, compared > MAX_COMPARED)
    return removed > Math.min(MAX_REMOVED, before.length / 2) ? undefined : { ...run, removed }
  }
  const writes = edits.map(edit => ({ edit, run: goesOnWith(edit) }))
  const time = await timeAfter(tx, versionId)
  const editedAt = sql`${time}::timestamptz`
  for (let from = 0; from < writes.length; from += ROWS_PER_STATEMENT) {
    const block = writes.slice(from, from + ROWS_PER_STATEMENT)
    await tx
      .insert(assessmentEdits)
      .values(block.map(({ edit, run }) => ({
        ...edit,
        id: run?.id,
        assessmentVersionId: versionId,
        editedAt,
        continuedAt: takesCompany(edit) ? WRITTEN_AT : null,
        removedSinceJoined: run?.removed,
      })))
      .onConflictDoUpdate({
        target: assessmentEdits.id,
        set: {
          newValue: sql`excluded.new_value`,
          // A row that nobody else can go on in stays that way.
          continuedAt: sql`case when ${assessmentEdits.continuedAt} is not null then excluded.continued_at end`,
          removedSinceJoined: sql`excluded.removed_since_joined`,
        },
      })

    const joined = block.flatMap(({ edit, run }) =>
      run && run.editedBy !== edit.editedBy ? [{ assessmentEditId: run.id, userId: edit.editedBy!, joinedAt: editedAt }] : [])
    if (joined.length > 0) await tx.insert(assessmentEditAuthors).values(joined).onConflictDoNothing()
  }
  return time
}

// A time after that of every edit in the version, whatever the clock does. Not
// now(): that is the start of the transaction, which can hold several saves and
// can have waited for the lock while someone else saved. As text, since a Date
// has no microseconds.
async function timeAfter(tx: Transaction, versionId: string): Promise<string> {
  const [{ time }] = await tx
    .select({ time: sql<string>`greatest(statement_timestamp(), max(${assessmentEdits.editedAt}) + interval '1 microsecond')::text` })
    .from(assessmentEdits)
    .where(eq(assessmentEdits.assessmentVersionId, versionId))
  return time
}

// The rows of the version that an edit of this save may go on with, by field.
async function openRuns(tx: Transaction, versionId: string, edits: EditRecord[]): Promise<Map<string, Run>> {
  // A save that names a field twice says by the two together what happened to
  // it, which one row cannot. A state from before an index had one spelling
  // leads to that: "2.1.1[01]" and "2.1.1[1]" are one field.
  const fields = new Set(edits.map(edit => edit.fieldId))
  if (fields.size < edits.length || !edits.every(edit => RUNNING_TYPES.includes(edit.editType))) return new Map()

  const [form] = edits[0].fieldId.split('?=')
  const rows = tx
    .select({
      id: assessmentEdits.id,
      fieldId: assessmentEdits.fieldId,
      editedBy: assessmentEdits.editedBy,
      continuedAt: assessmentEdits.continuedAt,
      removed: assessmentEdits.removedSinceJoined,
      // Both windows take in the rows of the same time, which are those of the
      // same save.
      ofFieldSince: sql<number>`count(*) over (partition by ${assessmentEdits.fieldId} order by ${assessmentEdits.editedAt} desc)`.as('of_field_since'),
      ended: sql<boolean>`bool_or(
        ${assessmentEdits.editType} not in ${RUNNING_TYPES} or split_part(${assessmentEdits.fieldId}, '?=', 1) <> ${form}
      ) over (order by ${assessmentEdits.editedAt} desc)`.as('ended'),
    })
    .from(assessmentEdits)
    .where(eq(assessmentEdits.assessmentVersionId, versionId))
    .as('of_version')

  const open = await tx
    .select({
      id: rows.id,
      fieldId: rows.fieldId,
      editedBy: rows.editedBy,
      removed: rows.removed,
      open: sql<boolean>`coalesce(${rows.continuedAt} >= ${WRITTEN_AT} - make_interval(secs => ${TOGETHER_SECONDS}), false)`,
    })
    .from(rows)
    .where(sql`${rows.ofFieldSince} = 1 and not ${rows.ended}`)
  return new Map(open.map(row => [row.fieldId, row]))
}
