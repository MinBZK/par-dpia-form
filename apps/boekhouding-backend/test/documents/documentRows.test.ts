// A browser that asks for a new row: the number it gets, and what is stored.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { desc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { addInstance, orphansOf, readAnswer, removeInstance, setText, setValue } from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocumentRows, assessmentDocuments, assessmentEdits, assessmentInstances, assessmentVersions, projectMembers, projects } from '../../src/db/schema.js'
import { MAX_CLIENT_IDS, MAX_OPEN_TEXTS } from '../../src/documents/documentCodec.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { afterPages, base64, bytesOf, call, open, positionOf, replicaOf, updateOf, whileWaiting, type Replica } from '../helpers/documentClient.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, headersFor, put, stateOf, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

// In a DPIA `6.1` has a row for each row of `3.1`, and `6.1.1` is a group in it.
const STATE = stateOf({
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
  '3.1': [{ _index: 0, '3.1.1': answer('Werving') }, { _index: 4, '3.1.1': answer('Selectie') }],
})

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

afterEach(() => { vi.restoreAllMocks() })

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
  await addMember(projectId, noor.id, 'editor')
  assessmentId = (await createAssessment(projectId, sam.id, { cachedState: STATE })).id
})

const tab = async (user = sam) => replicaOf((await open(app, user, assessmentId)).json())

const ask = (page: Replica, request: Record<string, unknown>, user = sam) =>
  call(app, user, assessmentId, 'rows', { ...positionOf(page), requestId: randomUUID(), ...request })

/** Asks for a row, takes in what comes back, and gives the number. */
async function addRow(page: Replica, request: Record<string, unknown>, user = sam): Promise<number | undefined> {
  const res = await ask(page, request, user)
  expect(res.statusCode).toBe(200)
  const { update, seq, index } = res.json()
  Y.applyUpdate(page.doc, bytesOf(update))
  page.seq = seq
  return index
}

const send = (page: Replica, change: (doc: Y.Doc) => void) =>
  call(app, sam, assessmentId, '_sync', { ...positionOf(page), update: base64(updateOf(page.doc, change)) })

async function indexesOf(group: string): Promise<number[]> {
  const rows = (await storedAssessment(assessmentId)).cachedState.answers[group] as { _index: number }[] | undefined
  return (rows ?? []).map(row => row._index)
}

const refused = (reason: string, status: number) => ({ status, reason })

