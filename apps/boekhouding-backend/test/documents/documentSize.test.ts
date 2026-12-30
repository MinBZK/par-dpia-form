// How large an assessment gets through its document. The limit is a small one
// here, so that a test can stand right at it.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { answerText, removeAnswer, setCompleted, setText, setValue } from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocumentClients, assessmentInstances } from '../../src/db/schema.js'
import { inspectUpdate } from '../../src/documents/browserUpdate.js'
import { storeUpdates } from '../../src/documents/documentUpdates.js'
import { STATE_BODY_LIMIT } from '../../src/utils/routeSchemas.js'
import { base64, bytesOf, call, open, positionOf, replicaOf, updateOf, type Replica } from '../helpers/documentClient.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, stateOf, storedAssessment, storedDocument, URN } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

const LIMIT = 20_000
const CEILING = 23_000

vi.mock('../../src/documents/browserUpdate.js', async load => ({
  ...await load<object>(), MAX_TOTAL_BYTES: 20_000, MAX_DOCUMENT_BYTES: 23_000,
}))

let app: FastifyInstance
let sam: SeededUser
let noor: SeededUser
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
  const { id } = await createProject(sam.id)
  await addMember(id, sam.id, 'editor')
  await addMember(id, noor.id, 'editor')
  assessmentId = (await createAssessment(id, sam.id)).id
})

const sizeOfState = async () => Buffer.byteLength(JSON.stringify((await storedAssessment(assessmentId)).cachedState))
const sizeOfDocument = async () => (await storedDocument(assessmentId))!.state.length

/** A page on an assessment with an open answer that makes its state this large. */
async function pageAt(bytes: number, more: Record<string, unknown> = {}, urn = URN): Promise<Replica> {
  const stateWith = (text: string) => stateOf({ '4': answer(text), '1.1': answer('Kort'), ...more }, {}, urn)
  const length = bytes - Buffer.byteLength(JSON.stringify(stateWith('')))
  await db.update(assessmentInstances).set({ cachedState: stateWith('x'.repeat(length)) })
  const page = replicaOf((await open(app, sam, assessmentId)).json())
  expect(await sizeOfState()).toBe(bytes)
  return page
}

const send = (page: Replica, update: Uint8Array) =>
  call(app, sam, assessmentId, '_sync', { ...positionOf(page), update: base64(update) })

async function write(page: Replica, change: (doc: Y.Doc) => void) {
  const res = await send(page, updateOf(page.doc, change))
  if (res.statusCode === 200) Y.applyUpdate(page.doc, bytesOf(res.json().update))
  return res
}

/** Each value takes the place of the one before it, which leaves its place in the document. */
const overwrite = (times: number) => (doc: Y.Doc) => {
  for (let n = 0; n < times; n++) {
    setValue(doc, '2.1[0]/2.1.1', `${n % 10}`)
    setValue(doc, '2.1[0]/2.1.2', `${n % 10}`)
  }
}

const TOO_LARGE = { status: 422, reason: 'too-large' }

describe('an assessment', () => {
  it('has the size of what fits in an ordinary save', async () => {
    const { MAX_TOTAL_BYTES, MAX_DOCUMENT_BYTES } = await vi.importActual<typeof import('../../src/documents/browserUpdate.js')>('../../src/documents/browserUpdate.js')
    expect(MAX_TOTAL_BYTES).toBe(49 * 1024 * 1024)
    expect(MAX_DOCUMENT_BYTES).toBe(53 * 1024 * 1024)
    expect(MAX_TOTAL_BYTES).toBeLessThan(STATE_BODY_LIMIT)
  })

  it('grows up to the limit and not past it', async () => {
    const page = await pageAt(LIMIT - 500)
    expect((await write(page, doc => answerText(doc, '4').insert(0, 'y'.repeat(500)))).statusCode).toBe(200)
    expect(await sizeOfState()).toBe(LIMIT)
    const before = [await db.select().from(assessmentInstances), await storedDocument(assessmentId)]

    const res = await write(page, doc => answerText(doc, '4').insert(0, 'z'))

    expect(res.statusCode).toBe(422)
    expect(res.json()).toMatchObject({ ...TOO_LARGE, detail: expect.stringContaining('te groot') })
    expect(JSON.stringify([await db.select().from(assessmentInstances), await storedDocument(assessmentId)])).toBe(JSON.stringify(before))
  })

  it('counts what the document keeps as well as its state', async () => {
    const page = await pageAt(2_000, { '2.1': [{ _index: 0 }] })
    const statuses: number[] = []
    while (statuses.at(-1) !== 422 && statuses.length < 20) statuses.push((await write(page, overwrite(200))).statusCode)

    expect(statuses.at(-1)).toBe(422)
    expect(statuses.length).toBeGreaterThan(1)
    expect(await sizeOfDocument()).toBeLessThanOrEqual(LIMIT)
    expect(await sizeOfDocument()).toBeGreaterThan(LIMIT / 2)
    expect(await sizeOfState()).toBeLessThan(LIMIT / 2)
  })
})

