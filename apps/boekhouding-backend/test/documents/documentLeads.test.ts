// What a server stores with the document in the lead, over the API and against
// Postgres. What it has in common with any other save is in the tests that
// vitest.config.ts runs once more with DOCUMENT_LEADS on.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { asc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { MAX_OPEN_TEXTS, MAX_REMOVED } from '../../src/documents/documentCodec.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { addMember, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, headersFor, put, stateOf, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

let leads: FastifyInstance
let alsoLeads: FastifyInstance
let without: FastifyInstance
let sam: SeededUser
let noor: SeededUser
let projectId: string

beforeAll(async () => {
  leads = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
  alsoLeads = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
  without = await buildApp({ logger: false, documentsEnabled: false, documentLeads: true })
  await Promise.all([leads, alsoLeads, without].map(app => app.ready()))
})

afterAll(async () => {
  await Promise.all([leads, alsoLeads, without].map(app => app.close()))
  await getJwks().close()
})

beforeEach(async () => {
  vi.restoreAllMocks()
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
  await addMember(projectId, noor.id, 'editor')
})

const post = async (app: FastifyInstance, state?: unknown) => app.inject({
  method: 'POST',
  url: `/api/v1/projects/${projectId}/assessments`,
  headers: await headersFor(sam),
  payload: { assessmentType: 'dpia', ...(state !== undefined && { state }) },
})

async function create(app: FastifyInstance, state?: unknown): Promise<string> {
  const res = await post(app, state)
  expect(res.statusCode).toBe(201)
  return res.json().id
}

async function save(app: FastifyInstance, assessmentId: string, state: unknown, more: Record<string, unknown> = {}) {
  const { currentVersion } = await storedAssessment(assessmentId)
  const res = await put(app, sam, assessmentId, { state, expectedVersion: currentVersion, ...more })
  expect(res.statusCode).toBe(200)
  return res
}

const ofDocuments = (calls: unknown[][]) => calls.filter(([, line]) => String(line).startsWith('Document:'))

const start = stateOf({
  '1.1': answer('Een voorstel'),
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
})
/** The state with a list for everything it has none of. */
const withEmptyLists = {
  ...start,
  metadata: { ...start.metadata, completedTasks: [] },
  answers: { ...start.answers, '7.2': [] },
  _prescanAnswers: {},
}
const tooMany = stateOf(Object.fromEntries(Array.from({ length: MAX_OPEN_TEXTS + 1 }, (_, n) => [`4[${n}]`, answer(`Rij ${n}`)])))

describe('without DOCUMENTS_ENABLED', () => {
  it('nothing leads', async () => {
    const id = await create(without, withEmptyLists)
    expect((await storedAssessment(id)).cachedState).toEqual(withEmptyLists)
    const changed = { ...withEmptyLists, answers: { ...withEmptyLists.answers, '1.1': answer('Een beter voorstel') } }
    await save(without, id, changed)
    expect((await storedAssessment(id)).cachedState).toEqual(changed)
    expect(await db.select().from(assessmentDocuments)).toEqual([])
  })
})

describe('a new assessment', () => {
  it.each([
    ['without a state', undefined],
    ['from an import', start],
    ['from a pre-scan', { answers: { '1.1': answer('Een voorstel') }, _prescanAnswers: { '0.2': answer('ja'), '2.1': [{ _index: 0, '2.1.1': answer('nee') }] } }],
  ])('%s is stored as its document holds it, and its history starts with that', async (_name, state) => {
    const id = await create(leads, state)
    const { cachedState } = await storedAssessment(id)
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 1, seq: 0, isUpToDate: true })
    if (state) expect(cachedState).toMatchObject(state)

    const versions = await db.select().from(assessmentVersions)
    expect(versions).toMatchObject([{ version: 1, contentHash: versionHash(cachedState), contentUrn: 'urn:nl:dpia:3.0' }])
    expect(await db.select().from(assessmentEdits)).toMatchObject([{ editType: 'initial_state', newValue: cachedState }])
  })

  it('begins without empty lists', async () => {
    const id = await create(leads, withEmptyLists)
    expect((await storedAssessment(id)).cachedState).toEqual(start)
    expect(await db.select().from(assessmentEdits)).toMatchObject([{ editType: 'initial_state', newValue: start }])
  })

  it('answers what a server without documents answers', async () => {
    const [ours, theirs] = [(await post(leads, start)).json(), (await post(without, start)).json()]
    const own = { id: expect.any(String), name: expect.any(String), createdAt: expect.any(String), updatedAt: expect.any(String) }
    expect(ours).toEqual({ ...theirs, ...own })
    expect(Object.keys(ours)).toEqual(Object.keys(theirs))
  })

  it('with a state no document can take is stored as it came', async () => {
    const warn = vi.spyOn(leads.log, 'warn')
    const id = await create(leads, tooMany)
    expect((await storedAssessment(id)).cachedState).toEqual(tooMany)
    expect(await storedDocument(id)).toBeUndefined()
    expect(ofDocuments(warn.mock.calls)).toEqual([[{ assessmentId: id, error: 'OpenTextLimit' }, 'Document: not written']])
  })

  it('is not stored at all when its document cannot be', async () => {
    await db.execute(sql`ALTER TABLE assessment_documents ADD CONSTRAINT refuses_all CHECK (false)`)
    try {
      expect((await post(leads, start)).statusCode).toBe(500)
    } finally {
      await db.execute(sql`ALTER TABLE assessment_documents DROP CONSTRAINT refuses_all`)
    }
    expect(await db.select().from(assessmentInstances)).toEqual([])
  })
})

