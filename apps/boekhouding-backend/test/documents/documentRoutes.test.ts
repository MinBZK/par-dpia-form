// How a browser opens the document of an assessment and gets what it lacks.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { applyStateToDoc, LAYOUT_VERSION, stateFromDoc, type AssessmentState } from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { MAX_CLIENT_IDS } from '../../src/documents/documentCodec.js'
import { openDocument } from '../../src/documents/documentExchange.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { afterPages, call, open, positionOf, replicaOf } from '../helpers/documentClient.js'
import { answer, put, stateOf, storedAssessment, storedDocument, URN } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

const STATE = stateOf({ '1.1': answer('Een nieuw systeem'), '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
const OTHER = stateOf({ '1.1': answer('Een ander systeem'), '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })

let leads: FastifyInstance
let without: FastifyInstance
let sam: SeededUser
let assessmentId: string

beforeAll(async () => {
  leads = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
  without = await buildApp({ logger: false, documentsEnabled: false })
  await Promise.all([leads.ready(), without.ready()])
})

afterAll(async () => {
  await Promise.all([leads.close(), without.close()])
  await getJwks().close()
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  assessmentId = (await createAssessment(project.id, sam.id, { cachedState: STATE })).id
})

const change = (set: Partial<typeof assessmentDocuments.$inferInsert> | Record<string, unknown>) =>
  db.update(assessmentDocuments).set(set).where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))

async function opened() {
  const res = await open(leads, sam, assessmentId)
  expect(res.statusCode).toBe(200)
  return res.json()
}

const save = async (server: FastifyInstance, state: unknown) => {
  const { currentVersion } = await storedAssessment(assessmentId)
  expect((await put(server, sam, assessmentId, { state, expectedVersion: currentVersion })).statusCode).toBe(200)
}

const heldBy = (doc: Y.Doc, previous = STATE) => stateFromDoc(doc, { previous: previous as unknown as AssessmentState })

const refusal = (reason: string) => ({ status: 409, title: 'Conflict', reason })

describe('opening the document', () => {
  it('makes one for an assessment without, and leaves the assessment as it is', async () => {
    const before = await db.select().from(assessmentInstances)

    const first = await opened()

    expect(Object.keys(first).sort()).toEqual(['lineage', 'layout', 'revision', 'seq', 'state'].sort())
    expect(first).toMatchObject({ seq: 0, revision: 1, layout: LAYOUT_VERSION })
    expect(heldBy(replicaOf(first).doc)).toEqual(STATE)
    expect(await db.select().from(assessmentInstances)).toEqual(before)
    expect(await db.$count(assessmentVersions)).toBe(0)
    expect(await opened()).toEqual(first)
  })

  it.each([
    ['under a next revision', () => save(without, OTHER)],
    ['under the same revision', () => db.update(assessmentInstances).set({ cachedState: OTHER }).where(eq(assessmentInstances.id, assessmentId))],
  ])('brings along what a server without documents stored %s', async (_how, store) => {
    const first = await opened()
    await store()

    const second = await opened()

    expect(second).toMatchObject({ lineage: first.lineage, seq: first.seq + 1, revision: (await storedAssessment(assessmentId)).currentVersion })
    expect(heldBy(replicaOf(second).doc, OTHER)).toEqual(OTHER)
  })

  it('moves only the revision when the content is the same', async () => {
    const first = await opened()
    await change({ revision: 0 })

    expect(await opened()).toEqual(first)
    expect((await storedDocument(assessmentId))!.revision).toBe(1)
  })

  it.each([
    ['cannot be read', { state: Buffer.from([1, 2, 3]) }],
    ['has another layout', { layout: LAYOUT_VERSION + 1 }],
  ])('builds one anew that %s, and that has another lineage', async (_how, set) => {
    const first = await opened()
    await change(set)

    const second = await opened()

    expect(second.lineage).not.toBe(first.lineage)
    expect(heldBy(replicaOf(second).doc)).toEqual(STATE)
  })

  it('builds one anew that more pages wrote in than it keeps, and a tab that has it opens again', async () => {
    const tab = replicaOf(await opened())
    await change({ state: afterPages((await storedDocument(assessmentId))!.state, MAX_CLIENT_IDS) })

    const second = await opened()

    expect(second.lineage).not.toBe(tab.lineage)
    const { doc: rebuilt } = replicaOf(second)
    expect(rebuilt.store.clients.size).toBe(1)
    expect(heldBy(rebuilt)).toEqual(STATE)
    const res = await call(leads, sam, assessmentId, '_sync', positionOf(tab))
    expect(res.json()).toMatchObject(refusal('lineage'))
  })

  it('does not wait for a save on its way when the document is up to date', async () => {
    const first = await opened()
    await db.transaction(async (tx) => {
      await tx.select().from(assessmentInstances).where(eq(assessmentInstances.id, assessmentId)).for('update')
      expect(await opened()).toEqual(first)
    })
  })

  it('has a limit of its own', async () => {
    expect((await open(leads, sam, assessmentId)).headers['x-ratelimit-limit']).toBe('60')
  })

  it('gives another lineage when an older server raised only the generation', async () => {
    const first = await opened()
    await change({ generation: 2 })
    expect((await opened()).lineage).not.toBe(first.lineage)
  })

  it.each([
    ['that names no questionnaire', {}],
    ['that misses what the format asks for', stateOf(STATE.answers, { metadata: { urn: URN } })],
    ['with more open text answers than a document takes', stateOf({ '16.1': Array.from({ length: 1001 }, (_, _index) => ({ _index, '16.1.1': answer('a'), '16.1.2': answer('b') })) })],
  ])('is refused for a stored state %s, and keeps none of the earlier content', async (_what, cachedState) => {
    await opened()
    await db.update(assessmentInstances).set({ cachedState }).where(eq(assessmentInstances.id, assessmentId))

    const res = await open(leads, sam, assessmentId)

    expect(res.statusCode).toBe(409)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toMatchObject(refusal('document-unavailable'))
    const [{ state }] = await db.select().from(assessmentDocuments)
    expect(Buffer.from(state)).toEqual(Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())))
    expect((await storedAssessment(assessmentId)).cachedState).toEqual(cachedState)
  })

  it('is refused for an assessment that was deleted after the access check', async () => {
    await expect(openDocument(randomUUID(), leads.log, () => {})).rejects.toMatchObject({ reason: 'document-unavailable' })
  })
})