describe('an assessment above the limit', () => {
  it('gets smaller on its way to a later version of its questionnaire', async () => {
    const page = await pageAt(LIMIT + 5_000, {}, 'urn:nl:dpia:2.9')
    expect((await write(page, doc => answerText(doc, '4').delete(0, 100))).statusCode).toBe(200)
    expect(await sizeOfState()).toBe(LIMIT + 4_900)
    expect((await storedAssessment(assessmentId)).cachedState).toMatchObject({ metadata: { urn: URN } })
  })

  it('can only get smaller', async () => {
    const page = await pageAt(LIMIT + 5_000)
    expect((await send(page, updateOf(replicaCopy(page), doc => answerText(doc, '4').insert(0, 'z')))).json()).toMatchObject(TOO_LARGE)
    expect((await send(page, updateOf(replicaCopy(page), doc => setCompleted(doc, '1', true)))).json()).toMatchObject(TOO_LARGE)

    // One character less makes the document itself a little larger.
    const document = await sizeOfDocument()
    expect((await write(page, doc => answerText(doc, '4').delete(100, 1))).statusCode).toBe(200)
    expect(await sizeOfDocument()).toBeGreaterThan(document)
    expect(await sizeOfState()).toBe(LIMIT + 4_999)
    // A shorter value in the place of another one.
    expect((await write(page, doc => setText(doc, '1.1', 'K'))).statusCode).toBe(200)
    expect((await write(page, doc => removeAnswer(doc, '1.1'))).statusCode).toBe(200)

    expect((await write(page, doc => answerText(doc, '4').delete(0, 10_000))).statusCode).toBe(200)
    expect((await write(page, doc => setCompleted(doc, '1', true))).statusCode).toBe(200)
  })

  it('has a document that stops at a little more', async () => {
    const page = await pageAt(LIMIT + 1_000, { '2.1': [{ _index: 0, '2.1.1': answer('1'), '2.1.2': answer('1') }] })
    const oneLess = (change: (doc: Y.Doc) => void) => (doc: Y.Doc) => doc.transact(() => {
      answerText(doc, '4').delete(0, 1)
      change(doc)
    })
    // A lot of new values, and one character less.
    const res = await send(page, updateOf(replicaCopy(page), oneLess(overwrite(200))))
    expect(res.json()).toMatchObject(TOO_LARGE)

    const sizes: number[] = []
    while (sizes.length < 50 && (await write(page, oneLess(overwrite(10)))).statusCode === 200) sizes.push(await sizeOfDocument())
    expect(sizes.length).toBeGreaterThan(2)
    expect(sizes.length).toBeLessThan(50)
    expect(sizes.at(-1)).toBeGreaterThan(CEILING - 1_024)
    expect(sizes.at(-1)).toBeLessThanOrEqual(CEILING)

    // From here on only what goes.
    const next = replicaOf((await open(app, sam, assessmentId)).json())
    expect((await write(next, doc => answerText(doc, '4').delete(0, 1))).statusCode).toBe(200)
    expect((await write(next, doc => answerText(doc, '4').delete(0, 5_000))).statusCode).toBe(200)
    expect(await sizeOfDocument()).toBeLessThan(LIMIT)
    expect((await write(next, overwrite(10))).statusCode).toBe(200)
  })

  it('lets go at any size, unless that makes the document larger by more than what goes', async () => {
    const page = await pageAt(2 * CEILING)
    const scattered = (times: number) => (doc: Y.Doc) => doc.transact(() => {
      for (let n = 0; n < times; n++) answerText(doc, '4').delete(100 + n * 5, 1)
    })
    expect((await send(page, updateOf(replicaCopy(page), scattered(500)))).json()).toMatchObject(TOO_LARGE)
    expect((await write(page, scattered(20))).statusCode).toBe(200)
    expect((await write(page, doc => removeAnswer(doc, '4'))).statusCode).toBe(200)
    expect(await sizeOfDocument()).toBeLessThan(2_000)
  })

  it('gets no new row, and no question filled in', async () => {
    const page = await pageAt(LIMIT)
    const ask = () => call(app, sam, assessmentId, 'rows', { ...positionOf(page), requestId: randomUUID(), group: '2.1' })
    expect((await ask()).json()).toMatchObject(TOO_LARGE)
    const fill = () => call(app, sam, assessmentId, '_fill', { ...positionOf(page), address: '18', value: 'Een zin' })
    expect((await fill()).json()).toMatchObject(TOO_LARGE)
    expect((await write(page, doc => answerText(doc, '4').delete(0, 1_000))).statusCode).toBe(200)
    expect((await ask()).json()).toMatchObject({ index: 1 })
    expect((await fill()).json()).toMatchObject({ filled: true })
  })

  it('takes a shorter answer, and one that has nothing new', async () => {
    const page = await pageAt(LIMIT + 5_000, { '2.1': [{ _index: 0, '2.1.1': answer('Een lang antwoord') }] })
    const shorter = updateOf(page.doc, doc => setValue(doc, '2.1[0]/2.1.1', 'Kort'))
    expect((await send(page, shorter)).statusCode).toBe(200)
    expect((await send(page, shorter)).statusCode).toBe(200)
  })
})

