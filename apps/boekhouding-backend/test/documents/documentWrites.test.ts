// A browser that writes in the document of an assessment: what is stored of
// it, in whose name, and what it gets back.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { asc, eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import {
  addInstance,
  answerText,
  readAnswer,
  removeInstance,
  setCompleted,
  setText,
  setValue,
  stateFromDoc,
} from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocumentClients, assessmentDocuments, assessmentEdits, assessmentInstances, projectMembers } from '../../src/db/schema.js'
import { inspectUpdate } from '../../src/documents/browserUpdate.js'
import { MAX_NEW_CLIENTS_PER_DAY } from '../../src/documents/documentClients.js'
import { MAX_CLIENT_IDS } from '../../src/documents/documentCodec.js'
import { storeUpdates } from '../../src/documents/documentUpdates.js'
import { WorkingDocument } from '../../src/documents/workingDocument.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { afterPages, base64, bytesOf, call, open, positionOf, replicaOf, updateOf, whileWaiting, type Replica } from '../helpers/documentClient.js'
import { answer, AT, headersFor, put, stateOf, storedAssessment, storedDocument, URN } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

const STATE = stateOf({
  '1.1': answer('Een systeem'),
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 1, '2.1.1': answer('Naam') }],
})

let leads: FastifyInstance
let without: FastifyInstance
let sam: SeededUser
let noor: SeededUser
let projectId: string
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
  noor = await createUser({ displayName: 'Noor' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
  await addMember(projectId, noor.id, 'editor')
  assessmentId = (await createAssessment(projectId, sam.id, { cachedState: STATE })).id
})

afterEach(() => { vi.restoreAllMocks() })

async function tab(user = sam): Promise<Replica> {
  const res = await open(leads, user, assessmentId)
  expect(res.statusCode).toBe(200)
  return replicaOf(res.json())
}

const sendUpdate = (of: Replica, update: Uint8Array, user = sam) =>
  call(leads, user, assessmentId, '_sync', { ...positionOf(of), update: base64(update) })

async function write(of: Replica, change: (doc: Y.Doc) => void, user = sam) {
  const res = await sendUpdate(of, updateOf(of.doc, change), user)
  expect(res.statusCode).toBe(200)
  Y.applyUpdate(of.doc, bytesOf(res.json().update))
  of.seq = res.json().seq
  return res.json()
}

const refusal = (reason: string, status = 409) => ({ status, reason })

async function editsOf(id = assessmentId) {
  return db
    .select({ fieldId: assessmentEdits.fieldId, editType: assessmentEdits.editType, editedBy: assessmentEdits.editedBy, newValue: assessmentEdits.newValue })
    .from(assessmentEdits)
    .where(sql`${assessmentEdits.assessmentVersionId} in (select id from assessment_versions where assessment_instance_id = ${id})`)
    .orderBy(asc(assessmentEdits.editedAt), asc(assessmentEdits.fieldId))
}

const field = (id: string) => expect.stringContaining(`task_id=${id}`)

describe('writing in the document', () => {
  it('stores the document, the state and the history together, in the name of the sender and at the time of the server', async () => {
    const page = await tab(noor)
    const changed = vi.spyOn(leads.live, 'assessmentChanged')
    const before = Date.now()

    const answered = await write(page, doc => answerText(doc, '1.1').insert(3, ' nieuw'), noor)

    expect(answered).toEqual({
      lineage: page.lineage, seq: 1, revision: 2, update: expect.any(String), dropped: [], nextAfterMs: 750,
    })
    const { cachedState, currentVersion } = await storedAssessment(assessmentId)
    expect(currentVersion).toBe(2)
    const stored = cachedState.answers['1.1'] as { value: string; lastEditedAt: string }
    expect(stored.value).toBe('Een nieuw systeem')
    expect(Date.parse(stored.lastEditedAt)).toBeGreaterThanOrEqual(before)
    // What was not touched keeps its time.
    expect(cachedState.answers['2.1']).toEqual(STATE.answers['2.1'])
    expect((await storedDocument(assessmentId))!).toMatchObject({ isUpToDate: true, revision: 2, seq: 1 })
    expect(await editsOf()).toMatchObject([{ fieldId: field('1.1'), editedBy: noor.id }])
    expect(changed.mock.calls).toEqual([[assessmentId, 2, 1]])
  })

  it('gives back what others wrote since', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    await write(b, doc => setValue(doc, '2.1[0]/2.1.2', 'Klanten'), noor)

    await write(a, doc => answerText(doc, '1.1').insert(0, 'Dit is '))

    expect(readAnswer(a.doc, '2.1[0]/2.1.2')).toEqual({ kind: 'value', value: 'Klanten' })
    expect(a.seq).toBe(2)
  })

  it('keeps what two people type in one text at the same time', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    const updates = [
      updateOf(a.doc, doc => answerText(doc, '1.1').insert(3, ' groot')),
      updateOf(b.doc, doc => answerText(doc, '1.1').insert(11, ' voor iedereen')),
    ]

    const answers = await Promise.all([sendUpdate(a, updates[0]), sendUpdate(b, updates[1], noor)])

    expect(answers.map(res => res.statusCode)).toEqual([200, 200])
    expect((await storedAssessment(assessmentId)).cachedState.answers['1.1']).toMatchObject({ value: 'Een groot systeem voor iedereen' })
  })

  it('answers a repeated request, and stores nothing for it', async () => {
    const page = await tab()
    const update = updateOf(page.doc, doc => answerText(doc, '1.1').insert(0, 'A'))
    const first = (await sendUpdate(page, update)).json()
    const changed = vi.spyOn(leads.live, 'assessmentChanged')
    const before = await db.select().from(assessmentInstances)

    const second = await sendUpdate(page, update)

    expect(second.statusCode).toBe(200)
    expect(second.json()).toEqual(first)
    expect(await db.select().from(assessmentInstances)).toEqual(before)
    expect(changed).not.toHaveBeenCalled()
  })

  it('stores an update that changes no content, so that what follows it fits on', async () => {
    const [low, high] = [await tab(), await tab(noor)]
    const loses = updateOf(low.doc, doc => setValue(doc, '2.1[0]/2.1.1', 'Van de een'))
    await write(high, doc => setValue(doc, '2.1[0]/2.1.1', 'Van de ander'), noor)
    const { cachedState } = await storedAssessment(assessmentId)

    const res = await sendUpdate(low, loses)

    // Of two values written at the same time that of the highest client id stays.
    expect(res.json()).toMatchObject({ seq: 2, revision: 2 })
    expect((await storedAssessment(assessmentId)).cachedState).toEqual(cachedState)
    expect(await write(low, doc => setText(doc, '4', 'Daarna'))).toMatchObject({ seq: 3, revision: 3 })
  })

  it('brings along what a server without documents stored in between', async () => {
    const page = await tab()
    const answers = { ...STATE.answers, '4': answer('Van een oudere server') }
    expect((await put(without, noor, assessmentId, { state: stateOf(answers), expectedVersion: 1 })).statusCode).toBe(200)

    await write(page, doc => answerText(doc, '1.1').insert(0, 'A'))

    expect(page.doc.getText('t:4').toString()).toBe('Van een oudere server')
    expect(await storedDocument(assessmentId)).toMatchObject({ isUpToDate: true, revision: 3 })
  })

  it('stores what it brought along also when the update itself is not new', async () => {
    const page = await tab()
    const update = updateOf(page.doc, doc => answerText(doc, '1.1').insert(0, 'A'))
    await sendUpdate(page, update)
    const { cachedState } = await storedAssessment(assessmentId)
    const answers = { ...cachedState.answers, '4': answer('Van een oudere server') }
    expect((await put(without, noor, assessmentId, { state: stateOf(answers), expectedVersion: 2 })).statusCode).toBe(200)

    const res = await sendUpdate(page, update)

    expect(res.json()).toMatchObject({ seq: 2, revision: 3 })
    expect(await storedDocument(assessmentId)).toMatchObject({ isUpToDate: true, revision: 3 })
  })

  it('stores an update with a lot of answers', async () => {
    const rows = (value: string) => Array.from({ length: 4_000 }, (_, _index) =>
      ({ _index, ...Object.fromEntries([1, 2, 3, 4].map(n => [`2.1.${n}`, answer(value)])) }))
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '2.1': rows('eerst') }) })
    const page = await tab()
    await write(page, doc => doc.transact(() => {
      for (let row = 0; row < 4_000; row++) for (let n = 1; n <= 4; n++) setValue(doc, `2.1[${row}]/2.1.${n}`, 'dan')
    }))
    expect(await editsOf()).toHaveLength(16_000)
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

  it('takes completed chapters, and an answer that goes', async () => {
    const page = await tab()
    await write(page, (doc) => { setCompleted(doc, '1', true); setText(doc, '4', 'Weg') })
    expect((await storedAssessment(assessmentId)).cachedState.metadata.completedTasks).toEqual(['1'])

    await write(page, (doc) => { setCompleted(doc, '1', false); setText(doc, '4', '') })

    const { cachedState } = await storedAssessment(assessmentId)
    expect(cachedState.metadata).not.toHaveProperty('completedTasks')
    expect(cachedState.answers['4']).toMatchObject({ value: '' })
  })

  it('stores the state and gives up the document when it gets more open answers than it takes', async () => {
    const rows = Array.from({ length: 1000 }, (_, _index) => ({ _index, '16.1.1': answer('a'), '16.1.2': answer('b') }))
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '16.1': rows }) })
    const page = await tab()

    const answered = await write(page, doc => setText(doc, '4', 'Eentje meer'))

    expect(answered).toMatchObject({ unavailable: true, lineage: page.lineage, seq: 1, revision: 2 })
    expect((await storedAssessment(assessmentId)).cachedState.answers['4']).toMatchObject({ value: 'Eentje meer' })
    expect((await open(leads, sam, assessmentId)).json()).toMatchObject(refusal('document-unavailable'))
    expect(await db.$count(assessmentDocumentClients)).toBe(0)
  })
})