describe('asking what is new', () => {
  it('gives nothing to a tab that has the latest', async () => {
    const res = await call(leads, sam, assessmentId, '_sync', positionOf(replicaOf(await opened())))
    expect(res.statusCode).toBe(204)
    expect(res.body).toBe('')
  })

  it('gives a tab that is behind only what it lacks', async () => {
    const tab = replicaOf(await opened())
    await save(leads, OTHER)

    const res = await call(leads, sam, assessmentId, '_sync', positionOf(tab))

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ lineage: tab.lineage, seq: 1, revision: 2, update: expect.any(String) })
    const update = new Uint8Array(Buffer.from(res.json().update, 'base64'))
    expect(update.length).toBeLessThan((await storedDocument(assessmentId))!.state.length)
    Y.applyUpdate(tab.doc, update)
    expect(heldBy(tab.doc, OTHER)).toEqual(OTHER)
  })

  it('gives a tab that has part of it the rest, also when it wrote something of its own', async () => {
    const tab = replicaOf(await opened())
    await save(leads, OTHER)
    applyStateToDoc(tab.doc, stateOf({ ...STATE.answers, '4': answer('Van deze tab') }) as unknown as AssessmentState, { isText: () => true })

    const res = await call(leads, sam, assessmentId, '_sync', positionOf(tab))

    Y.applyUpdate(tab.doc, new Uint8Array(Buffer.from(res.json().update, 'base64')))
    expect(tab.doc.getText('t:1.1').toString()).toBe('Een ander systeem')
    expect(tab.doc.getText('t:4').toString()).toBe('Van deze tab')
  })

  it('does not wait for a save on its way', async () => {
    const tab = replicaOf(await opened())
    await db.transaction(async (tx) => {
      await tx.select().from(assessmentInstances).where(eq(assessmentInstances.id, assessmentId)).for('update')
      expect((await call(leads, sam, assessmentId, '_sync', positionOf(tab))).statusCode).toBe(204)
    })
  })

  it.each<[string, () => Promise<unknown>]>([
    ['was built anew', () => change({ lineage: sql`gen_random_uuid()` })],
    ['was built anew by an older server, which raises only the generation', () => change({ generation: 2 })],
    ['has another layout', () => change({ layout: LAYOUT_VERSION + 1 })],
    ['went back in time', () => change({ seq: 0 })],
    ['is gone', () => db.delete(assessmentDocuments)],
    ['cannot be read', () => change({ seq: 9, state: Buffer.from([1, 2, 3]) })],
  ])('is refused with "lineage" when the stored document %s', async (_how, happen) => {
    await opened()
    await save(leads, OTHER)
    const tab = replicaOf(await opened())
    await happen()

    const res = await call(leads, sam, assessmentId, '_sync', positionOf(tab))

    expect(res.statusCode).toBe(409)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toMatchObject({ ...refusal('lineage'), instance: `/api/v1/assessments/${assessmentId}/document/_sync` })
  })

  it('is refused with "reload" for a browser with another layout, before anything else', async () => {
    const tab = positionOf(replicaOf(await opened()))
    const res = await call(leads, sam, assessmentId, '_sync', { ...tab, lineage: 'x', layout: LAYOUT_VERSION + 1 })
    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject(refusal('reload'))
  })

  it.each([
    ['a vector that is not base64', { vector: '%%%' }],
    ['a vector that Yjs cannot read', { vector: Buffer.from([5, 1]).toString('base64') }],
    ['a vector that is empty', { vector: '' }],
    ['no vector', { vector: undefined }],
    ['a seq below zero', { seq: -1 }],
    ['a layout that is no number', { layout: 'een' }],
    ['no lineage', { lineage: undefined }],
    ['a lineage that the database cannot take', { lineage: 'a\0b' }],
  ])('is a bad request with %s', async (_what, wrong) => {
    const res = await call(leads, sam, assessmentId, '_sync', { ...positionOf(replicaOf(await opened())), ...wrong })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({ status: 400, detail: expect.stringContaining('Ongeldige verzoekgegevens') })
  })
})