describe('a new row', () => {
  it('gets a number of the server, and is stored in the name of who asked for it', async () => {
    const page = await tab(noor)
    const changed = vi.spyOn(app.live, 'assessmentChanged')

    const res = await ask(page, { group: '2.1' }, noor)

    expect(res.json()).toEqual({
      lineage: page.lineage, seq: 1, revision: 2, update: expect.any(String), nextAfterMs: 750, index: 5, dropped: [],
    })
    Y.applyUpdate(page.doc, bytesOf(res.json().update))
    expect(page.doc.getMap('instances').has('2.1[5]')).toBe(true)
    expect(await indexesOf('2.1')).toEqual([0, 5])
    expect((await storedDocument(assessmentId))!).toMatchObject({ isUpToDate: true, revision: 2 })
    expect(await db.select().from(assessmentEdits)).toMatchObject([{ editType: 'instance_added', editedBy: noor.id }])
    expect(changed.mock.calls).toEqual([[assessmentId, 2, 1]])
  })

  it('takes answers of the browser that asked for it', async () => {
    const page = await tab()
    const index = await addRow(page, { group: '2.1' })
    const res = await send(page, doc => setValue(doc, `2.1[${index}]/2.1.1`, 'Naam'))
    expect(res.json()).toMatchObject({ dropped: [] })
    expect(await indexesOf('2.1')).toEqual([0, 5])
  })

  it('leaves the first one that the form shows where it is', async () => {
    const page = await tab()
    expect(await addRow(page, { group: '16.1' })).toBe(5)
    expect(await indexesOf('16.1')).toEqual([0, 5])
    expect(await addRow(page, { group: '16.1' })).toBe(6)
    expect(await indexesOf('16.1')).toEqual([0, 5, 6])
  })

  it('comes next to the first one, also when that was taken away before', async () => {
    const page = await tab()
    await send(page, (doc) => {
      removeInstance(doc, '2.1', 0)
      addInstance(doc, '6.1.1', 4)
    })
    await send(page, doc => removeInstance(doc, '6.1.1', 4))
    expect(await addRow(page, { group: '2.1' })).toBe(5)
    expect(await indexesOf('2.1')).toEqual([0, 5])
    expect(await addRow(page, { group: '6.1.1', parent: 4 })).toBe(6)
    expect(await indexesOf('6.1.1')).toEqual([4, 6])
  })

  it('makes a loose answer under the name of its group go, which it names and the history keeps', async () => {
    // From a version of the questionnaire in which 2.1 was a question itself.
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '2.1': answer('Vroeger een antwoord') }) })
    const page = await tab()
    const res = await ask(page, { group: '2.1' })
    expect(res.json()).toMatchObject({ index: 1, dropped: ['2.1'] })
    Y.applyUpdate(page.doc, bytesOf(res.json().update))
    expect(readAnswer(page.doc, '2.1')).toBeUndefined()
    expect(await indexesOf('2.1')).toEqual([0, 1])
    expect(await db.select().from(assessmentEdits)).toContainEqual(expect.objectContaining({
      fieldId: expect.stringMatching(/task_id=2\.1$/), oldValue: answer('Vroeger een antwoord'), newValue: null,
    }))
  })

  it('has room for the position of a page in a document that many wrote in', async () => {
    await tab()
    const { state } = (await storedDocument(assessmentId))!
    await db.update(assessmentDocuments).set({ state: afterPages(state, MAX_CLIENT_IDS - 1) })
    const page = await tab()
    expect(positionOf(page).vector.length).toBeGreaterThan(64 * 1024)
    expect(await addRow(page, { group: '16.1' })).toEqual(expect.any(Number))
  })

  it('is the second one in an empty form', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf({}) })
    expect(await addRow(await tab(), { group: '2.1' })).toBe(1)
    expect(await indexesOf('2.1')).toEqual([0, 1])
  })

  it('in a row of another group is linked to that one', async () => {
    const page = await tab()
    expect(await addRow(page, { group: '6.1.1', parent: 4 })).toBe(5)
    expect(await indexesOf('6.1.1')).toEqual([4, 5])
    expect(readAnswer(page.doc, '6.1.1[5]/6.1')).toEqual({ kind: 'raw', raw: 4 })
    // 7.1 follows 6.1.1, so the new row has one there to add rows in.
    expect(await addRow(page, { group: '7.1.1', parent: 5 })).toBe(6)
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

  it('has no number when the row it goes in is gone', async () => {
    const [page, other] = [await tab(), await tab()]
    await send(other, doc => removeInstance(doc, '3.1', 4))
    expect(await addRow(page, { group: '6.1.1', parent: 4 })).toBeUndefined()
    // The page hears why.
    expect(page.doc.getMap('instances').has('3.1[4]')).toBe(false)
    expect(await indexesOf('6.1.1')).toEqual([])
    expect(await db.select().from(assessmentDocumentRows)).toEqual([])
  })
})