describe('a write is refused', () => {
  const change = (set: Record<string, unknown>) => db.update(assessmentDocuments).set(set)

  it.each<[string, string, () => Promise<unknown>]>([
    ['lineage', 'the document was built anew', () => change({ lineage: sql`gen_random_uuid()` })],
    ['lineage', 'an older server raised only the generation', () => change({ generation: 2 })],
    ['lineage', 'the stored document cannot be read', () => change({ state: Buffer.from([1, 2, 3]) })],
    ['lineage', 'the stored document has another layout', () => change({ layout: 2 })],
    ['lineage', 'the document is gone', () => db.delete(assessmentDocuments)],
    ['document-unavailable', 'no document can hold what is stored', () => db.update(assessmentInstances).set({ cachedState: {} })],
  ])('with "%s" when %s, and nothing is stored', async (reason, _when, happen) => {
    const page = await tab()
    const update = updateOf(page.doc, doc => setText(doc, '4', 'Mijn tekst'))
    await happen()
    const before = [await db.select().from(assessmentInstances), await db.select().from(assessmentDocuments)]

    const res = await sendUpdate(page, update)

    expect(res.statusCode).toBe(409)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toMatchObject(refusal(reason))
    expect([await db.select().from(assessmentInstances), await db.select().from(assessmentDocuments)]).toEqual(before)
    expect(await db.$count(assessmentDocumentClients)).toBe(0)
  })

  it('with "document-unavailable" for a questionnaire this server does not know', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf(STATE.answers, {}, 'urn:nl:aiia:1.0') })
    const page = await tab()
    const res = await sendUpdate(page, updateOf(page.doc, doc => setText(doc, '1.1', 'x')))
    expect(res.json()).toMatchObject(refusal('document-unavailable'))
  })

  it('with "lineage" when more pages wrote in the document than it has room for, and until then it goes on', async () => {
    const page = await tab()
    const { state } = (await storedDocument(assessmentId))!
    await change({ state: afterPages(state, 2 * MAX_CLIENT_IDS - 1) })
    await write(page, doc => setText(doc, '4', 'Past er nog in'))

    // The one of the server, those pages, and this one.
    const res = await sendUpdate(page, updateOf(page.doc, doc => setText(doc, '18', 'x')))

    expect(res.json()).toMatchObject(refusal('lineage'))
    expect((await tab()).doc.store.clients.size).toBe(1)
  })

  it('with a 429 above the limit for writes, which is not that of asking what is new', async () => {
    const page = await tab()
    const position = positionOf(page)
    const nothing = { ...position, lineage: 'x', update: base64(updateOf(page.doc, doc => setText(doc, '4', 'x'))) }
    for (let n = 0; n < 300; n++) expect((await call(leads, sam, assessmentId, '_sync', nothing)).statusCode).toBe(409)

    const res = await call(leads, sam, assessmentId, '_sync', nothing)

    expect(res.statusCode).toBe(429)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    expect(res.json()).toMatchObject({ status: 429, detail: expect.stringContaining('Probeer het later opnieuw') })
    expect((await call(leads, sam, assessmentId, '_sync', position)).statusCode).toBe(204)
    expect((await call(leads, noor, assessmentId, '_sync', nothing)).statusCode).toBe(409)
  })

  it('with "reload" for a browser with another layout', async () => {
    const page = await tab()
    const update = base64(updateOf(page.doc, doc => setText(doc, '4', 'x')))
    const res = await call(leads, sam, assessmentId, '_sync', { ...positionOf(page), update, layout: 2 })
    expect(res.json()).toMatchObject(refusal('reload'))
  })

  it('when it is not base64, or larger than a request may be', async () => {
    const page = await tab()
    const position = positionOf(page)
    expect((await call(leads, sam, assessmentId, '_sync', { ...position, update: '%%' })).statusCode).toBe(400)
    const large = await call(leads, sam, assessmentId, '_sync', { ...position, update: 'A'.repeat(4 * 1024 * 1024) })
    expect(large.statusCode).toBe(413)
    expect(large.json()).toMatchObject({ status: 413 })
  })

  it('and the log says which check, and nothing out of the document', async () => {
    const page = await tab()
    const lines: unknown[] = []
    const log = { ...leads.log, warn: (...line: unknown[]) => { lines.push(line) } } as unknown as FastifyInstance['log']
    const update = inspectUpdate(updateOf(page.doc, doc => setText(doc, '9.9', 'geheim')))

    const { result } = await storeUpdates(assessmentId, page.lineage, [{ userId: sam.id, update }], log)

    expect(result).toEqual([{ stored: false, reason: 'update-refused' }])
    expect(lines).toEqual([[{ assessmentId, reason: 'update-refused', check: 'question' }, 'Document: update refused']])
  })
})