describe('who may', () => {
  const REQUESTS: [string, (server: FastifyInstance, user: SeededUser | null, id: string) => ReturnType<typeof open>][] = [
    ['open the document', (server, user, id) => open(server, user, id)],
    ['ask what is new', async (server, user, id) => {
      const tab = replicaOf(await opened())
      return call(server, user, id, '_sync', { ...positionOf(tab), vector: Buffer.from([0]).toString('base64') })
    }],
  ]

  describe.each(REQUESTS)('%s', (_what, request) => {
    it.each(['owner', 'editor', 'commenter', 'viewer'] as const)('a member who is %s', async (role) => {
      const { projectId } = (await db.select().from(assessmentInstances))[0]
      const member = await createUser()
      await addMember(projectId, member.id, role)
      expect((await request(leads, member, assessmentId)).statusCode).toBeLessThan(300)
    })

    it('not a member of another project, and not a stranger', async () => {
      const noor = await createUser({ displayName: 'Noor' })
      await addMember((await createProject(noor.id)).id, noor.id, 'owner')
      expect((await request(leads, noor, assessmentId)).statusCode).toBe(403)
      expect((await request(leads, null, assessmentId)).statusCode).toBe(401)
    })

    it('nobody for an assessment that does not exist', async () => {
      expect((await request(leads, sam, randomUUID())).statusCode).toBe(404)
      expect((await request(leads, sam, 'geen-id')).statusCode).toBe(400)
    })

    it('nobody on a server where the document does not lead', async () => {
      const follows = await buildApp({ logger: false, documentsEnabled: true, documentLeads: false })
      const res = await request(follows, sam, assessmentId)
      const unknown = await follows.inject({ method: 'GET', url: '/api/v1/iets-anders' })
      expect(res.statusCode).toBe(404)
      expect(Object.keys(res.json())).toEqual(Object.keys(unknown.json()))
      await follows.close()
    })
  })
})

describe('the description of the API', () => {
  it('has these requests only where the document leads', async () => {
    const paths = async (documentLeads: boolean) => {
      const app = await buildApp({ logger: false, exposeApiDocs: true, documentsEnabled: true, documentLeads })
      const spec = (await app.inject({ method: 'GET', url: '/api/openapi.json' })).json()
      await app.close()
      return spec
    }
    const spec = await paths(true)
    const { get } = spec.paths['/api/v1/assessments/{assessmentId}/document']
    const { post } = spec.paths['/api/v1/assessments/{assessmentId}/document/_sync']
    expect(get.description).toContain('`document-unavailable`')
    expect(post.description).toContain('`reload`')
    expect(spec.tags.map((tag: { name: string }) => tag.name)).toContain('documents')

    const plain = await paths(false)
    expect(Object.keys(plain.paths).filter(path => path.includes('/document'))).toEqual([])
    expect(plain.tags.map((tag: { name: string }) => tag.name)).not.toContain('documents')
  })
})