// A repeatable question without questions of its own: `1.actiepunten.tekst[0]`
// is a row and its answer. The first row needs no marker while it is the only one.
describe('a new row next to an answer that is a row itself', () => {
  const POINT = '1.actiepunten.tekst'
  const first = stateOf({ [`${POINT}[0]`]: answer('Eerste punt') }, {}, 'urn:nl:iama:2.0')
  const rowsAndAnswers = async () => Object.fromEntries(Object.entries((await storedAssessment(assessmentId)).cachedState.answers)
    .map(([key, held]) => [key, Array.isArray(held) ? held.map(row => row._index) : (held as { value: unknown }).value]))
  const restore = async (state: unknown) => {
    const { currentVersion } = await storedAssessment(assessmentId)
    const res = await put(app, sam, assessmentId, { state, expectedVersion: currentVersion, newVersion: true, changeDescription: 'Hersteld' })
    expect(res.statusCode).toBe(200)
  }

  // Made as a project makes one, so that its history says how it began.
  const make = async (assessmentType: string, state: unknown) => {
    const res = await app.inject({
      method: 'POST', url: `/api/v1/projects/${projectId}/assessments`, headers: await headersFor(sam), payload: { assessmentType, state },
    })
    expect(res.statusCode).toBe(201)
    assessmentId = res.json().id
  }

  beforeEach(() => make('iama', first))

  it('leaves the first one there, also after a restore to when it was the only one', async () => {
    const page = await tab()
    expect(await addRow(page, { group: POINT })).toBe(1)
    await restore(first)
    expect(await rowsAndAnswers()).toEqual({ [`${POINT}[0]`]: 'Eerste punt' })

    const other = await tab(noor)
    expect(await addRow(page, { group: POINT })).toBe(2)
    expect(orphansOf(page.doc)).toEqual([])
    expect(await rowsAndAnswers()).toEqual({ [POINT]: [0, 2], [`${POINT}[0]`]: 'Eerste punt' })

    // Noor was typing in the first one, and has not heard of the new row.
    const typed = await send(other, doc => setText(doc, `${POINT}[0]`, 'Eerste punt van Noor'))
    expect(typed.json()).toMatchObject({ dropped: [] })
    expect(await rowsAndAnswers()).toEqual({ [POINT]: [0, 2], [`${POINT}[0]`]: 'Eerste punt van Noor' })
  })

  it('leaves the first one there after a restore to when there were two', async () => {
    const page = await tab()
    await addRow(page, { group: POINT })
    await send(page, doc => setText(doc, `${POINT}[1]`, 'Tweede punt'))
    const [{ version }] = await db.select().from(assessmentVersions).orderBy(desc(assessmentVersions.version))
    const both = await rebuildState(assessmentId, version)
    expect(await addRow(page, { group: POINT })).toBe(2)
    await restore(both)

    expect(orphansOf((await tab(noor)).doc)).toEqual([])
    expect(await rowsAndAnswers()).toEqual({ [POINT]: [0, 1], [`${POINT}[0]`]: 'Eerste punt', [`${POINT}[1]`]: 'Tweede punt' })
  })

  it.each([['5.1.1', '5.1'], ['7.1.1', '7.1']])('leaves the first one of a processing there, also after a restore, for question %s', async (group, around) => {
    const first = stateOf({ '3.1': [{ _index: 0 }], [around]: [{ _index: 0, [group]: answer('Het eerste') }] })
    await make('dpia', first)
    const page = await tab()
    await addRow(page, { group, parent: 0 })
    await restore(first)

    const other = await tab(noor)
    const third = await addRow(page, { group, parent: 0 })
    expect((await storedAssessment(assessmentId)).cachedState.answers[group]).toEqual([{ _index: 0 }, { _index: third, [around]: 0 }])

    const typed = await send(other, doc => setText(doc, `${around}[0]/${group}`, 'Het eerste van Noor'))
    expect(typed.json()).toMatchObject({ dropped: [] })
    expect((await storedAssessment(assessmentId)).cachedState.answers[around]).toMatchObject([{ _index: 0, [group]: { value: 'Het eerste van Noor' } }])
  })

  // As a version that is rebuilt has it when there was one processing.
  it('leaves the first one there when the new row is in another processing', async () => {
    const alone = stateOf({ '3.1': [{ _index: 0 }], '5.1.1[0]': answer('Het eerste') })
    await make('dpia', alone)
    const page = await tab()
    await addRow(page, { group: '5.1.1', parent: 0 })
    await restore(alone)

    const processing = await addRow(page, { group: '3.1' })
    const row = await addRow(page, { group: '5.1.1', parent: processing })
    expect(orphansOf(page.doc)).toEqual([])
    expect(await rowsAndAnswers()).toEqual({ '3.1': [0, processing], '5.1': [0], '5.1.1': [0, processing, row] })
    expect((await storedAssessment(assessmentId)).cachedState.answers['5.1']).toMatchObject([{ '5.1.1': { value: 'Het eerste' } }])
  })
})