describe('a browser that has more than the server', () => {
  it('waits with "ahead" for what somebody else has not stored yet', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    await write(b, doc => setText(doc, '4', 'Van Noor'), noor)
    // Passed on to the tab of Sam before it was stored.
    const unsent = updateOf(b.doc, doc => answerText(doc, '4').insert(8, ' en meer'))
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
    const mine = updateOf(a.doc, doc => setText(doc, '18', 'Los daarvan'))

    const early = await sendUpdate(a, mine)

    expect(early.statusCode).toBe(409)
    expect(early.json()).toMatchObject(refusal('ahead'))
    await sendUpdate(b, unsent, noor)
    expect((await sendUpdate(a, mine)).statusCode).toBe(200)
  })

  it.each<[string, (doc: Y.Doc) => void]>([
    ['types in it', doc => answerText(doc, '4').insert(3, 'x')],
    ['deletes it', doc => answerText(doc, '4').delete(0, 3)],
  ])('also when it does not say so and %s', async (_what, change) => {
    const [a, b] = [await tab(), await tab(noor)]
    updateOf(b.doc, doc => setText(doc, '4', 'Van Noor'))
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
    const vector = base64(Uint8Array.of(0))
    const update = base64(updateOf(a.doc, change))
    const res = await call(leads, sam, assessmentId, '_sync', { ...positionOf(a), vector, update })
    expect(res.json()).toMatchObject(refusal('ahead'))
  })

  it('waits too when it has something of the server that the server lacks', async () => {
    const page = await tab()
    const [before] = await db.select().from(assessmentDocuments)
    expect((await put(leads, noor, assessmentId, { state: stateOf({ ...STATE.answers, '4': answer('Later') }), expectedVersion: 1 })).statusCode).toBe(200)
    await write(page, doc => setText(doc, '18', 'x'))
    // An older copy of the database.
    await db.update(assessmentDocuments).set({ state: before.state })
    await db.update(assessmentInstances).set({ cachedState: STATE })

    const res = await sendUpdate(page, updateOf(page.doc, doc => setText(doc, '18', 'xy')))
    expect(res.json()).toMatchObject(refusal('ahead'))

    // Also when it does not say what it has.
    page.doc.clientID += 10_000
    const silent = updateOf(page.doc, doc => answerText(doc, '4').insert(2, 'y'))
    const second = await call(leads, sam, assessmentId, '_sync', { ...positionOf(page), vector: base64(Uint8Array.of(0)), update: base64(silent) })
    expect(second.json()).toMatchObject(refusal('ahead'))
  })

  it('waits too when an earlier change of its own did not arrive', async () => {
    const page = await tab()
    const first = updateOf(page.doc, doc => setText(doc, '4', 'Een'))
    const second = updateOf(page.doc, doc => answerText(doc, '4').insert(3, ' en twee'))

    const early = await sendUpdate(page, second)
    expect(early.statusCode).toBe(409)
    expect(early.json()).toMatchObject(refusal('ahead'))

    for (const update of [first, second]) expect((await sendUpdate(page, update)).statusCode).toBe(200)
    expect((await storedAssessment(assessmentId)).cachedState.answers['4']).toMatchObject({ value: 'Een en twee' })
  })

  it('may have more of itself: a page that sends its work in parts, and kept work of an earlier page', async () => {
    const page = await tab()
    const first = updateOf(page.doc, doc => setText(doc, '4', 'Een'))
    // The next page of the same tab, which put the kept work back and typed on.
    page.doc.clientID += 10_000
    const second = updateOf(page.doc, doc => setText(doc, '18', 'Twee'))

    expect((await sendUpdate(page, first)).statusCode).toBe(200)
    expect((await sendUpdate(page, second)).statusCode).toBe(200)
    expect(await db.select({ userId: assessmentDocumentClients.userId }).from(assessmentDocumentClients)).toEqual([{ userId: sam.id }, { userId: sam.id }])
  })
})

describe('rows', () => {
  const answersIn = async () => (await storedAssessment(assessmentId)).cachedState.answers as Record<string, Record<string, unknown>[]>

  it('come from a browser when they are the first ones, or follow a row that is there', async () => {
    const page = await tab()
    const answered = await write(page, (doc) => {
      setValue(doc, '3.1[0]/3.1.1', 'Werving')
      setValue(doc, '6.1.1[0]/6.1.1.1', 'De afdeling')
      addInstance(doc, '6.1', 0)
      setText(doc, '5.1[0]/5.1.1', 'Werven')
      setText(doc, '16.1[0]/16.1.1', 'Een risico')
    })
    expect(answered.dropped).toEqual([])
    const answers = await answersIn()
    expect(Object.keys(answers).sort()).toEqual(['1.1', '16.1', '2.1', '3.1', '5.1', '6.1', '6.1.1'])
  })

  it('that a page may not add go again, with what stands in them', async () => {
    const page = await tab()
    // 2.1 has a row 1, so the number is one that this document knows.
    const answered = await write(page, (doc) => {
      setValue(doc, '16.1[1]/16.1.3', 'Hoog')
      // Follows a row that goes with it.
      addInstance(doc, '3.1', 1)
      setText(doc, '5.1[1]/5.1.1', 'Hoort erbij')
      setText(doc, '4', 'Blijft')
    })

    expect(answered.dropped).toEqual(['16.1[1]/16.1.3', '5.1[1]/5.1.1'])
    // The tab hears of it in the same answer.
    expect(stateFromDoc(page.doc).answers).toEqual(stateFromDoc((await storedDocument(assessmentId))!.doc).answers)
    const answers = await answersIn()
    expect(Object.keys(answers).sort()).toEqual(['1.1', '2.1', '4'])
    expect(answers['2.1'].map(row => row._index)).toEqual([0, 1])
  })

  it('that a colleague removed do not come back with what is typed in them', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '16.1': [{ _index: 0 }, { _index: 3 }] }) })
    const [a, b] = [await tab(), await tab(noor)]
    await write(b, doc => setValue(doc, '16.1[0]/16.1.3', 'Hoog'), noor)
    await write(a, doc => setText(doc, '16.1[0]/16.1.1', 'Een risico'))
    await write(b, doc => removeInstance(doc, '16.1', 0), noor)

    const answered = await write(a, doc => answerText(doc, '16.1[0]/16.1.1').insert(0, 'Nog '))

    expect(answered.dropped).toEqual(['16.1[0]/16.1.1'])
    expect(await answersIn()).toEqual({ '16.1': [{ _index: 3 }] })
  })

  it('stay when one update removes them and puts them back, and not when their removal was stored', async () => {
    const page = await tab()
    const putBack = (doc: Y.Doc) => {
      addInstance(doc, '2.1', 1)
      setValue(doc, '2.1[1]/2.1.1', 'Naam')
    }
    const undone = await write(page, (doc) => {
      removeInstance(doc, '2.1', 1)
      putBack(doc)
    })
    expect(undone.dropped).toEqual([])
    expect((await answersIn())['2.1']).toMatchObject([{ _index: 0 }, { _index: 1, '2.1.1': { value: 'Naam' } }])

    await write(page, doc => removeInstance(doc, '2.1', 1))
    const late = await write(page, putBack)
    expect(late.dropped).toEqual(['2.1[1]/2.1.1'])
    expect((await answersIn())['2.1'].map(row => row._index)).toEqual([0])
  })

  it('take what is typed in a row inside them along when a colleague removes them', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '3.1': [{ _index: 0 }, { _index: 4, '3.1.1': answer('Selectie') }] }) })
    const [a, b] = [await tab(), await tab(noor)]
    await write(b, doc => removeInstance(doc, '3.1', 4), noor)

    // The first thing in that row, which nobody has heard of yet.
    const answered = await write(a, doc => setValue(doc, '6.1.1[4]/6.1.1.1', 'De afdeling'))

    expect(answered.dropped).toEqual(['6.1.1[4]/6.1.1.1'])
    expect(Object.keys(await answersIn())).toEqual(['3.1'])
  })

  it('get their marker from the server when an answer in a first row came without', async () => {
    const page = await tab()
    const answered = await write(page, doc => doc.getMap('answers').set('16.1[0]/16.1.3', { v: 'Hoog' }))
    expect(answered.dropped).toEqual([])
    expect((await answersIn())['16.1']).toMatchObject([{ _index: 0, '16.1.3': { value: 'Hoog' } }])
  })

  it.each([
    ['2.1[0]/2.1.1', { '2.1': [{ _index: 0, '2.1.1': answer('Naam') }] }, setValue],
    ['5.1[0]/5.1.1', { '5.1': [{ _index: 0, '5.1.1': answer('Een doel') }] }, setText],
    ['6.1.1[0]/6.1.1.1', { '6.1.1': [{ _index: 0, '6.1.1.1': answer('De afdeling') }] }, setValue],
  ])('keep what is typed in the first one of a group that a restore left without rows: %s', async (address, answers, set) => {
    await db.update(assessmentInstances).set({ cachedState: stateOf(answers) })
    const page = await tab()
    const { currentVersion } = await storedAssessment(assessmentId)
    expect((await put(leads, sam, assessmentId, { state: stateOf({}), expectedVersion: currentVersion, newVersion: true })).statusCode).toBe(200)

    // The page has not heard of the restore, and the form shows that row after it too.
    const answered = await write(page, doc => set(doc, address, 'Getypt'))

    expect(answered.dropped).toEqual([])
    expect(readAnswer(page.doc, address)).toMatchObject({ value: 'Getypt' })
    const [group, field] = address.split('[0]/')
    expect(await answersIn()).toMatchObject({ [group]: [{ _index: 0, [field]: { value: 'Getypt' } }] })
  })

  it('of a stored state that has answers outside a row stay as they are', async () => {
    const loose = { '1.actiepunten.tekst[2]': answer('Zonder rij') }
    await db.update(assessmentInstances).set({ cachedState: stateOf(loose, {}, 'urn:nl:iama:2.0') })
    const page = await tab()
    const answered = await write(page, (doc) => {
      setText(doc, '1.1.1', 'Een aanleiding')
      setText(doc, '2.actiepunten.tekst[2]', 'Een nieuwe zonder rij')
    })
    expect(answered.dropped).toEqual(['2.actiepunten.tekst[2]'])
    const answers = await answersIn()
    expect(answers).toMatchObject(loose)
    expect(answers).not.toHaveProperty(['2.actiepunten.tekst[2]'])
  })

  it('lose the link to the row around them when they go, without a word about it', async () => {
    const page = await tab()
    const answered = await write(page, (doc) => {
      addInstance(doc, '6.1.1', 1)
      doc.getMap('answers').set('6.1.1[1]/6.1', { r: 0 })
    })
    expect(answered.dropped).toEqual([])
    expect(Object.keys(await answersIn()).sort()).toEqual(['1.1', '2.1'])
  })
})

