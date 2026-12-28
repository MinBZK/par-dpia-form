// A browser that fills in a question, which it only does where nobody answered.
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { answerText, readAnswer, removeAnswer, removeInstance, setText, setValue } from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentEdits, assessmentInstances, projectMembers } from '../../src/db/schema.js'
import { MAX_TEXT_LENGTH } from '../../src/documents/browserUpdate.js'
import { base64, bytesOf, call, open, positionOf, replicaOf, updateOf, whileWaiting, type Replica } from '../helpers/documentClient.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, put, stateOf, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

// `4` is an open text, `2.1.1` a short field in a row.
const STATE = stateOf({
  '1.1': answer('Een systeem'),
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 3 }],
  '3.1': [{ _index: 0 }, { _index: 4 }],
})
const TEXT = 'Overgenomen uit een andere vraag'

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

const fill = (page: Replica, address: string, value: unknown = TEXT, user = sam, more = {}) =>
  call(app, user, assessmentId, '_fill', { ...positionOf(page), address, value, ...more })

async function send(page: Replica, change: (doc: Y.Doc) => void) {
  const res = await call(app, sam, assessmentId, '_sync', { ...positionOf(page), update: base64(updateOf(page.doc, change)) })
  expect(res.statusCode).toBe(200)
}

const answers = async () => (await storedAssessment(assessmentId)).cachedState.answers
const isUpToDate = async () => (await storedDocument(assessmentId))!.isUpToDate

const everything = async () => [
  await db.select().from(assessmentInstances),
  await db.select().from(assessmentDocuments),
  await db.select().from(assessmentEdits),
]

describe('a question without an answer', () => {
  it('is filled in the name of who asks for it', async () => {
    const page = await tab(noor)
    const changed = vi.spyOn(app.live, 'assessmentChanged')

    const res = await fill(page, '4', TEXT, noor)

    expect(res.json()).toEqual({
      lineage: page.lineage, seq: 1, revision: 2, update: expect.any(String), nextAfterMs: 750, filled: true, dropped: [],
    })
    Y.applyUpdate(page.doc, bytesOf(res.json().update))
    expect(answerText(page.doc, '4').toString()).toBe(TEXT)
    expect(await answers()).toMatchObject({ '4': { value: TEXT } })
    expect(await db.select().from(assessmentEdits)).toMatchObject([{ newValue: { value: TEXT }, editedBy: noor.id }])
    expect(changed.mock.calls).toEqual([[assessmentId, 2, 1]])
    expect(await isUpToDate()).toBe(true)
  })

  it('is filled once, also when more tabs ask for it at the same moment', async () => {
    const pages = await Promise.all([tab(), tab(noor), tab()])
    const asked = await Promise.all(pages.map((page, n) => fill(page, '4', TEXT, n === 1 ? noor : sam)))
    expect(asked.map(res => res.json().filled)).toEqual([true, true, true])
    expect(await answers()).toMatchObject({ '4': { value: TEXT } })
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(2)
  })

  it.each([
    ['a short field in a row', '2.1[3]/2.1.1', '2.1', 3],
    ['the first row, that nobody used yet', '16.1[0]/16.1.3', '16.1', 0],
    ['the first row in such a row', '6.1.1[4]/6.1.1.1', '6.1.1', 4],
    ['the first answer to a question with more than one', '5.1[4]/5.1.1', '5.1', 4],
  ])('is filled in %s', async (_what, address, group, index) => {
    const res = await fill(await tab(), address)
    expect(res.json()).toMatchObject({ filled: true })
    const rows = (await answers())[group] as Record<string, unknown>[]
    expect(rows.find(row => row._index === index)).toMatchObject({ [address.split('/')[1]]: { value: TEXT } })
    expect(await isUpToDate()).toBe(true)
  })

  it('is filled under the number of a later answer to the same question', async () => {
    const page = await tab()
    const { index } = (await call(app, sam, assessmentId, 'rows', { ...positionOf(page), requestId: randomUUID(), group: '5.1.1', parent: 4 })).json()
    expect((await fill(page, `5.1[${index}]/5.1.1`)).json()).toMatchObject({ filled: true })
    expect((await answers())['5.1']).toContainEqual(expect.objectContaining({ _index: index, '5.1.1': expect.objectContaining({ value: TEXT }) }))
    expect((await fill(page, `5.1[${index + 1}]/5.1.1`)).json()).toMatchObject({ filled: false })
  })

  it('is filled in a list of answers outside a row', async () => {
    assessmentId = (await createAssessment(projectId, sam.id, { type: 'iama', cachedState: stateOf({}, {}, 'urn:nl:iama:2.0') })).id
    expect((await fill(await tab(), '1.actiepunten.tekst[0]')).json()).toMatchObject({ filled: true })
    expect(await isUpToDate()).toBe(true)
    expect((await fill(await tab(), '1.actiepunten.tekst[1]')).json()).toMatchObject({ filled: false })
  })

  it('is filled again after its answer was taken away', async () => {
    const page = await tab()
    await send(page, doc => setText(doc, '4', 'Van iemand'))
    await send(page, doc => removeAnswer(doc, '4'))
    expect((await fill(page, '4')).json()).toMatchObject({ filled: true })
    expect(await answers()).toMatchObject({ '4': { value: TEXT } })
  })

  it('is filled in the first row of a group without rows, also when that was taken away before', async () => {
    const page = await tab()
    await send(page, (doc) => {
      removeInstance(doc, '2.1', 0)
      removeInstance(doc, '2.1', 3)
      setValue(doc, '6.1.1[4]/6.1.1.1', 'x')
    })
    await send(page, doc => removeInstance(doc, '6.1.1', 4))
    expect((await fill(page, '2.1[0]/2.1.1')).json()).toMatchObject({ filled: true })
    expect((await answers())['2.1']).toMatchObject([{ _index: 0, '2.1.1': { value: TEXT } }])
    expect((await fill(page, '6.1.1[4]/6.1.1.1')).json()).toMatchObject({ filled: true })
    expect((await answers())['6.1.1']).toMatchObject([{ _index: 4, '6.1.1.1': { value: TEXT } }])
    expect(await isUpToDate()).toBe(true)
  })

  it('takes the place of a loose answer under the name of its group, and names that', async () => {
    // From a version of the questionnaire in which 2.1 was a question itself.
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '2.1': answer('Van voor de groep') }) })
    const res = await fill(await tab(), '2.1[0]/2.1.1')
    expect(res.json()).toMatchObject({ filled: true, dropped: ['2.1'] })
    expect((await answers())['2.1']).toMatchObject([{ _index: 0, '2.1.1': { value: TEXT } }])
    expect(await isUpToDate()).toBe(true)
  })

  it.each([['6.1.1[1]/6.1.1.1', '6.1.1', '6.1'], ['5.1[1]/5.1.1', '5.1.1', '5.1']])('stays without one when its row was in another processing: %s', async (address, group, around) => {
    const rows = { '3.1': [{ _index: 0 }, { _index: 1 }], [group]: [{ _index: 0 }, { _index: 1, [around]: 0 }] }
    await db.update(assessmentInstances).set({ cachedState: stateOf(rows) })
    const page = await tab()
    await send(page, doc => removeInstance(doc, group, 1))
    expect((await fill(page, address)).json()).toMatchObject({ filled: false, dropped: [] })
    expect(await answers()).toEqual({ '3.1': rows['3.1'], [group]: [{ _index: 0 }] })
  })

  it('stays without one when its row is gone', async () => {
    const page = await tab()
    await send(page, doc => removeInstance(doc, '2.1', 3))
    const before = await everything()
    expect((await fill(page, '2.1[3]/2.1.1')).json()).toMatchObject({ filled: false })
    expect(await everything()).toEqual(before)
  })
})

