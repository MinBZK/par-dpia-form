// What a save does to the document of an assessment, over the API. Runs once
// more with the document in the lead, see vitest.config.ts.
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { NoopLogger } from 'drizzle-orm/logger'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { buildApp } from '../../src/app.js'
import { config } from '../../src/config.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments } from '../../src/db/schema.js'
import { addMember, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, headersFor, put, stateOf, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

let on: FastifyInstance
let off: FastifyInstance
let sam: SeededUser
let projectId: string

beforeAll(async () => {
  on = await buildApp({ logger: false, documentsEnabled: true })
  off = await buildApp({ logger: false, documentsEnabled: false })
  await Promise.all([on.ready(), off.ready()])
})

afterAll(async () => {
  await Promise.all([on.close(), off.close()])
  await getJwks().close()
})

beforeEach(async () => {
  vi.restoreAllMocks()
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam van der Berg' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
})

async function create(app: FastifyInstance, state?: unknown): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', ...(state !== undefined && { state }) },
  })
  expect(res.statusCode).toBe(201)
  return res.json().id
}

async function save(app: FastifyInstance, assessmentId: string, state: unknown, more: Record<string, unknown> = {}) {
  const { currentVersion } = await storedAssessment(assessmentId)
  const res = await put(app, sam, assessmentId, { state, expectedVersion: currentVersion, ...more })
  expect(res.statusCode).toBe(200)
  return res
}

const start = stateOf({
  '1.1': answer('Een voorstel'),
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
})

describe('with documents off', () => {
  it('no save touches a document', async () => {
    const id = await create(off, start)
    await save(off, id, stateOf({ '1.1': answer('Een beter voorstel') }))
    await save(off, id, stateOf({ '1.1': answer('Een beter voorstel', '2026-03-03T00:00:00.000Z') }))
    expect(await db.select().from(assessmentDocuments)).toEqual([])
  })
})

