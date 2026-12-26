// Plays work sessions into two assessments each: one that writes its edits the
// way a save does, with writeEdits, and one that writes a row for every edit.
// What the history says has to be the same for both.
import { and, asc, eq, sql } from 'drizzle-orm'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentVersions, users } from '../../src/db/schema.js'
import { isTextFor } from '../../src/documents/textTasks.js'
import { canonicalJson } from '../../src/utils/canonicalJson.js'
import { diffStates, type EditRecord } from '../../src/utils/diffStates.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { editAuthors, versionAuthorNames } from '../../src/utils/versionAuthors.js'
import { isEmpty, versionContent, versionHash } from '../../src/utils/versionHash.js'
import { writeEdits } from '../../src/utils/writeEdits.js'
import { createAssessment, createProject, createUser, letTimePass, type SeededUser } from './fixtures.js'

export type PlayedSave = {
  by: number
  opens?: boolean
  // The seconds since the save before it.
  after?: number
  state: any
  // The changes that a pod of an earlier release writes for this save, each in
  // a row of its own.
  asBefore?: Array<Pick<EditRecord, 'fieldId' | 'oldValue' | 'newValue'>>
}
export type Session = { start: any; saves: PlayedSave[] }

export type Played = {
  runs: string
  everyEdit: string
  // The state each version from 2 on ended with, as a save stored it.
  versions: any[]
}

/**
 * Every save is one step: the saves with the same number go in one
 * transaction, whatever session they are of. Both stores write a save at one
 * time.
 */
export async function play(sessions: Session[]): Promise<{ played: Played[]; authors: SeededUser[] }> {
  const count = 1 + Math.max(...sessions.flatMap(({ saves }) => saves.map(save => save.by)))
  const authors: SeededUser[] = []
  for (let author = 0; author < count; author++) authors.push(await createUser())
  const project = await createProject(authors[0].id)

  const openVersion = async (assessmentInstanceId: string, version: number, createdBy: string, tx: Pick<typeof db, 'insert'> = db) => {
    const [row] = await tx.insert(assessmentVersions).values({ assessmentInstanceId, version, createdBy }).returning()
    return row.id
  }
  const played: Played[] = []
  const open: Array<{ runs: string; everyEdit: string }> = []
  for (const { start } of sessions) {
    const ids: string[] = []
    for (let store = 0; store < 2; store++) {
      const { id } = await createAssessment(project.id, authors[0].id)
      const assessmentVersionId = await openVersion(id, 1, authors[0].id)
      await db.insert(assessmentEdits).values({ assessmentVersionId, fieldId: '__initial__', editType: 'initial_state', oldValue: null, newValue: start, editedBy: authors[0].id })
      ids.push(id)
    }
    played.push({ runs: ids[0], everyEdit: ids[1], versions: [] })
  }

  for (let step = 0; step < Math.max(...sessions.map(({ saves }) => saves.length)); step++) {
    const passed = sessions.flatMap(({ saves }, number) =>
      [played[number].runs, played[number].everyEdit].map((id): [string, number] => [id, saves[step]?.after ?? 0]))
    if (passed.some(([, seconds]) => seconds > 0)) await letTimePass(passed)
    await db.transaction(async (tx) => {
      for (const [number, { start, saves }] of sessions.entries()) {
        const save = saves[step]
        if (!save) continue
        const { runs, everyEdit, versions } = played[number]
        const author = authors[save.by].id
        const edits = save.asBefore?.map(edit => ({ ...edit, editType: 'answer_change', editedBy: author }))
          ?? diffStates(step === 0 ? start : saves[step - 1].state, save.state, author)
        if (save.opens || step === 0) {
          versions.push(save.state)
          open[number] = {
            runs: await openVersion(runs, versions.length + 1, author, tx),
            everyEdit: await openVersion(everyEdit, versions.length + 1, author, tx),
          }
        }
        versions[versions.length - 1] = save.state
        const inRows = async (assessmentVersionId: string, time?: string) => {
          const editedAt = time ? sql`${time}::timestamptz` : undefined
          if (edits.length > 0) await tx.insert(assessmentEdits).values(edits.map(edit => ({ ...edit, assessmentVersionId, editedAt })))
          return time
        }
        const time = await (save.asBefore ? inRows(open[number].runs) : writeEdits(tx, open[number].runs, edits))
        await inRows(open[number].everyEdit, time)
      }
    })
  }
  return { played, authors }
}