describe('a question with an answer', () => {
  it.each([['an open text', '4'], ['a short field', '2.1[0]/2.1.1']])('keeps it: %s', async (_what, address) => {
    const page = await tab()
    await send(page, doc => (address === '4' ? setText(doc, '4', 'Van iemand') : setValue(doc, address, 'Van iemand')))
    const before = await everything()
    expect((await fill(page, address)).json()).toMatchObject({ filled: false })
    expect((await fill(page, address, 'Van iemand')).json()).toMatchObject({ filled: true })
    expect(await everything()).toEqual(before)
  })

  const BY_TYPING = async () => {
    const page = await tab()
    await send(page, (doc) => { setText(doc, '4', 'Weg'); setValue(doc, '2.1[0]/2.1.1', 'Weg') })
    await send(page, (doc) => { answerText(doc, '4').delete(0, 3); setValue(doc, '2.1[0]/2.1.1', '') })
  }
  const bySaving = (value: unknown) => async () => {
    const state = stateOf({ '4': answer(value), '2.1': [{ _index: 0, '2.1.1': answer(value) }] })
    expect((await put(app, noor, assessmentId, { state, expectedVersion: 1 })).statusCode).toBe(200)
  }

  it('has it also when it stands in another place than its row', async () => {
    await db.update(assessmentInstances).set({ cachedState: stateOf({ '2.1': [{ _index: 0 }], '2.1.1[0]': answer('Van elders') }) })
    const page = await tab()
    const before = await everything()
    expect((await fill(page, '2.1[0]/2.1.1')).json()).toMatchObject({ filled: false })
    expect((await fill(page, '2.1[0]/2.1.1', 'Van elders')).json()).toMatchObject({ filled: true })
    expect(await everything()).toEqual(before)
  })

  it('keeps a number that stands there without being an answer', async () => {
    const state = stateOf({ '2.1': [{ _index: 0, '2.1.1': 4 }] })
    expect((await put(app, noor, assessmentId, { state, expectedVersion: 1 })).statusCode).toBe(200)
    expect((await fill(await tab(), '2.1[0]/2.1.1')).json()).toMatchObject({ filled: false })
    expect((await answers())['2.1']).toEqual([{ _index: 0, '2.1.1': 4 }])
  })

  it.each<[string, () => Promise<void>]>([
    ['in the document', BY_TYPING],
    ['by a save, with an empty text', bySaving('')],
    ['by a save, with null', bySaving(null)],
    ['by a save, with an empty list', bySaving([])],
  ])('stays empty when somebody emptied it %s', async (_what, empty) => {
    await empty()
    for (const address of ['4', '2.1[0]/2.1.1']) {
      expect((await fill(await tab(), address)).json()).toMatchObject({ filled: false })
    }
    // Also in a document that is made from what is stored.
    await db.update(assessmentDocuments).set({ state: Buffer.from([1]) })
    for (const address of ['4', '2.1[0]/2.1.1']) {
      const page = await tab()
      expect(readAnswer(page.doc, address)).toBeDefined()
      expect((await fill(page, address)).json()).toMatchObject({ filled: false })
    }
    expect(JSON.stringify(await answers())).not.toContain(TEXT)
  })
})