describe('with documents on', () => {
  it.each([
    ['an empty assessment', undefined],
    ['an import', start],
  ])('%s gets its document at the first save, or right away when it leads', async (_name, state) => {
    const id = await create(on, state)
    const made = await storedDocument(id)
    if (config.documentLeads) expect(made).toMatchObject({ generation: 1, revision: 1, isUpToDate: true })
    else expect(made).toBeUndefined()

    await save(on, id, stateOf({ ...start.answers, '3.1': answer('ja') }))
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 2, isUpToDate: true })
  })

  it('every save after that brings it along: text, rows, completed sections and a restore', async () => {
    const id = await create(on, start)
    const nested = {
      '6.1': [{ _index: 0, '6.1.0': answer('Eerste') }, { _index: 1, '6.1.0': answer('Tweede') }],
      '6.1.1': [
        { _index: 0, '6.1.1.1': answer('Bij de eerste') },
        { _index: 1, '6.1': 0, '6.1.1.1': answer('Ook bij de eerste') },
      ],
    }
    const states = [
      stateOf({ ...start.answers, '1.1': answer('Een beter voorstel') }),
      stateOf({ ...start.answers, ...nested }),
      stateOf({ ...start.answers, '6.1': nested['6.1'], '6.1.1': [nested['6.1.1'][1]] }),
      { ...start, metadata: { ...start.metadata, completedTasks: ['1', '2'] } },
    ]
    let revision = 1
    for (const state of states) {
      await save(on, id, state)
      expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: ++revision, isUpToDate: true })
    }
    await save(on, id, states[0], { changeDescription: 'Versie 2 hersteld' })
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: ++revision, isUpToDate: true })
  })

  it('a save that changes no answer still brings along what the document holds next to the answers', async () => {
    const id = await create(on, start)
    await save(on, id, stateOf({ ...start.answers, '1.1': answer('Een beter voorstel') }))
    const answers = { ...start.answers, '1.1': answer('Een beter voorstel') }

    await save(on, id, stateOf(answers, { _prescanAnswers: { '0.2': answer('Uit de pre-scan') } }))
    const document = await storedDocument(id)
    expect(document).toMatchObject({ generation: 1, revision: 2, isUpToDate: true })
    expect(document?.held._prescanAnswers).toEqual({ '0.2': answer('Uit de pre-scan') })
    expect((await storedAssessment(id)).currentVersion).toBe(2)
  })

  it('an empty version raises the revision of the document and nothing else', async () => {
    const id = await create(on, start)
    await save(on, id, stateOf({ '1.1': answer('Een voorstel') }))
    const before = await storedDocument(id)
    await save(on, id, stateOf({ '1.1': answer('Een voorstel') }), { newVersion: true })
    const after = await storedDocument(id)
    expect(after).toMatchObject({ generation: 1, revision: 3, isUpToDate: true })
    expect(after?.state).toEqual(before?.state)
  })

  it('another version of the questionnaire starts a new generation', async () => {
    const id = await create(on, start)
    await save(on, id, stateOf({ '1.1': answer('Een voorstel') }))
    const warn = vi.spyOn(on.log, 'warn')
    await save(on, id, stateOf({ '1.1': answer('Een voorstel') }, {}, 'urn:nl:dpia:4.0'))
    expect(await storedDocument(id)).toMatchObject({ generation: 2, revision: 3, isUpToDate: true })
    expect(warn.mock.calls.filter(([, line]) => line?.startsWith('Document:'))).toEqual([
      [{ assessmentId: id, reason: 'urn', generation: 2 }, 'Document: rebuilt'],
    ])
  })

  /** A state the route accepts and no document can take. */
  function refusedOf(answers: Record<string, unknown>) {
    let deep: unknown = 'Geheimschrift'
    for (let n = 0; n < 20; n++) deep = { Geheimschrift: deep }
    return stateOf(answers, { _prescanAnswers: { '0.2': { ...answer('ja'), bron: deep } } })
  }

  it('a state the document cannot take is saved all the same, and the log does not say what is in it', async () => {
    const refused = refusedOf({ '1.1': answer('Een beter voorstel') })
    const id = await create(off, start)
    const warn = vi.spyOn(on.log, 'warn')

    await save(on, id, refused)
    expect(await storedAssessment(id)).toMatchObject({ currentVersion: 2, cachedState: refused })
    expect(await storedDocument(id)).toBeUndefined()
    expect(warn.mock.calls).toEqual([[{ assessmentId: id, error: 'InvalidStateError' }, 'Document: not written']])

    // The next state it can take makes the document after all.
    await save(on, id, start)
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 3, isUpToDate: true })
  })

  it.each([
    ['removes a text', { '1.1': answer('Naam: ') }, 3, 2],
    ['changes no answer', { '1.1': answer('Naam: Kluisnummer') }, 2, 1],
  ])('such a state that %s leaves nothing in the document there was', async (_name, answers, currentVersion, revision) => {
    const id = await create(on, start)
    await save(on, id, stateOf({ '1.1': answer('Naam: Kluisnummer') }))
    const [before] = await db.select().from(assessmentDocuments)
    expect(before).toMatchObject({ generation: 1, revision: 2 })
    expect(Buffer.from(before.state).includes('Kluisnummer')).toBe(true)

    await save(on, id, refusedOf(answers))
    expect(await storedAssessment(id)).toMatchObject({ currentVersion, cachedState: refusedOf(answers) })
    const [after] = await db.select().from(assessmentDocuments)
    expect(after).toMatchObject({ generation: 2, revision })
    expect(Buffer.from(after.state).includes('Naam')).toBe(false)
    expect(Buffer.from(after.state).includes('Kluisnummer')).toBe(false)

    // The next state it can take goes into the same document.
    await save(on, id, start)
    expect(await storedDocument(id)).toMatchObject({ generation: 2, revision: currentVersion + 1, isUpToDate: true })
  })

  it('renaming, closing a version and describing one leave the document alone', async () => {
    const id = await create(on, start)
    await save(on, id, stateOf({ '1.1': answer('Een beter voorstel') }))
    const before = await db.select().from(assessmentDocuments)
    const headers = await headersFor(sam)

    expect((await put(on, sam, id, { name: 'Andere naam' })).statusCode).toBe(200)
    const closed = await on.inject({ method: 'POST', url: `/api/v1/assessments/${id}/versions/_close`, headers })
    expect(closed.statusCode).toBe(200)
    const described = await on.inject({
      method: 'PATCH', url: `/api/v1/assessments/${id}/versions/2`, headers, payload: { changeDescription: 'Voor de FG' },
    })
    expect(described.statusCode).toBe(200)
    expect(await db.select().from(assessmentDocuments)).toEqual(before)
  })

  it('the query of the README empties every document, and the next save fills it under a new generation', async () => {
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf-8')
    const query = sql.raw(/^UPDATE assessment_documents$[^;]*;/m.exec(readme)![0])
    const id = await create(off, start)
    await save(on, id, stateOf({ '1.1': answer('Naam: Kluisnummer') }))
    await save(off, id, stateOf({ '1.1': answer('Naam: ') }))
    const [before] = await db.select().from(assessmentDocuments)

    await db.execute(query)
    const emptied = await db.select().from(assessmentDocuments)
    expect(emptied).toMatchObject([{ generation: 2, revision: 0, seq: 1 }])
    expect(emptied[0].lineage).not.toBe(before.lineage)
    expect([...emptied[0].state]).toEqual([...Y.encodeStateAsUpdate(new Y.Doc())])
    await db.execute(query)
    expect(await db.select().from(assessmentDocuments)).toEqual(emptied)

    await save(on, id, stateOf({ '1.1': answer('Naam: niemand') }))
    const filled = await storedDocument(id)
    expect(filled).toMatchObject({ generation: 2, revision: 4, isUpToDate: true })
    expect([...filled!.doc.store.clients.keys()]).toEqual([2])
  })

  it('deleting the assessment deletes the document', async () => {
    const id = await create(on, start)
    await save(on, id, stateOf({ '1.1': answer('Een beter voorstel') }))
    const res = await on.inject({ method: 'DELETE', url: `/api/v1/assessments/${id}`, headers: await headersFor(sam) })
    expect(res.statusCode).toBe(204)
    expect(await db.select().from(assessmentDocuments).where(eq(assessmentDocuments.assessmentInstanceId, id))).toEqual([])
  })
})