describe('of several updates at once', () => {
  const store = (page: Replica, updates: [SeededUser, Uint8Array][]) => storeUpdates(
    assessmentId, page.lineage, updates.map(([{ id: userId }, update]) => ({ userId, update: inspectUpdate(update) })), app.log,
  )
  const results = async (page: Replica, updates: [SeededUser, Uint8Array][]) =>
    (await store(page, updates)).result.map(result => (result.stored ? 'stored' : result.reason))
  const typed = (page: Replica, address: string, text: string) => updateOf(replicaCopy(page), doc => setText(doc, address, text))

  it('only the one that goes past the limit is refused', async () => {
    const page = await pageAt(LIMIT - 2_000)
    expect(await results(page, [
      [sam, typed(page, '18', 'a'.repeat(1_000))],
      [sam, typed(page, '0', 'b'.repeat(1_000))],
      [noor, typed(page, '14.1', 'c'.repeat(500))],
    ])).toEqual(['stored', 'too-large', 'stored'])

    const { answers } = (await storedAssessment(assessmentId)).cachedState
    expect(answers).toMatchObject({ '18': { value: 'a'.repeat(1_000) }, '14.1': { value: 'c'.repeat(500) } })
    expect(answers).not.toHaveProperty('0')
    expect(await sizeOfState()).toBeLessThanOrEqual(LIMIT)
    // Its client id is not bound, as for any other refusal.
    expect(await db.select().from(assessmentDocumentClients)).toHaveLength(2)
  })

  it('one can use the room that an earlier one made', async () => {
    const page = await pageAt(LIMIT)
    const less = updateOf(replicaCopy(page), doc => answerText(doc, '4').delete(0, 2_000))
    const more = typed(page, '18', 'a'.repeat(1_000))
    expect(await results(page, [[sam, more], [noor, less]])).toEqual(['too-large', 'stored'])
    expect(await results(page, [[sam, more], [sam, typed(page, '0', 'b'.repeat(2_000))]])).toEqual(['stored', 'too-large'])
  })
})

/** Another page that has the same, so that a refused update leaves no gap in this one. */
function replicaCopy({ doc, lineage, seq }: Replica): Y.Doc {
  return replicaOf({ lineage, seq, state: base64(Y.encodeStateAsUpdate(doc)) }).doc
}