describe('a row that goes', () => {
  const link = (index: number, around: number, answers = {}) => ({ _index: index, '6.1': around, ...answers })
  const nested = stateOf({
    '3.1': [{ _index: 1, '3.1.1': answer('Werving') }, { _index: 4, '3.1.1': answer('Selectie') }],
    '6.1.1': [link(8, 1, { '6.1.1.1': answer('Een') }), link(9, 4, { '6.1.1.1': answer('Twee') }), link(10, 99, { '6.1.1.1': answer('Los') })],
    '7.1': [{ _index: 9, '7.1.2': answer('Hoort bij de tweede') }],
  })
  const answersIn = async () => (await storedAssessment(assessmentId)).cachedState.answers as Record<string, Record<string, unknown>[]>
  const rowsIn = async () => Object.fromEntries(Object.entries(await answersIn())
    .flatMap(([group, rows]) => (Array.isArray(rows) ? [[group, rows.map(row => row._index)]] : [])))

  beforeEach(async () => {
    await db.update(assessmentInstances).set({ cachedState: nested })
  })

  it('takes the rows in it along, and the ones that follow those, and names what stood in them', async () => {
    const page = await tab()
    // As a page does that does not know of the rows inside it.
    const answered = await write(page, doc => removeInstance(doc, '3.1', 4))

    expect(answered.dropped).toEqual(['6.1.1[9]/6.1.1.1', '7.1[9]/7.1.2'])
    expect(await rowsIn()).toEqual({ '3.1': [1], '6.1.1': [8, 10] })
    expect(stateFromDoc(page.doc).answers).toEqual(stateFromDoc((await storedDocument(assessmentId))!.doc).answers)
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

  it('leaves a row alone that was in none already', async () => {
    const page = await tab()
    expect((await write(page, doc => setText(doc, '4', 'Iets anders'))).dropped).toEqual([])
    expect((await rowsIn())['6.1.1']).toEqual([8, 9, 10])
  })

  // Row 1 is in the first processing here, and the second has none. So a form
  // shows a first one under the same number there, once row 1 is gone.
  const elsewhere = {
    'a group': ['6.1.1[1]/6.1.1.2', {
      '3.1': [{ _index: 0 }, { _index: 1 }],
      '6.1.1': [{ _index: 0 }, link(1, 0, { '6.1.1.1': answer('Een') })],
    }],
    'a row that follows one': ['7.1[1]/7.1.1', {
      '3.1': [{ _index: 0 }, { _index: 1 }],
      '6.1.1': [{ _index: 0 }, link(1, 0)],
      '7.1': [{ _index: 1 }],
    }],
    'a question with more than one answer': ['5.1[1]/5.1.1', {
      '3.1': [{ _index: 0 }, { _index: 1 }],
      '5.1': [{ _index: 0 }, { _index: 1, '5.1.1': answer('Een') }],
      '5.1.1': [{ _index: 0 }, { _index: 1, '5.1': 0 }],
    }],
  } as const
  const inEitherOrder = Object.entries(elsewhere).flatMap(([what, [address, answers]]) => [
    [what, 'after', address, answers] as const,
    [what, 'before', address, answers] as const,
  ])

  it.each(inEitherOrder)('keeps what a colleague typed in %s %s that out of the processing with its number', async (_what, order, address, answers) => {
    await db.update(assessmentInstances).set({ cachedState: stateOf(answers) })
    const [a, b] = [await tab(), await tab(noor)]
    const type = () => write(b, doc => (address.startsWith('6') ? setValue : setText)(doc, address, 'Van Noor'), noor)
    const nested = address.startsWith('5') ? '5.1.1' : '6.1.1'
    const remove = () => write(a, doc => removeInstance(doc, nested, 1))

    const answered = order === 'after' ? (await remove(), await type()) : (await type(), await remove())

    expect(answered.dropped).toEqual([address])
    expect(JSON.stringify(await answersIn())).not.toContain('Van Noor')
    // What was stored stays in the history.
    if (order === 'before') expect(JSON.stringify(await db.select().from(assessmentEdits))).toContain('Van Noor')
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

  it('makes room for the first one of the processing with its number, once a page brings that', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf(elsewhere['a row that follows one'][1]) })
    const page = await tab()
    await write(page, doc => removeInstance(doc, '6.1.1', 1))
    const answered = await write(page, (doc) => {
      setValue(doc, '6.1.1[1]/6.1.1.1', 'Een andere')
      setText(doc, '7.1[1]/7.1.1', 'Hoort daarbij')
    })
    expect(answered.dropped).toEqual([])
    expect(await answersIn()).toMatchObject({ '6.1.1': [{ _index: 0 }, { _index: 1, '6.1.1.1': { value: 'Een andere' } }], '7.1': [{ _index: 1, '7.1.1': { value: 'Hoort daarbij' } }] })
    expect((await answersIn())['6.1.1'][1]).not.toHaveProperty(['6.1'])
  })

  it('takes the answers of a question along that has more than one in it', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf({
      '3.1': [{ _index: 1 }, { _index: 4 }],
      '5.1': [{ _index: 7, '5.1.1': answer('Een doel') }],
      '5.1.1': [{ _index: 7, '5.1': 4 }],
    }) })
    const answered = await write(await tab(), doc => removeInstance(doc, '3.1', 4))
    expect(answered.dropped).toEqual(['5.1[7]/5.1.1'])
    expect(await rowsIn()).toEqual({ '3.1': [1] })
  })

  it('makes room for a first one, in which the page goes on', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '3.1': [{ _index: 0 }] }) })
    const page = await tab()
    await write(page, doc => removeInstance(doc, '3.1', 0))
    const answered = await write(page, doc => setValue(doc, '6.1.1[0]/6.1.1.1', 'De afdeling'))
    expect(answered.dropped).toEqual([])
    expect((await answersIn())['6.1.1']).toMatchObject([{ _index: 0, '6.1.1.1': { value: 'De afdeling' } }])
  })
})

