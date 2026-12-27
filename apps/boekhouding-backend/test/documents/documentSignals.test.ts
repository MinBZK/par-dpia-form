// What the tabs on an assessment hear when its document changes, whatever
// changed it, so that nobody writes on an old one.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { readAnswer, setText, setValue } from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentInstances } from '../../src/db/schema.js'
import { base64, bytesOf, call, open, positionOf, replicaOf, updateOf, type Replica } from '../helpers/documentClient.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, put, stateOf, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

const STATE = stateOf({ '1.1': answer('Een systeem'), '2.1': [{ _index: 0, '2.1.1': answer('Oud') }] })
const FIELD = '2.1[0]/2.1.1'

let app: FastifyInstance
let without: FastifyInstance
let sam: SeededUser
let noor: SeededUser
let assessmentId: string
let changed: ReturnType<typeof vi.spyOn>

beforeAll(async () => {
  app = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
  without = await buildApp({ logger: false, documentsEnabled: false })
  await Promise.all([app.ready(), without.ready()])
})

afterAll(async () => {
  await Promise.all([app.close(), without.close()])
  await getJwks().close()
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  const { id: projectId } = await createProject(sam.id)
  await addMember(projectId, sam.id, 'owner')
  await addMember(projectId, noor.id, 'editor')
  assessmentId = (await createAssessment(projectId, sam.id, { cachedState: STATE })).id
  changed = vi.spyOn(app.live, 'assessmentChanged')
})

afterEach(() => { vi.restoreAllMocks() })

async function tab(user: SeededUser): Promise<Replica> {
  return replicaOf((await open(app, user, assessmentId)).json())
}

/** Sends this change, or asks what is new, and takes in what comes back. */
async function sync(page: Replica, user: SeededUser, change?: (doc: Y.Doc) => void): Promise<void> {
  const update = change && base64(updateOf(page.doc, change))
  const res = await call(app, user, assessmentId, '_sync', { ...positionOf(page), ...(update && { update }) })
  if (res.statusCode === 204) return
  expect(res.statusCode).toBe(200)
  Y.applyUpdate(page.doc, bytesOf(res.json().update))
  page.seq = res.json().seq
}

const store = (cachedState: unknown) =>
  db.update(assessmentInstances).set({ cachedState }).where(eq(assessmentInstances.id, assessmentId))

async function save(server: FastifyInstance, state: unknown, more = {}) {
  const { currentVersion } = await storedAssessment(assessmentId)
  expect((await put(server, sam, assessmentId, { state, expectedVersion: currentVersion, ...more })).statusCode).toBe(200)
}

describe('a write that leaves the answers as they were', () => {
  it.each([['lower', 5_000_000, 6_000_000], ['higher', 6_000_000, 5_000_000]])('is heard, so an answer after it stays: that of the %s client id', async (_which, samsId, noorsId) => {
    const [mine, hers] = [await tab(sam), await tab(noor)]
    mine.doc.clientID = samsId
    hers.doc.clientID = noorsId

    // Changed without a connection, and put back.
    await sync(hers, noor, (doc) => { setValue(doc, FIELD, 'Anders'); setValue(doc, FIELD, 'Oud') })

    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)
    expect(changed.mock.calls).toEqual([[assessmentId, 1, 1]])
    // As a page does that hears of a later `seq` than it has.
    for (const [, , seq] of changed.mock.calls) if ((seq as number) > mine.seq) await sync(mine, sam)
    await sync(mine, sam, doc => setValue(doc, FIELD, 'Van Sam'))
    await sync(hers, noor)

    expect((await storedAssessment(assessmentId)).cachedState.answers['2.1']).toMatchObject([{ '2.1.1': { value: 'Van Sam' } }])
    for (const { doc } of [mine, hers]) expect(readAnswer(doc, FIELD)).toMatchObject({ value: 'Van Sam' })
    expect(changed.mock.calls.slice(1)).toEqual([[assessmentId, 2, 2]])
  })
})

describe('what a server without documents stored', () => {
  const other = stateOf({ ...STATE.answers, '4': answer('Van elders') })

  it('is heard once somebody opens the document, and not again after that', async () => {
    const page = await tab(sam)
    expect(changed).not.toHaveBeenCalled()
    await store(other)
    await tab(noor)
    expect(changed.mock.calls).toEqual([[assessmentId, 1, 1]])

    await sync(page, sam)
    expect(readAnswer(page.doc, '4')).toMatchObject({ value: 'Van elders' })
    await sync(page, sam)
    await tab(noor)
    expect(changed).toHaveBeenCalledOnce()
  })

  it('is heard too when no document can hold it', async () => {
    await tab(sam)
    await store({})
    for (let n = 0; n < 2; n++) expect((await open(app, noor, assessmentId)).statusCode).toBe(409)
    expect(changed.mock.calls).toEqual([[assessmentId, 1, 1]])
  })

  it('is heard when it comes along with an update that is refused', async () => {
    const page = await tab(sam)
    await store(other)
    const update = base64(updateOf(page.doc, doc => setText(doc, '99.9', 'Geen vraag')))
    expect((await call(app, sam, assessmentId, '_sync', { ...positionOf(page), update })).statusCode).toBe(422)
    expect(changed.mock.calls).toEqual([[assessmentId, 1, 1]])
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })
})

describe('a save of the whole assessment', () => {
  it('is heard with where the document is then, also when only the pre-scan answers changed', async () => {
    await tab(sam)
    await save(app, stateOf({ ...STATE.answers, '4': answer('Erbij') }))
    const withPrescan = { ...stateOf({ ...STATE.answers, '4': answer('Erbij') }), _prescanAnswers: { '0.2': answer('ja') } }
    await save(app, withPrescan)
    expect(changed.mock.calls).toEqual([[assessmentId, 2, 1], [assessmentId, 2, 2]])

    await save(app, withPrescan)
    expect(changed).toHaveBeenCalledTimes(2)
    // A new version with the same content leaves the document as it is.
    await save(app, withPrescan, { newVersion: true })
    expect(changed.mock.calls.slice(2)).toEqual([[assessmentId, 3, undefined]])
  })
})