describe('a save', () => {
  const later = '2026-03-03T10:00:00.000Z'

  it('stores the times and names that came with it, in the state and in the history', async () => {
    const id = await create(leads, start)
    const changed = { ...answer('Een beter voorstel', later), lastEditedBy: 'Noor' }
    const state = stateOf({ '1.1': changed, '2.1': [{ _index: 0, '2.1.1': { ...answer('E-mailadres', later), lastEditedBy: 'Noor' } }] })
    await put(leads, noor, id, { state, expectedVersion: 1 })

    expect((await storedAssessment(id)).cachedState).toEqual(state)
    const edits = await db.select().from(assessmentEdits).where(eq(assessmentEdits.editType, 'answer_change')).orderBy(asc(assessmentEdits.fieldId))
    expect(edits).toMatchObject([
      { fieldId: 'urn:nl:dpia:3.0?=task_id=1.1', editedBy: noor.id, oldValue: answer('Een voorstel'), newValue: changed },
      { fieldId: 'urn:nl:dpia:3.0?=task_id=2.1.1&task_index=0', editedBy: noor.id, oldValue: answer('E-mailadres') },
    ])
  })

  it('that changes no answer brings its pre-scan answers along, and answers with the assessment as it was read', async () => {
    const id = await create(leads, start)
    const res = await save(leads, id, { ...start, _prescanAnswers: { '0.2': answer('Uit de pre-scan') } })
    expect(res.json()).toMatchObject({ currentVersion: 1, latestVersion: 1, cachedState: start })
    expect((await storedAssessment(id)).cachedState).toEqual({ ...start, _prescanAnswers: { '0.2': answer('Uit de pre-scan') } })
    expect(await storedDocument(id)).toMatchObject({ revision: 1, seq: 1, isUpToDate: true })
  })

  it('records nothing for lists that are empty, and none come back', async () => {
    const id = await create(leads, start)
    await save(leads, id, withEmptyLists)
    expect(await storedAssessment(id)).toEqual({ currentVersion: 1, cachedState: start })
    expect(await db.select().from(assessmentEdits)).toHaveLength(1)
  })

  it('records nothing for the empty lists of a state that a server without documents stored', async () => {
    const id = await create(without, withEmptyLists)
    await save(leads, id, { ...start, answers: { ...start.answers, '3.1': answer('ja') } })
    const edits = await db.select().from(assessmentEdits).where(eq(assessmentEdits.editType, 'answer_change'))
    expect(edits.map(edit => edit.fieldId)).toEqual(['urn:nl:dpia:3.0?=task_id=3.1'])
  })

  it('stores text with half a character in it, with a replacement for that half', async () => {
    const id = await create(leads, start)
    await save(leads, id, stateOf({ '1.1': answer('Een half teken: \ud83d') }))
    expect((await storedAssessment(id)).cachedState).toEqual(stateOf({ '1.1': answer('Een half teken: \ufffd') }))
    expect(await storedDocument(id)).toMatchObject({ revision: 2, isUpToDate: true })
  })

  it('of two at once wins or is refused', async () => {
    const id = await create(leads, start)
    const texts = ['Van Sam', 'Van Noor']
    const saves = await Promise.all([
      put(leads, sam, id, { state: stateOf({ '1.1': answer(texts[0]) }), expectedVersion: 1 }),
      put(alsoLeads, noor, id, { state: stateOf({ '1.1': answer(texts[1]) }), expectedVersion: 1 }),
    ])
    expect(saves.map(res => res.statusCode).sort()).toEqual([200, 409])
    const document = await storedDocument(id)
    expect(document).toMatchObject({ generation: 1, revision: 2, seq: 1, isUpToDate: true })
    expect(document?.held.answers['1.1']).toEqual({ value: texts[saves.findIndex(res => res.statusCode === 200)] })
  })

  it('takes a restored version as a state over the document', async () => {
    const id = await create(leads, start)
    await save(leads, id, stateOf({ '1.1': answer('Een beter voorstel', later) }))
    const { lineage } = (await storedDocument(id))!
    await save(leads, id, start, { newVersion: true, changeDescription: 'Versie 1 hersteld' })
    expect(await storedAssessment(id)).toEqual({ currentVersion: 3, cachedState: start })
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 3, seq: 2, lineage, isUpToDate: true })
  })
})