// In a version that is rebuilt, `5.1.1[0]` can be the answer and the only sign
// of its row.
describe('an answer that is a first row itself', () => {
  const ALONE = '5.1.1[0]'
  const one = stateOf({ '3.1': [{ _index: 0 }], [ALONE]: answer('Het doel') })
  const answersIn = async () => (await storedAssessment(assessmentId)).cachedState.answers

  it.each([
    ['', one],
    [', also when it had a marker before', stateOf({ ...one.answers, '5.1.1': [{ _index: 0 }] })],
  ])('stays when a page adds the first row in another processing%s', async (_what, before) => {
    await db.update(assessmentInstances).set({ cachedState: before })
    await tab()
    await db.update(assessmentInstances).set({ cachedState: stateOf({ ...one.answers, '3.1': [{ _index: 0 }, { _index: 4 }] }) })
    const page = await tab()

    // As the form does for a processing that is new to it.
    const answered = await write(page, (doc) => {
      addInstance(doc, '5.1', 4)
      addInstance(doc, '5.1.1', 4)
    })

    expect(answered.dropped).toEqual([])
    expect(await answersIn()).toMatchObject({ '5.1': [{ _index: 0, '5.1.1': answer('Het doel') }, { _index: 4 }], '5.1.1': [{ _index: 0 }, { _index: 4 }] })
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

})

describe('an answer that stands in more places', () => {
  const copies = stateOf({
    '2.1': [{ _index: 0, '2.1.1': answer('In de rij'), '2.1.2': answer('Klanten') }],
    '2.1.1': [{ _index: 0, '2.1.1': answer('In een andere groep') }],
    '2.1.1[0]': answer('Los'),
  })
  const answersIn = async () => (await storedAssessment(assessmentId)).cachedState.answers

  beforeEach(async () => {
    await db.update(assessmentInstances).set({ cachedState: copies })
  })

  it.each([
    ['writes it', (doc: Y.Doc) => { setValue(doc, '2.1[0]/2.1.1', 'Nieuw') }, 'Nieuw'],
    ['removes its row', (doc: Y.Doc) => { removeInstance(doc, '2.1', 0) }, null],
  ])('has one place after a page %s, and the history tells that', async (_how, change, value) => {
    const page = await tab()
    const answered = await write(page, change)

    expect(answered.dropped).toEqual([])
    const answers = await answersIn()
    expect(answers).not.toHaveProperty(['2.1.1[0]'])
    expect(answers['2.1.1']).toEqual([{ _index: 0 }])
    if (value !== null) expect(answers['2.1']).toMatchObject([{ '2.1.1': { value }, '2.1.2': { value: 'Klanten' } }])
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
    const edits = (await editsOf()).filter(({ fieldId }) => fieldId.endsWith('=2.1.1&task_index=0'))
    expect(edits).toMatchObject([{ newValue: value === null ? null : { value } }])
  })

  it('has only the place in its row after a page writes something else, which the history does not name', async () => {
    const page = await tab()
    await write(page, doc => setValue(doc, '2.1[0]/2.1.2', 'Medewerkers'))
    const answers = await answersIn()
    expect(answers).toMatchObject({ '2.1': [{ '2.1.1': { value: 'In een andere groep' }, '2.1.2': { value: 'Medewerkers' } }], '2.1.1': [{ _index: 0 }] })
    expect(answers).not.toHaveProperty(['2.1.1[0]'])
    expect((await editsOf()).map(({ fieldId }) => fieldId)).toEqual([field('2.1.2&task_index=0')])
  })

  it('keeps them all in a later row when a page writes something else, and the place in its row when a page clears up the others', async () => {
    const later = {
      '2.1': [{ _index: 3, '2.1.1': answer('In de rij'), '2.1.2': answer('Klanten') }],
      '2.1.1': [{ _index: 3, '2.1.1': answer('In een andere groep') }],
      '2.1.1[3]': answer('Los'),
    }
    await db.update(assessmentInstances).set({ cachedState: stateOf(later) })
    const page = await tab()
    await write(page, doc => setValue(doc, '2.1[3]/2.1.2', 'Medewerkers'))
    expect(await answersIn()).toMatchObject({ ...later, '2.1': [{ '2.1.1': { value: 'In de rij' }, '2.1.2': { value: 'Medewerkers' } }] })

    await write(page, doc => doc.transact(() => { removeInstance(doc, '2.1.1', 3); doc.getMap('answers').delete('2.1.1[3]') }))
    expect(await answersIn()).toMatchObject({ '2.1': [{ '2.1.1': { value: 'In de rij' } }] })
    expect(Object.keys(await answersIn())).toEqual(['2.1'])
  })
})

describe('an answer under the name of a group', () => {
  const odd = stateOf({ '3.1': answer('Van voor de groep'), '4': answer('Tekst') })
  const answersIn = async () => (await storedAssessment(assessmentId)).cachedState.answers

  beforeEach(async () => {
    await db.update(assessmentInstances).set({ cachedState: odd })
  })

  it('stays while nobody writes in that group, and makes room for a row in it', async () => {
    const page = await tab()
    expect((await write(page, doc => setText(doc, '18', 'Elders'))).dropped).toEqual([])
    expect(await answersIn()).toMatchObject({ '3.1': { value: 'Van voor de groep' } })

    const answered = await write(page, doc => setValue(doc, '3.1[0]/3.1.1', 'Werving'))

    expect(answered.dropped).toEqual(['3.1'])
    expect((await answersIn())['3.1']).toMatchObject([{ _index: 0, '3.1.1': { value: 'Werving' } }])
    expect(await editsOf()).toEqual(expect.arrayContaining([expect.objectContaining({ fieldId: expect.stringMatching(/task_id=3\.1$/), newValue: null })]))
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

  it('stays when the row may not be there', async () => {
    const page = await tab()
    // The number is one that this document knows.
    await write(page, doc => setValue(doc, '16.1[0]/16.1.3', 'Hoog'))
    await db.update(assessmentInstances).set({ cachedState: stateOf({ ...odd.answers, '16.1': [{ _index: 0 }, { _index: 5 }] }) })
    const answered = await write(page, doc => setValue(doc, '3.1[5]/3.1.1', 'Werving'))
    expect(answered.dropped).toEqual(['3.1[5]/3.1.1'])
    expect(await answersIn()).toMatchObject({ '3.1': { value: 'Van voor de groep' } })
  })

  it('is not one that a browser writes there next to a row', async () => {
    const page = await tab()
    const res = await sendUpdate(page, updateOf(page.doc, doc => doc.transact(() => {
      doc.getMap('answers').set('3.1', { v: 'Anders' })
      setValue(doc, '3.1[0]/3.1.1', 'Werving')
    })))
    expect(res.json()).toMatchObject(refusal('update-refused', 422))
  })
})

describe('what a question no longer asks', () => {
  it('can go, and not change', async () => {
    const answers = { '1.1': answer('x'), '98': answer('Vervallen'), '99': [{ _index: 0, '99.1': answer('Vervallen') }] }
    await db.update(assessmentInstances).set({ cachedState: { ...stateOf(answers), metadata: { urn: URN, createdAt: AT, completedTasks: ['98'] } } })
    const page = await tab()
    const refused = await sendUpdate(page, updateOf(page.doc, doc => setValue(doc, '98', 'Anders')))
    expect(refused.json()).toMatchObject(refusal('update-refused', 422))

    const next = await tab()
    await write(next, (doc) => {
      doc.getMap('answers').delete('98')
      removeInstance(doc, '99', 0)
      setCompleted(doc, '98', false)
    })
    const { cachedState } = await storedAssessment(assessmentId)
    expect(Object.keys(cachedState.answers)).toEqual(['1.1'])
    expect(cachedState.metadata).not.toHaveProperty('completedTasks')
  })

  it('keeps an answer in the kind it has', async () => {
    const page = await tab()
    // As when 1.1 was a short field in the version this document comes from, and 2.1.1 an open text.
    const held = (await storedDocument(assessmentId))!.doc
    held.clientID = 1
    held.getMap('answers').set('1.1', { v: 'Een systeem' })
    held.getText('t:1.1').delete(0, 11)
    held.getMap('answers').set('2.1[0]/2.1.1', { t: 1 })
    held.getText('t:2.1[0]/2.1.1').insert(0, 'E-mailadres')
    await db.update(assessmentDocuments).set({ state: Y.encodeStateAsUpdate(held) })
    Y.applyUpdate(page.doc, Y.encodeStateAsUpdate(held))

    await write(page, (doc) => {
      setText(doc, '1.1', 'Een ander systeem')
      setText(doc, '2.1[0]/2.1.1', 'Een e-mailadres')
    })

    expect(readAnswer(page.doc, '1.1')).toEqual({ kind: 'value', value: 'Een ander systeem' })
    expect(readAnswer(page.doc, '2.1[0]/2.1.1')).toEqual({ kind: 'text', value: 'Een e-mailadres' })
  })
})

describe('a text and a value in one place', () => {
  // In the version this document comes from 4 was a short field.
  async function shortFieldNow(entry: object) {
    const { doc } = (await storedDocument(assessmentId))!
    doc.clientID = 1
    doc.getMap('answers').set('4', entry)
    await db.update(assessmentDocuments).set({ state: Y.encodeStateAsUpdate(doc) })
    await db.update(assessmentInstances).set({ cachedState: stateFromDoc(doc, { previous: STATE, stamp: () => ({ lastEditedAt: AT }) }) })
  }
  const entry = async () => (await storedDocument(assessmentId))!.doc.getMap('answers').get('4')

  it('leave only the text, so that it does not come back in the name of whoever empties that', async () => {
    await open(leads, sam, assessmentId)
    await shortFieldNow({ v: 'Van Sam' })
    const page = await tab(noor)

    await write(page, (doc) => { answerText(doc, '4').insert(0, 'Van Noor') }, noor)
    expect(await entry()).toEqual({ t: 1 })
    expect((await storedAssessment(assessmentId)).cachedState.answers['4']).toMatchObject({ value: 'Van Noor' })

    await write(page, (doc) => { answerText(doc, '4').delete(0, 8) }, noor)
    expect((await storedAssessment(assessmentId)).cachedState.answers['4']).toMatchObject({ value: '' })
  })

  it('may be there when the value is empty: somebody cleared what a colleague was typing in', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    const typed = updateOf(b.doc, doc => setText(doc, '4', 'Van Noor'))
    a.doc.clientID = b.doc.clientID + 10_000
    await write(a, doc => setValue(doc, '4', null))
    expect((await sendUpdate(b, typed, noor)).statusCode).toBe(200)
    expect((await storedAssessment(assessmentId)).cachedState.answers['4']).toMatchObject({ value: 'Van Noor' })
    expect((await sendUpdate(a, updateOf(a.doc, doc => doc.getMap('answers').set('4', { v: '' })))).statusCode).toBe(200)
  })

  it('do not turn an open text into something else by way of an empty value', async () => {
    const page = await tab()
    await write(page, doc => setValue(doc, '4', null))
    const res = await sendUpdate(page, updateOf(page.doc, doc => setValue(doc, '4', ['een', 'lijst'])))
    expect(res.json()).toMatchObject(refusal('update-refused', 422))
  })
})

describe('several updates at once', () => {
  const part = (of: Replica, user: SeededUser, change: (doc: Y.Doc) => void) => ({
    userId: user.id, update: inspectUpdate(updateOf(of.doc, change)), vector: Y.encodeStateVector(of.doc),
  })
  const store = (lineage: string, updates: Parameters<typeof storeUpdates>[2]) => storeUpdates(assessmentId, lineage, updates, leads.log)

  it('go in in their order, each in the name of its author', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    const written = await store(a.lineage, [
      part(a, sam, doc => setText(doc, '4', 'Een')),
      part(a, sam, doc => answerText(doc, '4').insert(3, ' twee')),
      part(b, noor, doc => setText(doc, '18', 'Van Noor')),
      part(a, sam, doc => setCompleted(doc, '4', true)),
    ])

    expect(written).toMatchObject({ lineage: a.lineage, seq: 1, revision: 4, hasMoved: true, isUnavailable: false })
    expect(written.result).toEqual(Array(4).fill({ stored: true, dropped: [] }))
    expect(stateFromDoc(written.doc)).toEqual((await storedDocument(assessmentId))!.held)
    const edits = await editsOf()
    expect(edits.filter(({ fieldId }) => fieldId.endsWith('=4'))).toMatchObject([{ editedBy: sam.id, newValue: { value: 'Een twee' } }])
    expect(edits.filter(({ fieldId }) => fieldId.endsWith('=18'))).toMatchObject([{ editedBy: noor.id }])
    expect(edits).toHaveLength(3)
  })

  it('leave a version that rebuilds to the last of them, when people change one answer in turn', async () => {
    const res = await leads.inject({
      method: 'POST', url: `/api/v1/projects/${projectId}/assessments`, headers: await headersFor(sam),
      payload: { assessmentType: 'dpia', state: STATE },
    })
    assessmentId = res.json().id
    const [a, b] = [await tab(), await tab(noor)]
    const updates = Array.from({ length: 12 }, (_, n) => {
      const [page, other, user] = n % 2 ? [b, a, noor] : [a, b, sam]
      const update = part(page, user, doc => setValue(doc, '2.1[0]/2.1.1', `keer ${n}`))
      Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(page.doc))
      return update
    })
    const { result } = await store(a.lineage, updates)
    expect(result.every(({ stored }) => stored)).toBe(true)

    const { cachedState } = await storedAssessment(assessmentId)
    expect(cachedState.answers['2.1']).toMatchObject([{ '2.1.1': { value: 'keer 11' } }, {}])
    expect((await editsOf()).slice(1).map(({ newValue }) => (newValue as { value: string }).value)).toEqual(updates.map((_, n) => `keer ${n}`))
    expect(versionHash(await rebuildState(assessmentId, 2))).toBe(versionHash(cachedState))
  })

  it('are one edit that names both, when two people type in one text', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    const updates = ['Wij', ' leggen', ' vast', ' wie', ' er belt'].map((typed, n) => {
      const [page, other, user] = n % 2 ? [b, a, noor] : [a, b, sam]
      const update = part(page, user, (doc) => {
        if (n === 0) setText(doc, '4', typed)
        else answerText(doc, '4').insert(answerText(doc, '4').length, typed)
      })
      Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(page.doc))
      return update
    })
    const { result } = await store(a.lineage, updates)
    expect(result).toEqual(Array(5).fill({ stored: true, dropped: [] }))

    const get = async (path: string) => (await leads.inject({
      method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions${path}`, headers: await headersFor(sam),
    })).json()
    const [version] = await get('')
    expect(version).toMatchObject({ authorNames: ['Sam', 'Noor'] })
    expect(await get(`/${version.version}/edits`)).toMatchObject([{
      editedBy: sam.id,
      newValue: { value: 'Wij leggen vast wie er belt' },
      authors: [{ userId: sam.id, displayName: 'Sam' }, { userId: noor.id, displayName: 'Noor' }],
    }])
  })

  it('are stored around one that is refused, but for those that build on it', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    const before = part(b, noor, doc => setText(doc, '18', 'Ervoor'))
    const wrong = part(a, sam, (doc) => { setText(doc, '4', 'Weg'); setText(doc, '9.9', 'x') })
    const onIt = part(a, sam, doc => answerText(doc, '4').insert(3, ' ermee'))
    // Noor saw the text of Sam pass by, and typed in it.
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc))
    const inIt = part(b, noor, doc => answerText(doc, '4').insert(1, 'z'))
    const after = part(await tab(noor), noor, doc => setText(doc, '1.1', 'Erna'))

    const { result } = await store(a.lineage, [before, wrong, onIt, inIt, after])

    expect(result).toEqual([
      { stored: true, dropped: [] },
      { stored: false, reason: 'update-refused' },
      { stored: false, reason: 'ahead' },
      { stored: false, reason: 'ahead' },
      { stored: true, dropped: [] },
    ])
    const { answers } = (await storedAssessment(assessmentId)).cachedState
    expect(answers).toMatchObject({ '1.1': { value: 'Erna' }, '18': { value: 'Ervoor' } })
    expect(answers).not.toHaveProperty('4')
    expect(await storedDocument(assessmentId)).toMatchObject({ isUpToDate: true, seq: 1 })
  })

  it('are refused one by one for an author who may not write', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    await db.update(projectMembers).set({ role: 'commenter' }).where(eq(projectMembers.userId, noor.id))
    const { result } = await store(a.lineage, [
      part(b, noor, doc => setText(doc, '18', 'Van Noor')),
      part(a, sam, doc => setText(doc, '4', 'Van Sam')),
    ])
    expect(result).toEqual([{ stored: false, reason: 'forbidden' }, { stored: true, dropped: [] }])
    expect((await storedAssessment(assessmentId)).cachedState.answers).not.toHaveProperty('18')
  })

  it('build the document again once per author at most, and leave the rest of that author for later', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    const good = part(a, sam, doc => setText(doc, '4', 'Van Sam'))
    const wrong = await Promise.all(Array.from({ length: 5 }, async () => part(await tab(), sam, doc => setText(doc, '9.9', 'x'))))
    const later = part(await tab(), sam, doc => setText(doc, '1.1', 'Later'))
    const [one, two] = ['18', '1.1'].map(key => part(b, noor, doc => setText(doc, key, 'Van Noor')))
    const restore = vi.spyOn(WorkingDocument.prototype, 'restore')

    const { result } = await store(a.lineage, [good, ...wrong, later, one, wrong[0], two])

    const ahead = { stored: false, reason: 'ahead' }
    const stored = { stored: true, dropped: [] }
    expect(result).toEqual([stored, { stored: false, reason: 'update-refused' }, ...Array(5).fill(ahead), stored, ahead, stored])
    expect(restore.mock.results.filter(({ value }) => value === true)).toHaveLength(1)
    const edits = await editsOf()
    expect(edits).toHaveLength(3)
    expect(edits.find(({ fieldId }) => fieldId.endsWith('=4'))).toMatchObject({ editedBy: sam.id })
    expect(edits.filter(({ editedBy }) => editedBy === noor.id)).toHaveLength(2)
  })

  it('are refused without building the document again when they never got into it', async () => {
    const [a, b] = [await tab(), await tab(noor)]
    await write(b, doc => setText(doc, '18', 'Van Noor'), noor)
    updateOf(a.doc, doc => setText(doc, '4', 'Niet verstuurd'))
    const early = Array.from({ length: 5 }, () => part(a, sam, doc => answerText(doc, '4').insert(0, 'x')))
    const ofNoor = part(b, sam, doc => setText(doc, '4', 'x'))
    const good = part(await tab(), sam, doc => setText(doc, '1.1', 'Erna'))
    const restore = vi.spyOn(WorkingDocument.prototype, 'restore')

    const { result } = await store(a.lineage, [...early, ofNoor, good])

    expect(result.map(taken => (taken.stored ? 'stored' : taken.reason))).toEqual([...Array(5).fill('ahead'), 'client-id', 'stored'])
    expect(restore.mock.results.map(({ value }) => value)).toEqual(Array(6).fill(false))
  })

  it('that are all refused leave everything as it is', async () => {
    const page = await tab()
    const before = [await db.select().from(assessmentInstances), await db.select().from(assessmentDocuments)]
    const written = await store(page.lineage, [part(page, sam, doc => setText(doc, '9.9', 'x'))])
    expect(written).toMatchObject({ seq: 0, revision: 1, hasMoved: false })
    expect([await db.select().from(assessmentInstances), await db.select().from(assessmentDocuments)]).toEqual(before)
    expect(await db.$count(assessmentDocumentClients)).toBe(0)
  })

  it('are stored before a given moment or not at all, also when someone else holds the assessment', async () => {
    const page = await tab()
    const updates = [part(page, sam, doc => setText(doc, '4', 'Op tijd'))]
    let release = () => {}
    const released = new Promise<void>((resolve) => { release = resolve })
    let holder!: Promise<void>
    await new Promise<void>((locked) => {
      holder = db.transaction(async (tx) => {
        await tx.select().from(assessmentInstances).for('update')
        locked()
        await released
      })
    })
    await expect(storeUpdates(assessmentId, page.lineage, updates, leads.log, performance.now() + 200)).rejects.toThrow()
    release()
    await holder
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)

    const { result } = await storeUpdates(assessmentId, page.lineage, updates, leads.log, performance.now() + 5000)
    expect(result).toEqual([{ stored: true, dropped: [] }])
    expect((await storedAssessment(assessmentId)).cachedState.answers['4']).toMatchObject({ value: 'Op tijd' })
  })

  it('do not hide an error that is no refusal', async () => {
    const page = await tab()
    const { update, ...sent } = part(page, sam, doc => setText(doc, '4', 'x'))
    await expect(store(page.lineage, [{ ...sent, update: { ...update, needs: undefined! } }])).rejects.toThrow(TypeError)
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)
  })
})

describe('a client id', () => {
  it('belongs to whoever uses it first, from its first write on', async () => {
    const page = await tab()
    await write(page, doc => setText(doc, '4', 'Van Sam'))
    expect(await db.select().from(assessmentDocumentClients)).toMatchObject([{ clientId: page.doc.clientID, userId: sam.id }])

    const res = await sendUpdate(page, updateOf(page.doc, doc => setText(doc, '4', 'Van Noor')), noor)

    expect(res.statusCode).toBe(409)
    expect(res.json()).toMatchObject(refusal('client-id'))
    expect((await storedAssessment(assessmentId)).cachedState.answers['4']).toMatchObject({ value: 'Van Sam' })
  })

  it('that is in the document and belongs to nobody any more is for nobody', async () => {
    const page = await tab()
    await write(page, doc => setText(doc, '4', 'Van iemand die weg is'))
    await db.delete(assessmentDocumentClients)

    for (const [user, text] of [[noor, 'Van Noor'], [sam, 'Van Sam']] as const) {
      const other = await tab(user)
      other.doc.clientID = page.doc.clientID
      const res = await sendUpdate(other, updateOf(other.doc, doc => setText(doc, '18', text)), user)
      expect(res.statusCode).toBe(409)
      expect(res.json()).toMatchObject(refusal('client-id'))
    }
    expect((await write(await tab(noor), doc => setText(doc, '18', 'Onder een nieuw nummer'), noor)).dropped).toEqual([])
    expect(await db.$count(assessmentDocumentClients)).toBe(1)
  })

  it('that is one too many leaves nothing behind', async () => {
    await db.insert(assessmentDocumentClients).values(
      Array.from({ length: MAX_NEW_CLIENTS_PER_DAY }, (_, n) => ({ assessmentInstanceId: assessmentId, clientId: 1_000_000 + n, userId: sam.id })),
    )
    const page = await tab()
    const res = await sendUpdate(page, updateOf(page.doc, doc => setText(doc, '4', 'x')))
    expect(res.json()).toMatchObject(refusal('update-refused', 422))
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)
    expect((await storedDocument(assessmentId))!).toMatchObject({ isUpToDate: true, seq: 0 })
  })
})

describe('who may write', () => {
  it.each([['owner', 200], ['editor', 200], ['commenter', 403], ['viewer', 403]] as const)('a member who is %s gets a %i', async (role, status) => {
    const member = await createUser()
    await addMember(projectId, member.id, role)
    const page = await tab(member)
    const res = await sendUpdate(page, updateOf(page.doc, doc => setText(doc, '4', 'x')), member)
    expect(res.statusCode).toBe(status)
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(status === 200 ? 2 : 1)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['is no member any more', () => db.delete(projectMembers).where(eq(projectMembers.userId, noor.id))],
    ['may only read now', () => db.update(projectMembers).set({ role: 'viewer' }).where(eq(projectMembers.userId, noor.id))],
  ])('not somebody who %s when it is their turn', async (_how, happen) => {
    const page = await tab(noor)
    const update = updateOf(page.doc, doc => setText(doc, '4', 'x'))
    const res = await whileWaiting(assessmentId, () => sendUpdate(page, update, noor), happen)
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ status: 403, title: 'Geen toegang', reason: 'forbidden' })
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)
  })

  it('not a member of another project, a stranger, or anyone where the document does not lead', async () => {
    const page = await tab()
    const update = base64(updateOf(page.doc, doc => setText(doc, '4', 'x')))
    const milan = await createUser()
    await addMember((await createProject(milan.id)).id, milan.id, 'owner')
    const send = (server: FastifyInstance, user: SeededUser | null, id = assessmentId) => call(server, user, id, '_sync', { ...positionOf(page), update })
    expect((await send(leads, milan)).statusCode).toBe(403)
    expect((await send(leads, null)).statusCode).toBe(401)
    expect((await send(leads, sam, randomUUID())).statusCode).toBe(404)
    const follows = await buildApp({ logger: false, documentsEnabled: true, documentLeads: false })
    expect((await send(follows, sam)).statusCode).toBe(404)
    await follows.close()
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)
  })
})

describe('a questionnaire that this server has a later version of', () => {
  const EARLIER = 'urn:nl:dpia:2.9'

  beforeEach(async () => {
    const { metadata, ...rest } = STATE
    assessmentId = (await createAssessment(projectId, sam.id, {
      cachedState: { ...rest, metadata: { ...metadata, urn: EARLIER } },
    })).id
  })

  const renewal = { fieldId: URN, editType: 'questionnaire_renewed', editedBy: null, newValue: URN }

  it('is renewed with the first change, in the same document and in nobody\'s name', async () => {
    const [page, other] = [await tab(noor), await tab()]

    const answered = await write(page, doc => answerText(doc, '1.1').insert(3, ' nieuw'), noor)

    expect(answered.lineage).toBe(page.lineage)
    expect(page.doc.getMap('meta').get('urn')).toBe(URN)
    const { cachedState } = await storedAssessment(assessmentId)
    expect(cachedState).toMatchObject({ metadata: { urn: URN }, answers: { '1.1': { value: 'Een nieuw systeem' } } })
    const edits = await editsOf()
    expect(edits).toHaveLength(2)
    expect(edits).toEqual(expect.arrayContaining([
      renewal, expect.objectContaining({ fieldId: field('1.1'), editType: 'answer_change', editedBy: noor.id }),
    ]))

    // A page that was open goes on, and what it typed keeps its writer.
    await write(other, doc => answerText(doc, '1.1').insert(0, 'Sam '))
    const clients = await db.select().from(assessmentDocumentClients).where(eq(assessmentDocumentClients.assessmentInstanceId, assessmentId))
    expect(clients.map(({ clientId, userId }) => [clientId, userId])).toEqual(expect.arrayContaining([
      [page.doc.clientID, noor.id], [other.doc.clientID, sam.id],
    ]))
    expect((await editsOf()).filter(({ editType }) => editType === 'questionnaire_renewed')).toHaveLength(1)
  })

  it('tells that there is more than was sent, and only once', async () => {
    const page = await tab()
    const send = async (text: string) => {
      const update = inspectUpdate(updateOf(page.doc, doc => answerText(doc, '1.1').insert(0, text)))
      return (await storeUpdates(assessmentId, page.lineage, [{ userId: sam.id, update }], leads.log)).result
    }
    expect(await send('A')).toEqual([{ stored: true, dropped: [], hasMore: true }])
    expect(await send('B')).toEqual([{ stored: true, dropped: [] }])
  })

  it('stays as it is when nothing is stored', async () => {
    const page = await tab()
    const update = updateOf(page.doc, doc => setValue(doc, '99.9', 'bestaat niet'))
    expect((await sendUpdate(page, update)).statusCode).toBeGreaterThanOrEqual(400)
    expect((await storedAssessment(assessmentId)).cachedState).toMatchObject({ metadata: { urn: EARLIER } })
    expect(await editsOf()).toEqual([])
  })
})