describe('a request to fill in is refused', () => {
  it.each<[string, string, string]>([
    ['at an address that is none', '../etc', TEXT],
    ['at a question of another questionnaire', '1.1.1', TEXT],
    ['at a group', '2.1', TEXT],
    ['at the link of a row', '6.1.1[4]/6.1', TEXT],
    ['with a character that PostgreSQL does not take', '4', 'a\0b'],
    ['with half of a character', '4', 'a\uD83Db'],
    // Two units of a text each, as the server counts them.
    ['with a text that is too long', '4', '\u{1F600}'.repeat(MAX_TEXT_LENGTH / 2 + 1)],
  ])('%s', async (_what, address, value) => {
    const page = await tab()
    const before = await everything()
    const res = await fill(page, address, value)
    expect(res.json()).toMatchObject({ status: 422, reason: 'update-refused' })
    expect(await everything()).toEqual(before)
  })

  it('in a document of another lineage, or by a page with another layout', async () => {
    const page = await tab()
    await db.update(assessmentDocuments).set({ lineage: sql`gen_random_uuid()` })
    expect((await fill(page, '4')).json()).toMatchObject({ status: 409, reason: 'lineage' })
    expect((await fill(page, '4', TEXT, sam, { layout: 2 })).json()).toMatchObject({ status: 409, reason: 'reload' })
  })

  it('above the limit for writes, which is one with those of _sync', async () => {
    const page = await tab()
    const write = { ...positionOf(page), lineage: 'x', update: base64(updateOf(page.doc, doc => setText(doc, '4', 'x'))) }
    for (let n = 0; n < 299; n++) expect((await call(app, sam, assessmentId, '_sync', write)).statusCode).toBe(409)
    expect((await fill(page, '4', TEXT, sam, { lineage: 'x' })).statusCode).toBe(409)
    expect((await fill(page, '4')).statusCode).toBe(429)
    expect(await answers()).not.toHaveProperty('4')
  })

  it.each<[string, unknown, Record<string, unknown>]>([
    ['no value', '', {}],
    ['a value that is no text', { data: 'x' }, {}],
    ['a value that is too long', 'x'.repeat(MAX_TEXT_LENGTH + 1), {}],
    ['an address that is too long', TEXT, { address: 'x'.repeat(300) }],
    ['a vector that is none', TEXT, { vector: 'AQ==' }],
  ])('with a 400 for %s', async (_what, value, more) => {
    expect((await fill(await tab(), '4', value, sam, more)).statusCode).toBe(400)
  })
})

describe('who may fill in a question', () => {
  it.each([['owner', 200], ['editor', 200], ['commenter', 403], ['viewer', 403]] as const)('a member who is %s gets a %i', async (role, status) => {
    const page = await tab()
    const member = await createUser()
    await addMember(projectId, member.id, role)
    expect((await fill(page, '4', TEXT, member)).statusCode).toBe(status)
  })

  it('not somebody who lost the role while the request waited', async () => {
    const page = await tab(noor)
    const res = await whileWaiting(assessmentId, () => fill(page, '4', TEXT, noor), () =>
      db.update(projectMembers).set({ role: 'commenter' }).where(eq(projectMembers.userId, noor.id)))
    expect(res.json()).toMatchObject({ status: 403, reason: 'forbidden' })
    expect(await answers()).not.toHaveProperty('4')
  })

  it('not a member of another project, a stranger, or anyone where the document does not lead', async () => {
    const page = await tab()
    const outsider = await createUser()
    await addMember((await createProject(outsider.id)).id, outsider.id, 'owner')
    const body = { ...positionOf(page), address: '4', value: TEXT }
    expect((await call(app, outsider, assessmentId, '_fill', body)).statusCode).toBe(403)
    expect((await call(app, null, assessmentId, '_fill', body)).statusCode).toBe(401)
    const follows = await buildApp({ logger: false, documentsEnabled: true, documentLeads: false })
    expect((await call(follows, sam, assessmentId, '_fill', body)).statusCode).toBe(404)
    await follows.close()
    expect(await answers()).not.toHaveProperty('4')
  })
})