describe('the stored state', () => {
  it('counts when the document says something else under the same revision', async () => {
    const id = await create(leads, start)
    const other = new Y.Doc()
    Y.applyUpdate(other, (await storedDocument(id))!.state)
    other.getText('t:1.1').insert(0, 'Niet opgeslagen. ')
    await db.update(assessmentDocuments).set({ state: Y.encodeStateAsUpdate(other) })

    const info = vi.spyOn(leads.log, 'info')
    await save(leads, id, { ...start, answers: { ...start.answers, '3.1': answer('ja') } })
    expect((await storedAssessment(id)).cachedState.answers).toEqual({ ...start.answers, '3.1': answer('ja') })
    expect(await storedDocument(id)).toMatchObject({ revision: 2, isUpToDate: true })
    expect(ofDocuments(info.mock.calls)).toEqual([[{ assessmentId: id, behind: 0 }, 'Document: was behind the stored state']])
    // The edit is the change of this save alone.
    const edits = await db.select().from(assessmentEdits).where(eq(assessmentEdits.editType, 'answer_change'))
    expect(edits).toMatchObject([{ fieldId: 'urn:nl:dpia:3.0?=task_id=3.1' }])
  })

  it('is from before the format: the next save goes into a document and is compared with it all the same', async () => {
    const id = await create(without, start)
    await db.update(assessmentInstances).set({ cachedState: { dpia: { answers: { '1.1': answer('Oud') } } } }).where(eq(assessmentInstances.id, id))
    await save(leads, id, start)
    expect(await storedAssessment(id)).toEqual({ currentVersion: 2, cachedState: start })
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 2, isUpToDate: true })
  })
})

describe('a state with more open answers than a document takes', () => {
  it('is saved as it came and empties the document, and the next one that fits fills it', async () => {
    const id = await create(leads, start)
    const before = (await storedDocument(id))!
    const warn = vi.spyOn(leads.log, 'warn')

    const unordered = { ...tooMany, answers: { ...tooMany.answers, '2.1': [{ _index: 1 }, { _index: 0 }], '7.2': [] } }
    await save(leads, id, unordered)
    expect(await storedAssessment(id)).toEqual({ currentVersion: 2, cachedState: unordered })
    const [emptied] = await db.select().from(assessmentDocuments)
    expect(emptied).toMatchObject({ generation: 2, seq: 1 })
    expect(emptied.lineage).not.toBe(before.lineage)
    expect(Buffer.from(emptied.state).includes('Een voorstel')).toBe(false)
    expect(ofDocuments(warn.mock.calls)).toEqual([[{ assessmentId: id, error: 'OpenTextLimit' }, 'Document: not written']])

    await save(leads, id, start)
    expect(await storedAssessment(id)).toEqual({ currentVersion: 3, cachedState: start })
    expect(await storedDocument(id)).toMatchObject({ generation: 2, revision: 3, seq: 2, isUpToDate: true })
  })
})

describe('a document that does not hold the stored state', () => {
  // A server without documents stored one that no document can take, so this
  // document goes on from an older one. Its change is not that of the save.
  it('is not compared with the edits of the save that brings it up to date', async () => {
    const id = await create(leads, start)
    await save(without, id, tooMany)
    const [info, warn] = [vi.spyOn(leads.log, 'info'), vi.spyOn(leads.log, 'warn')]
    const next = stateOf({ ...start.answers, '3.1': answer('ja') })
    await save(leads, id, next)

    expect(await storedAssessment(id)).toEqual({ currentVersion: 3, cachedState: next })
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 3, isUpToDate: true })
    expect(ofDocuments(info.mock.calls)).toEqual([[{ assessmentId: id, behind: 1 }, 'Document: was behind the stored state']])
    expect(ofDocuments(warn.mock.calls)).toEqual([])
  })
})

describe('a document that keeps much of what is gone', () => {
  it('goes on, and keeps its lineage', async () => {
    const id = await create(leads, start)
    const { lineage } = (await storedDocument(id))!
    const rows = (first: number) => stateOf({ '2.1': Array.from({ length: MAX_REMOVED }, (_, n) => ({ _index: first + n })) })
    const warn = vi.spyOn(leads.log, 'warn')
    for (const state of [rows(0), rows(MAX_REMOVED), start]) await save(leads, id, state)

    const document = await storedDocument(id)
    expect(document).toMatchObject({ generation: 1, lineage, seq: 3, isUpToDate: true })
    expect(document!.doc.getMap('instances')._map.size).toBeGreaterThan(MAX_REMOVED)
    expect(ofDocuments(warn.mock.calls)).toEqual([])
  })
})
