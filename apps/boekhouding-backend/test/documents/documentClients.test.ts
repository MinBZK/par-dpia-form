// Which user writes in a document under which Yjs client id.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocumentClients, assessmentDocuments, projects, users } from '../../src/db/schema.js'
import { bindClient, MAX_NEW_CLIENTS_PER_DAY, ownersOf } from '../../src/documents/documentClients.js'
import { MAX_OPEN_TEXTS } from '../../src/documents/documentCodec.js'
import { open } from '../helpers/documentClient.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, put, stateOf } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

let app: FastifyInstance
let sam: SeededUser
let noor: SeededUser
let projectId: string
let assessmentId: string

beforeAll(async () => {
  app = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
  await app.ready()
})

afterAll(async () => {
  await app.close()
  await getJwks().close()
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
  assessmentId = (await createAssessment(projectId, sam.id, { cachedState: stateOf({ '1.1': answer('Een systeem') }) })).id
})

const bind = (userId: string, clientId = 70_000) => bindClient(db, { assessmentId, userId, clientId })
const held = () => db
  .select({ clientId: assessmentDocumentClients.clientId, userId: assessmentDocumentClients.userId })
  .from(assessmentDocumentClients)

describe('a client id', () => {
  it('belongs to whoever uses it first', async () => {
    await bind(sam.id)
    await bind(sam.id)
    await expect(bind(noor.id)).rejects.toMatchObject({ reason: 'client-id' })
    expect(await held()).toEqual([{ clientId: 70_000, userId: sam.id }])
  })

  it('is asked for by the number, in each assessment apart', async () => {
    const other = (await createAssessment(projectId, sam.id)).id
    await bindClient(db, { assessmentId: other, userId: noor.id, clientId: 70_000 })
    await bind(sam.id)
    expect(await ownersOf(db, assessmentId, [70_000, 70_001, 70_000])).toEqual(new Map([[70_000, sam.id]]))
    expect(await ownersOf(db, assessmentId, [])).toEqual(new Map())
  })

  it('goes to one of two that ask for it at the same moment', async () => {
    const asked = [sam.id, noor.id, sam.id, noor.id]
    const outcomes = await Promise.allSettled(asked.map(id => bind(id)))
    const [{ userId }, ...others] = await held()
    expect(others).toEqual([])
    expect(outcomes.map(({ status }) => status)).toEqual(asked.map(id => (id === userId ? 'fulfilled' : 'rejected')))
  })

  it('is one of a limited number per person per day', async () => {
    await db.insert(assessmentDocumentClients).values(
      Array.from({ length: MAX_NEW_CLIENTS_PER_DAY }, (_, n) => ({ assessmentInstanceId: assessmentId, clientId: 1_000_000 + n, userId: sam.id })),
    )
    await expect(bind(sam.id)).rejects.toMatchObject({ reason: 'update-refused', check: 'clients' })
    // One that is known is no new one, and the limit is not that of a colleague.
    await bind(sam.id, 1_000_000)
    await bind(noor.id)

    await db.update(assessmentDocumentClients).set({ createdAt: sql`now() - interval '25 hours'` })
    await bind(sam.id, 70_001)
  })

  it('is forgotten when the document it occurs in is built anew', async () => {
    await open(app, sam, assessmentId)
    await bind(sam.id)
    await db.update(assessmentDocuments).set({ state: Buffer.from([1]) })
    await open(app, sam, assessmentId)
    expect(await held()).toEqual([])
  })

  it('is forgotten when that document is emptied', async () => {
    await open(app, sam, assessmentId)
    await bind(sam.id)
    const rows = Array.from({ length: MAX_OPEN_TEXTS + 1 }, (_, _index) => ({ _index, '16.1.1': answer('x') }))
    const res = await put(app, sam, assessmentId, { expectedVersion: 1, state: stateOf({ '16.1': rows }) })
    expect(res.statusCode).toBe(200)
    expect(await held()).toEqual([])
  })

  it('is forgotten with the person', async () => {
    const guest = await createUser()
    await Promise.all([bind(guest.id), bind(sam.id, 70_001)])
    await db.delete(users).where(eq(users.id, guest.id))
    expect(await held()).toEqual([{ clientId: 70_001, userId: sam.id }])
  })

  it('is forgotten with the assessment', async () => {
    await bind(sam.id)
    await db.delete(projects).where(eq(projects.id, projectId))
    expect(await held()).toEqual([])
  })
})
