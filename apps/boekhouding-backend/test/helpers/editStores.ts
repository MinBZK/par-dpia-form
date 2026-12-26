// Plays work sessions into two assessments each: one that writes its edits the
// way a save does, with writeEdits, and one that writes a row for every edit.
// What the history says has to be the same for both.
import { and, asc, eq } from 'drizzle-orm'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentVersions, users } from '../../src/db/schema.js'
import { canonicalJson } from '../../src/utils/canonicalJson.js'
import { diffStates, type EditRecord } from '../../src/utils/diffStates.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { versionAuthorNames } from '../../src/utils/versionAuthors.js'
import { isEmpty, versionContent, versionHash } from '../../src/utils/versionHash.js'
import { writeEdits } from '../../src/utils/writeEdits.js'
import { createAssessment, createProject, createUser, type SeededUser } from './fixtures.js'

export type PlayedSave = {
  by: number
  opens?: boolean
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
 * transaction, whatever session they are of, so a step has one time.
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
        const inRows = async (assessmentVersionId: string) => {
          if (edits.length > 0) await tx.insert(assessmentEdits).values(edits.map(edit => ({ ...edit, assessmentVersionId })))
        }
        await (save.asBefore ? inRows(open[number].runs) : writeEdits(tx, open[number].runs, edits))
        await inRows(open[number].everyEdit)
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

// What the history shows of a version: of every field the first old and the
// last new value, for everyone together and for each person apart, with the
// persons in the order they came to it.
function shown(rows: Awaited<ReturnType<typeof rowsOf>>) {
  const fields: Record<string, { oldValue: unknown; newValue: unknown }> = {}
  const authors: Record<string, string[]> = {}
  for (const { fieldId, editedBy, oldValue, newValue } of rows) {
    for (const key of [fieldId, `${fieldId} ${editedBy}`]) fields[key] = { oldValue: (fields[key] ?? { oldValue }).oldValue, newValue }
    if (!(authors[fieldId] ??= []).includes(editedBy)) authors[fieldId].push(editedBy)
  }
  return { fields, authors }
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

/** The answers that were emptied in a version and that its runs do not hold. */
export async function lostWhenEmptied({ runs, everyEdit }: Played, version: number) {
  // Both stores write a save in one transaction, so at one time.
  const from = ({ fieldId, oldValue, editedAt }: Awaited<ReturnType<typeof rowsOf>>[number]) => canonicalJson([fieldId, oldValue, editedAt.getTime()])
  const held = new Set((await rowsOf(runs, version)).map(from))
  const content = (value: any) => (isEmpty(value?.value) ? null : value.value)
  const emptied = (await rowsOf(everyEdit, version))
    .filter(row => row.editType === 'answer_change' && content(row.oldValue) !== null && content(row.newValue) === null)
  return { emptied: emptied.length, lost: emptied.filter(row => !held.has(from(row))).map(row => row.fieldId) }
}