describe('next to a save without documents', () => {
  /** The statements the first save of a new assessment takes, and the keys of the answer to it. */
  async function firstSave(app: FastifyInstance, state: unknown) {
    const id = await create(off, start)
    const query = vi.spyOn(NoopLogger.prototype, 'logQuery')
    const res = await put(app, sam, id, { state, expectedVersion: 1 })
    const statements = query.mock.calls.map(([text]) => text)
    query.mockRestore()
    expect(res.statusCode).toBe(200)
    return { statements, keys: Object.keys(res.json()) }
  }

  const isLock = (statement: string) => statement.endsWith('for update')

  it.each([
    ['a change', stateOf({ ...start.answers, '1.1': answer('Een beter voorstel') }), 1],
    ['no change of content', stateOf(start.answers, { _prescanAnswers: { '0.2': answer('ja') } }), config.documentLeads ? 1 : 0],
  ])('a save with %s takes two statements more, and a lock when the document leads, and answers the same', async (_name, state, locks) => {
    const without = await firstSave(off, state)
    const withDocuments = await firstSave(on, state)

    const ofDocuments = (statement: string) => statement.includes('"assessment_documents"')
    const others = (statements: string[]) => statements.filter(statement => !ofDocuments(statement) && !isLock(statement))
    expect(without.statements.some(statement => statement.startsWith('update "assessment_instances"'))).toBe(true)
    expect(others(withDocuments.statements)).toEqual(others(without.statements))
    expect(withDocuments.statements.filter(isLock)).toHaveLength(locks)
    expect(withDocuments.statements.filter(ofDocuments).map(statement => statement.split(' ')[0])).toEqual(['select', 'insert'])
    expect(withDocuments.keys).toEqual(without.keys)
  })
})