export async function rowsOf(assessmentId: string, version: number) {
  return db
    .select({
      fieldId: assessmentEdits.fieldId,
      editType: assessmentEdits.editType,
      oldValue: assessmentEdits.oldValue,
      newValue: assessmentEdits.newValue,
      editedBy: assessmentEdits.editedBy,
      editedAt: assessmentEdits.editedAt,
      authors: sql<string[]>`(select json_agg(author ->> 'userId') from json_array_elements(${editAuthors}) author)`,
    })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(and(eq(assessmentVersions.assessmentInstanceId, assessmentId), eq(assessmentVersions.version, version)))
    .orderBy(asc(assessmentEdits.editedAt), asc(assessmentEdits.fieldId), asc(assessmentEdits.editType))
}

async function authorNamesOf(assessmentId: string, version: number) {
  const [row] = await db
    .select({ createdBy: users.displayName, authorNames: versionAuthorNames })
    .from(assessmentVersions)
    .innerJoin(users, eq(assessmentVersions.createdBy, users.id))
    .where(and(eq(assessmentVersions.assessmentInstanceId, assessmentId), eq(assessmentVersions.version, version)))
  return row.authorNames
}

type Row = Awaited<ReturnType<typeof rowsOf>>[number]

// What the history shows of a version: of every field the first old and the
// last new value, and who changed it in the order they came to it.
function shown(rows: Row[]) {
  const fields: Record<string, { oldValue: unknown; newValue: unknown; authors: string[] }> = {}
  for (const { fieldId, oldValue, newValue, authors } of rows) {
    const field = fields[fieldId] ??= { oldValue, newValue, authors: [] }
    field.newValue = newValue
    field.authors = [...new Set([...field.authors, ...authors])]
  }
  return fields
}

/** What both stores say of one version, to be compared. */
export async function historyOf({ runs, everyEdit, versions }: Played, version: number) {
  const { urn } = versions[version - 2].metadata
  const read = async (assessmentId: string) => {
    const state = await rebuildState(assessmentId, version)
    const { emptyRows, ...content } = versionContent(state, urn)
    const rows = await rowsOf(assessmentId, version)
    return { hash: versionHash(state, urn), content, emptyRows, rows: rows.length, shown: shown(rows), authorNames: await authorNamesOf(assessmentId, version) }
  }
  return { runs: await read(runs), everyEdit: await read(everyEdit), stored: versionHash(versions[version - 2]) }
}

const empties = ({ editType, oldValue, newValue }: Row) =>
  editType === 'answer_change' && isEmpty((newValue as any)?.value) && !isEmpty((oldValue as any)?.value)

// How long the changes of two people may lie apart in one row, and how many
// characters may go from it since the second of them came in.
const TOGETHER_MS = 60_000
const MAX_REMOVED = 50

const textOf = (value: unknown): string => String((value as any)?.value ?? '')

// All characters but the longest row of them that is in both texts in the same
// order. Exact in a session where no character comes twice.
function gone(before: unknown, after: unknown): number {
  const text = textOf(before)
  const places = [...text].map(character => textOf(after).indexOf(character)).filter(place => place >= 0)
  const longest: number[] = []
  for (const [at, place] of places.entries()) {
    longest.push(1 + Math.max(0, ...longest.filter((_, earlier) => earlier < at && places[earlier] < place)))
  }
  return text.length - Math.max(0, ...longest)
}

// Whether more goes with these edits than a row of several people may hide.
function tooMuchGoes(edits: Row[]): boolean {
  let removed = 0
  return edits.some(({ oldValue, newValue }) =>
    (removed += gone(oldValue, newValue)) > Math.min(MAX_REMOVED, textOf(oldValue).length / 2))
}