describe('the number of a new row', () => {
  it('is the same for a repeated request, which adds nothing', async () => {
    const page = await tab()
    const requestId = randomUUID()
    const first = (await ask(page, { group: '2.1', requestId })).json()
    const again = (await ask(page, { group: '2.1', requestId })).json()
    expect(again).toEqual(first)
    expect(await indexesOf('2.1')).toEqual([0, 5])

    Y.applyUpdate(page.doc, bytesOf(first.update))
    await send(page, doc => removeInstance(doc, '2.1', 5))
    expect((await ask(page, { group: '2.1', requestId })).json()).not.toHaveProperty('index')
    expect(await indexesOf('2.1')).toEqual([0])
  })

  it('differs for people who ask at the same moment', async () => {
    const pages = await Promise.all([tab(), tab(noor), tab(), tab(noor)])
    const requestId = randomUUID()
    const asked = await Promise.all([
      ...pages.map((page, n) => ask(page, { group: '2.1' }, n % 2 ? noor : sam)),
      ask(pages[0], { group: '3.1', requestId }),
      ask(pages[0], { group: '3.1', requestId }),
    ])
    const numbers = asked.map(res => res.json().index)
    expect(numbers[4]).toBe(numbers[5])
    expect(new Set(numbers)).toEqual(new Set([5, 6, 7, 8, 9]))
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

  it('is not given again when its row is gone, also not after the document is built anew', async () => {
    const page = await tab()
    expect(await addRow(page, { group: '2.1' })).toBe(5)
    await send(page, doc => removeInstance(doc, '2.1', 5))
    expect(await addRow(page, { group: '16.1' })).toBe(6)
    await send(page, doc => removeInstance(doc, '16.1', 6))
    await db.update(assessmentDocuments).set({ state: Buffer.from([1]) })
    expect(await addRow(await tab(), { group: '2.1' })).toBe(7)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['is built anew', async () => {
      const { state } = (await storedDocument(assessmentId))!
      await db.update(assessmentDocuments).set({ state: afterPages(state, MAX_CLIENT_IDS) })
    }],
    ['gets another layout', () => db.update(assessmentDocuments).set({ layout: 0 })],
    ['is emptied for want of room', async () => {
      const state = (await storedAssessment(assessmentId)).cachedState
      const texts = Object.fromEntries(Array.from({ length: MAX_OPEN_TEXTS + 1 }, (_, n) => [`4[${n}]`, answer('')]))
      const withTexts = { ...state, answers: { ...state.answers, ...texts } }
      for (const next of [withTexts, state]) {
        const { currentVersion } = await storedAssessment(assessmentId)
        expect((await put(app, sam, assessmentId, { state: next, expectedVersion: currentVersion })).statusCode).toBe(200)
      }
    }],
  ])('is not that of a row that a save took away before the document %s', async (_how, happen) => {
    const { lineage } = await tab()
    const rows = [0, 7, 12].map(index => ({ _index: index, '2.1.1': answer(`Rij ${index}`) }))
    for (const [n, kept] of [rows, rows.slice(0, 1)].entries()) {
      expect((await put(app, sam, assessmentId, { state: stateOf({ '2.1': kept }), expectedVersion: n + 1 })).statusCode).toBe(200)
    }
    await happen()

    const page = await tab()

    expect(page.lineage).not.toBe(lineage)
    const requestId = randomUUID()
    expect(await addRow(page, { group: '2.1', requestId })).toBe(13)
    expect(await addRow(page, { group: '2.1', requestId })).toBe(13)
    expect(await addRow(page, { group: '16.1' })).toBe(14)
  })

  it('does not depend on what a page wrote under a number of its own', async () => {
    const page = await tab()
    const res = await send(replicaOf({ ...page, state: base64(Y.encodeStateAsUpdate(page.doc)) }), doc => setValue(doc, '2.1[999999]/2.1.1', 'x'))
    expect(res.json()).toMatchObject(refused('update-refused', 422))
    expect(await addRow(page, { group: '2.1' })).toBe(5)
  })

  it('is a free lower one when there is none after the highest', async () => {
    const answers = { '2.1': [{ _index: 1 }, { _index: 3 }, { _index: 999_999, '2.1.1': answer('De laatste') }] }
    expect((await put(app, noor, assessmentId, { state: stateOf(answers), expectedVersion: 1 })).statusCode).toBe(200)
    const page = await tab()
    const requestId = randomUUID()
    // 0 and 4 went with that save, and the document still knows them.
    expect(await addRow(page, { group: '2.1', requestId })).toBe(2)
    expect(await addRow(page, { group: '2.1' })).toBe(5)
    expect(await addRow(page, { group: '2.1', requestId })).toBe(2)

    await send(page, doc => removeInstance(doc, '2.1', 5))
    expect(await addRow(page, { group: '16.1' })).toBe(6)
    // A document that is built anew knows only what is there. The server still knows what it gave.
    await db.update(assessmentDocuments).set({ state: Buffer.from([1]) })
    expect(await addRow(await tab(), { group: '2.1' })).toBe(4)
    expect(await addRow(await tab(), { group: '2.1' })).toBe(7)
    expect((await storedDocument(assessmentId))!.isUpToDate).toBe(true)
  })

  it('stays known when its row is gone and the document is built anew, so what is typed there goes without a refusal', async () => {
    const page = await tab()
    await addRow(page, { group: '2.1' })
    await send(page, doc => removeInstance(doc, '2.1', 5))
    await db.update(assessmentDocuments).set({ state: Buffer.from([1]) })
    const res = await send(await tab(), doc => setValue(doc, '2.1[5]/2.1.1', 'Nog van voor die tijd'))
    expect(res.json()).toMatchObject({ dropped: ['2.1[5]/2.1.1'] })
  })

  it('is forgotten with the assessment', async () => {
    await addRow(await tab(), { group: '2.1' })
    expect(await db.select().from(assessmentDocumentRows)).toMatchObject([{ rowIndex: 5 }])
    await db.delete(projects)
    expect(await db.select().from(assessmentDocumentRows)).toEqual([])
  })
})

describe('a new row is refused', () => {
  const everything = async () => [
    await db.select().from(assessmentInstances),
    await db.select().from(assessmentDocuments),
    await db.select().from(assessmentDocumentRows),
  ]

  it.each<[string, Record<string, unknown>]>([
    ['in a group that is none', { group: '9.9' }],
    ['in a question', { group: '4' }],
    ['in a group that follows another one', { group: '6.1' }],
    ['in a group in another one, without the row it goes in', { group: '6.1.1' }],
    ['with a row to go in, in a group that is in no other', { group: '2.1', parent: 0 }],
  ])('%s', async (_what, request) => {
    const page = await tab()
    const before = await everything()
    const res = await ask(page, request)
    expect(res.statusCode).toBe(422)
    expect(res.json()).toMatchObject(refused('update-refused', 422))
    expect(await everything()).toEqual(before)
  })

  it('above the limit for writes, together with those of _sync', async () => {
    const page = await tab()
    const nothing = { ...positionOf(page), lineage: 'x' }
    const write = { ...nothing, update: base64(updateOf(page.doc, doc => setValue(doc, '2.1[0]/2.1.1', 'x'))) }
    for (let n = 0; n < 150; n++) {
      expect((await call(app, sam, assessmentId, '_sync', write)).statusCode).toBe(409)
      expect((await ask(page, { group: '2.1', lineage: 'x' })).statusCode).toBe(409)
    }
    const res = await ask(page, { group: '2.1' })
    expect(res.statusCode).toBe(429)
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
    expect((await call(app, sam, assessmentId, '_sync', write)).statusCode).toBe(429)
  })

  it('in a document of another lineage, or by a page with another layout', async () => {
    const page = await tab()
    await db.update(assessmentDocuments).set({ lineage: sql`gen_random_uuid()` })
    expect((await ask(page, { group: '2.1' })).json()).toMatchObject(refused('lineage', 409))
    expect((await ask(page, { group: '2.1', layout: 2 })).json()).toMatchObject(refused('reload', 409))
  })

  it.each([
    ['no request id', { requestId: undefined }],
    ['a request id that is none', { requestId: 'nog een keer' }],
    ['a request id with the prefix of a URN', { requestId: `urn:uuid:${randomUUID()}` }],
    ['a row number that is too high', { parent: 1_000_000 }],
    ['a vector that is none', { vector: 'AQ==' }],
  ])('with a 400 for %s', async (_what, request) => {
    expect((await ask(await tab(), { group: '6.1.1', parent: 0, ...request })).statusCode).toBe(400)
  })
})

describe('who may ask for a row', () => {
  it.each([['owner', 200], ['editor', 200], ['commenter', 403], ['viewer', 403]] as const)('a member who is %s gets a %i', async (role, status) => {
    const page = await tab()
    const member = await createUser()
    await addMember(projectId, member.id, role)
    expect((await ask(page, { group: '2.1' }, member)).statusCode).toBe(status)
  })

  it('not somebody who lost the role while the request waited', async () => {
    const page = await tab(noor)
    const res = await whileWaiting(assessmentId, () => ask(page, { group: '2.1' }, noor), () =>
      db.update(projectMembers).set({ role: 'commenter' }).where(eq(projectMembers.userId, noor.id)))
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject(refused('forbidden', 403))
    expect(await indexesOf('2.1')).toEqual([0])
    expect(await db.$count(assessmentDocumentRows)).toBe(0)
  })

  it('not a member of another project, a stranger, or anyone where the document does not lead', async () => {
    const page = await tab()
    const outsider = await createUser()
    await addMember((await createProject(outsider.id)).id, outsider.id, 'owner')
    const body = { ...positionOf(page), requestId: randomUUID(), group: '2.1' }
    expect((await call(app, outsider, assessmentId, 'rows', body)).statusCode).toBe(403)
    expect((await call(app, null, assessmentId, 'rows', body)).statusCode).toBe(401)
    const follows = await buildApp({ logger: false, documentsEnabled: true, documentLeads: false })
    expect((await call(follows, sam, assessmentId, 'rows', body)).statusCode).toBe(404)
    await follows.close()
    expect(await indexesOf('2.1')).toEqual([0])
  })
})