// Every row of a version with the edits it holds and the row that follows it.
async function runsOf({ runs, everyEdit }: Played, version: number) {
  const [rows, edits] = [await rowsOf(runs, version), await rowsOf(everyEdit, version)]
  return {
    edits,
    runs: rows.map((row) => {
      // A row of a group can have the field id of an answer.
      const ofField = (other: Row) => other.fieldId === row.fieldId && other.editType === row.editType
      const next = rows.find(other => ofField(other) && other.editedAt > row.editedAt)
      // Both stores write a save at one time.
      const of = edits.filter(edit => ofField(edit) && edit.editedAt >= row.editedAt && !(next && edit.editedAt >= next.editedAt))
      const first = next && edits.find(edit => ofField(edit) && edit.editedAt >= next.editedAt)!
      // From the edit on with which someone else came in.
      const joined = of.findIndex(edit => edit.editedBy !== of[0].editedBy)
      return { row, next, of, first, shared: joined > 0 ? of.slice(joined) : [] }
    }),
  }
}

/**
 * The rows of a version that do not hold what their edits say, or that begin or
 * go on against the rule of writeEdits, how many rows name several people, and
 * how many there are because too much text would have gone.
 */
export async function rowsAgainstTheRule(session: Played, version: number) {
  const { runs, edits } = await runsOf(session, version)
  const against: string[] = []
  let covered = 0
  let cut = 0

  for (const { row, next, of, first, shared } of runs) {
    const [urn, task] = row.fieldId.split('?=task_id=')
    const isText = row.editType === 'answer_change' && isTextFor(urn)(task.split('&')[0])
    const last = of.at(-1)!
    covered += of.length

    const said = { oldValue: row.oldValue, newValue: row.newValue, authors: row.authors }
    const happened = { oldValue: of[0].oldValue, newValue: last.newValue, authors: [...new Set(of.map(edit => edit.editedBy))] }
    if (canonicalJson(said) !== canonicalJson(happened)) against.push(`${row.fieldId} does not say what happened`)
    if (of.slice(1).some(empties)) against.push(`${row.fieldId} goes on when it is emptied`)
    // Before someone else comes in, a run can lie still for any time.
    const apart = (edit: Row, before: Row) => edit.editedAt.getTime() - before.editedAt.getTime() > TOGETHER_MS
    if (shared.length > 0 && (!isText || empties(of[0]) || shared.some(edit => apart(edit, of[of.indexOf(edit) - 1])))) {
      against.push(`${row.fieldId} names several people`)
    }
    if (tooMuchGoes(shared)) against.push(`${row.fieldId} goes on when too much goes`)

    if (!next || !first) continue
    const interrupted = edits.some(({ editType, fieldId, editedAt }) => editedAt >= row.editedAt && editedAt <= next.editedAt
      && (!['answer_change', 'section_complete'].includes(editType) || !fieldId.startsWith(`${urn}?=`)))
    if (empties(first) || interrupted) continue
    const alone = row.authors.length === 1 && row.authors[0] === first.editedBy
    const together = isText && !empties(of[0]) && !apart(first, last)
    const tooMuch = tooMuchGoes([...shared, first])
    if (alone || (together && !tooMuch)) against.push(`${row.fieldId} ends without a reason`)
    if (!alone && together && tooMuch) cut++
  }
  if (covered !== edits.length) against.push(`${edits.length} edits, of which the rows hold ${covered}`)
  return { against, shared: runs.filter(({ row }) => row.authors.length > 1).length, cut }
}

/**
 * The texts that a field had while several people wrote one row, and of which
 * more is gone, or in another order, in every value in the rows of that field
 * than may go.
 */
export async function goneWithoutATrace(session: Played, version: number) {
  const { runs } = await runsOf(session, version)
  return runs.flatMap(({ row, shared }) => {
    const inRows = runs.filter(other => other.row.fieldId === row.fieldId).flatMap(other => [other.row.oldValue, other.row.newValue])
    return shared.flatMap(edit => [edit.oldValue, edit.newValue])
      .filter(value => Math.min(...inRows.map(inRow => gone(value, inRow))) > MAX_REMOVED)
      .map(value => `${row.fieldId} had ${textOf(value)}`)
  })
}

/** The answers that were emptied in a version and that its runs do not hold, with who emptied them. */
export async function lostWhenEmptied({ runs, everyEdit }: Played, version: number) {
  const from = ({ fieldId, oldValue, editedAt, authors }: Row) => canonicalJson([fieldId, oldValue, editedAt.getTime(), authors])
  const held = new Set((await rowsOf(runs, version)).map(from))
  const emptied = (await rowsOf(everyEdit, version)).filter(empties)
  return { emptied: emptied.length, lost: emptied.filter(row => !held.has(from(row))).map(row => row.fieldId) }
}
