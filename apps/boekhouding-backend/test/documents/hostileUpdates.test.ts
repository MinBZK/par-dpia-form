// Updates that no page of ours sends. Each is refused, and leaves nothing
// behind: not in the document, not in the assessment, not in the history.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { addInstance, answerText, setCompleted, setText, setValue } from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocumentClients, assessmentDocuments, assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { MAX_NEW_ROWS, MAX_PARTS, MAX_TEXT_LENGTH } from '../../src/documents/browserUpdate.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { base64, call, open, positionOf, replicaOf, updateOf, type Replica } from '../helpers/documentClient.js'
import { content, rawUpdate, varUint } from '../helpers/rawUpdate.js'
import { answer, stateOf } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

const STATE = stateOf({
  '1.1': answer('Een systeem'),
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
}, { _prescanAnswers: { '0.1': answer('ja') } })

const NOOR = 80_000
const PNG = 'data:image/png;base64,AAAA'

let app: FastifyInstance
let sam: SeededUser
let noor: SeededUser
let assessmentId: string
let page: Replica
let logged: { reason: string; check?: string }[] = []

beforeAll(async () => {
  const stream = { write: (line: string) => { logged.push(JSON.parse(line)) } }
  app = await buildApp({ logger: { level: 'warn', stream }, documentsEnabled: true, documentLeads: true })
  await app.ready()
})

afterAll(async () => {
  await app.close()
  await getJwks().close()
})

const send = (update: Uint8Array, user = sam) =>
  call(app, user, assessmentId, '_sync', { ...positionOf(page), update: base64(update) })

const everything = async () => ({
  assessments: await db.select().from(assessmentInstances),
  documents: await db.select().from(assessmentDocuments),
  versions: await db.select().from(assessmentVersions),
  edits: await db.select().from(assessmentEdits),
  clients: await db.select().from(assessmentDocumentClients),
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  const { id } = await createProject(sam.id)
  await addMember(id, sam.id, 'editor')
  await addMember(id, noor.id, 'editor')
  assessmentId = (await createAssessment(id, sam.id, { cachedState: STATE })).id
  // Noor has typed 10 characters and the marker of the text: clocks 0 to 10.
  page = replicaOf((await open(app, noor, assessmentId)).json())
  page.doc.clientID = NOOR
  const res = await send(updateOf(page.doc, doc => setText(doc, '4', 'Dit is van')), noor)
  expect(res.statusCode).toBe(200)
  page = replicaOf((await open(app, sam, assessmentId)).json())
})

const made = (change: (doc: Y.Doc) => void) => () => updateOf(page.doc, change)
const by = (clientId: number, change: (doc: Y.Doc) => void) => () => {
  page.doc.clientID = clientId
  return updateOf(page.doc, change)
}
const raw = (parts: Parameters<typeof rawUpdate>[0]) => () => rawUpdate(parts)
const typed = { holds: content.string('x') }

// With the check that it does not pass, or else the reason it gets.
const HOSTILE: [string, string, () => Uint8Array][] = [
  // Bytes
  ['bytes that are no update', 'undecodable', () => Uint8Array.of(1, 2, 3)],
  ['no bytes at all', 'undecodable', () => new Uint8Array()],
  ['a value nested thousands deep', 'undecodable', raw({ items: [{ holds: content.nested(100_000), root: 'answers', key: '2.1[0]/2.1.2' }] })],
  ['a value nested a thousand deep', 'layout', raw({ items: [{ holds: content.nested(1_000), root: 'answers', key: '2.1[0]/2.1.2' }] })],
  ['a value nested deeper than an answer', 'layout', made(doc => doc.getMap('answers').set('2.1[0]/2.1.2', { v: JSON.parse('['.repeat(40) + ']'.repeat(40)) }))],
  ['too many items', 'size', made(doc => doc.transact(() => { for (let n = 0; n <= MAX_PARTS; n++) answerText(doc, '18').insert(0, 'x') }))],
  ['too many deletes', 'size', raw({ deletes: Array.from({ length: MAX_PARTS + 1 }, () => [NOOR, 0, 1]) })],

  // Whose items
  ['items under the client id of somebody else', 'client-id', by(NOOR, doc => setText(doc, '18', 'x'))],
  ['the next items of somebody else', 'client-id', raw({ client: NOOR, clock: 11, items: [typed] })],
  ['a client id of the server', 'client', by(1, doc => setText(doc, '18', 'x'))],
  ['a client id that Yjs never takes', 'client', raw({ client: 2 ** 32, items: [typed] })],
  ['items under two client ids', 'client', () => Y.mergeUpdates([rawUpdate({ items: [typed] }), rawUpdate({ client: 90_001, items: [typed] })])],

  ['a client id without items', 'client', () => Uint8Array.of(1, 0, ...varUint(90_000), 0, 0)],
  ['a lot of client ids without items', 'client', () => Uint8Array.from([...varUint(50_000), ...Array.from({ length: 50_000 }, (_, n) => [0, ...varUint(70_000 + n), 0]).flat(), 0])],
  ['a number of items that is not there', 'undecodable', () => Uint8Array.of(1, 100, ...varUint(90_000), 0, 0)],
  ['a number of items that no update has', 'size', () => Uint8Array.of(1, ...varUint(2 ** 50), ...varUint(90_000), 0, 0)],

  // Clocks
  ['items that start past what is stored', 'ahead', raw({ clock: 5, items: [typed] })],
  ['items after a gap', 'items', () => Y.mergeUpdates([rawUpdate({ items: [typed] }), rawUpdate({ clock: 5, items: [typed] })])],
  ['items collected as garbage', 'items', raw({ items: [{ holds: content.gc(3) }] })],
  ['items of no length', 'items', raw({ items: [{ holds: content.string('') }] })],
  ['an item that stands after a later one of its own', 'items', raw({ items: [{ ...typed, origin: [90_000, 4] }] })],
  ['an item next to one that nobody has', 'ahead', raw({ items: [{ ...typed, right: [77_777, 0] }] })],
  ['an item next to one that the server never made', 'ahead', raw({ items: [{ ...typed, origin: [1, 9_999] }] })],
  ['deletes of what somebody else has yet to type', 'ahead', raw({ deletes: [[NOOR, 5, 100]] })],
  ['deletes of what the server has yet to write', 'ahead', raw({ deletes: [[1, 0, 9_999]] })],
  ['deletes of its own past its last item', 'ahead', raw({ items: [typed], deletes: [[90_000, 0, 5]] })],
  ['deletes of no length', 'deletes', raw({ deletes: [[NOOR, 11, 0]] })],

  ['a piece that is gone and was longer than an answer', 'length', raw({ items: [{ holds: content.deleted(MAX_TEXT_LENGTH + 1) }] })],
  ['a piece that is gone and has a length past what a number holds', 'length', raw({ items: [{ holds: content.deleted(2 ** 53) }] })],
  ['many of those, up to a clock that is too high', 'clock', raw({ items: Array.from({ length: 1_074 }, () => ({ holds: content.deleted(MAX_TEXT_LENGTH) })) })],
  ['items that start at a clock that is too high', 'clock', raw({ clock: 2 ** 31, items: [typed] })],
  ['an item next to one at a clock that is too high', 'clock', raw({ items: [{ ...typed, origin: [NOOR, 2 ** 31] }] })],
  ['deletes up to a clock that is too high', 'clock', raw({ deletes: [[NOOR, 2 ** 31, 1]] })],
  ['deletes of a length past what a number holds', 'clock', raw({ deletes: [[NOOR, 1, 2 ** 53]] })],

  // Numbers that come out as none
  ['a number of items', 'size', () => Uint8Array.of(1, ...varUint(NaN), ...varUint(90_000), 0, 0)],
  ['an endless number of items', 'size', () => Uint8Array.of(1, ...varUint(Infinity), ...varUint(90_000), 0, 0)],
  ['a client id', 'client', raw({ client: NaN, items: [typed] })],
  ['a clock', 'items', raw({ clock: NaN, items: [typed] })],
  ['a length', 'items', raw({ items: [{ holds: content.deleted(NaN) }] })],
  ['the clock of an own neighbour', 'clock', raw({ items: [{ ...typed, origin: [90_000, NaN] }] })],
  ['the clock of a neighbour', 'clock', raw({ items: [{ ...typed, right: [NOOR, NaN] }] })],
  ['the client id of a neighbour', 'client', raw({ items: [{ ...typed, right: [NaN, 0] }] })],
  ['the clock of a delete', 'clock', raw({ deletes: [[NOOR, NaN, 1]] })],
  ['the length of a delete', 'deletes', raw({ items: [typed], deletes: [[90_000, 0, NaN]] })],
  ['the client id of a delete', 'client', raw({ deletes: [[NaN, 0, 1]] })],

  // Content that no answer has
  ['a type where a value belongs', 'items', made(doc => doc.getMap('answers').set('2.1[0]/2.1.2', new Y.Map()))],
  ['an item inside such a type', 'items', raw({ items: [{ ...typed, inside: [NOOR, 0] }] })],
  ['a list of values in one item', 'items', raw({ items: [{ holds: content.trues(2), root: 'answers' }] })],
  ['bytes as a value', 'items', made(doc => doc.getMap('answers').set('2.1[0]/2.1.2', Uint8Array.of(1)))],
  ['a text with markup', 'items', made(doc => answerText(doc, '4').format(0, 3, { bold: true }))],
  ['a value in a text', 'layout', raw({ items: [{ holds: content.trues(1) }] })],
  ['a text in the answers', 'root', raw({ items: [{ ...typed, root: 'answers' }] })],
  ['an attribute on a text', 'root', made(doc => answerText(doc, '4').setAttribute('a', 'b'))],

  // Places that are not for a browser
  ['a piece that is gone from another root', 'root', raw({ items: [{ holds: content.deleted(3), root: 'mijn' }] })],
  ['a piece that is gone from the answers', 'root', raw({ items: [{ holds: content.deleted(3), root: 'answers' }] })],
  ['the questionnaire that goes', 'root', raw({ items: [{ holds: content.deleted(1), root: 'meta', key: 'urn' }] })],
  ['everything that the server wrote', 'root', () => rawUpdate({ deletes: [[1, 0, Y.decodeStateVector(Y.encodeStateVector(page.doc)).get(1)!]] })],
  ['another root', 'root', made(doc => doc.getMap('mijn').set('a', 1))],
  ['an address that is none', 'root', made(doc => doc.getMap('answers').set('../etc', { v: 'x' }))],
  ['the questionnaire', 'root', made(doc => doc.getMap('meta').set('urn', 'urn:nl:iama:2.0'))],
  ['the layout', 'root', made(doc => doc.getMap('meta').set('layout', 2))],
  ['the pre-scan', 'root', made(doc => doc.getMap('prescan').set('0.1', { value: 'nee' }))],

  // Questions
  ['a question of another questionnaire', 'question', made(doc => setText(doc, '1.1.1', 'x'))],
  ['a question that was there and went within one update', 'question', made(doc => doc.transact(() => { doc.getMap('answers').set('9.9', { v: 'x' }); doc.getMap('answers').delete('9.9') }))],
  ['an answer of a row outside its row', 'question', made(doc => setValue(doc, '2.1.1', 'x'))],
  ['an answer in the wrong group', 'question', made(doc => setValue(doc, '3.1[0]/2.1.1', 'x'))],
  ['a text for a short field', 'kind', made(doc => setText(doc, '2.1[0]/2.1.2', 'x'))],
  ['a value for an open text', 'kind', made(doc => setValue(doc, '18', 'x'))],
  ['a value over an open text', 'kind', made(doc => doc.transact(() => { answerText(doc, '4').delete(0, 10); doc.getMap('answers').set('4', { v: 'x' }) }))],
  ['a value under a text that has content', 'kind', made(doc => doc.getMap('answers').set('4', { v: 'Van Sam' }))],
  ['a list under it', 'kind', made(doc => doc.getMap('answers').set('4', { v: ['Van', 'Sam'] }))],
  ['an entry that is none', 'layout', made(doc => doc.getMap('answers').set('2.1[0]/2.1.2', { v: 'x', by: 'Noor' }))],
  ['a number', 'value', made(doc => setValue(doc, '2.1[0]/2.1.2', 7))],
  ['an object', 'value', made(doc => setValue(doc, '1.2[0]/1.2.1', { data: PNG, script: 'x' }))],
  ['a drawing that can hold a script', 'value', made(doc => setValue(doc, '1.2[0]/1.2.1', { data: 'data:image/svg+xml;base64,AAAA' }))],
  ['a text with a character that PostgreSQL does not take', 'value', made(doc => setText(doc, '18', 'a\0b'))],
  ['a list with that character', 'value', made(doc => setValue(doc, '2.1[0]/2.1.2', ['a', 'b\0']))],
  ['a text that is too long', 'length', made(doc => setText(doc, '18', 'x'.repeat(MAX_TEXT_LENGTH + 1)))],
  ['a text that is too long in pieces', 'length', made((doc) => { setText(doc, '18', 'x'.repeat(MAX_TEXT_LENGTH)); answerText(doc, '18').insert(5, 'y') })],
  ['a value that is too long', 'length', made(doc => setValue(doc, '2.1[0]/2.1.2', 'x'.repeat(MAX_TEXT_LENGTH + 1)))],
  ['a link to a row that is none', 'link', made(doc => doc.getMap('answers').set('6.1.1[0]/6.1', { r: 'x' }))],
  ['a link of a group that is in no other', 'link', made(doc => doc.getMap('answers').set('2.1[0]/3.1', { r: 0 }))],

  // Chapters and rows
  ['a chapter that is none', 'chapter', made(doc => setCompleted(doc, '1.1', true))],
  ['a chapter with a value of its own', 'layout', made(doc => doc.getMap('completed').set('1', 'Noor'))],
  ['a row of a group that is none', 'row', made(doc => addInstance(doc, '9.9', 0))],
  ['a row under a number that no row ever had', 'number', made(doc => addInstance(doc, '2.1', 7))],
  ['a row under the last number', 'number', made(doc => addInstance(doc, '3.1', 999_999))],
  ['a row under a number that is too long', 'root', raw({ items: [{ holds: content.trues(1), root: 'instances', key: '2.1[99999999999]' }] })],
  ['an answer under a number that no row ever had', 'number', made(doc => doc.getMap('answers').set('2.1[999999]/2.1.1', { v: 'x' }))],
  ['a text there', 'number', made(doc => answerText(doc, '5.1[999999]/5.1.1').insert(0, 'x'))],
  ['a row that follows one there', 'number', made(doc => addInstance(doc, '6.1', 7))],
  ['too many rows', 'rows', raw({ items: Array.from({ length: MAX_NEW_ROWS + 1 }, (_, n) => ({ holds: content.trues(1), root: 'instances', key: `2.1[${n}]` })) })],
  ['a row with a value of its own', 'layout', made(doc => doc.getMap('instances').set('3.1[0]', { by: 'Noor' }))],
]

describe('an update that no page of ours sends', () => {
  it.each(HOSTILE)('is refused: %s (%s)', async (_what, why, make) => {
    const before = await everything()
    const update = make()
    logged = []

    const res = await send(update)

    const isConflict = ['client-id', 'ahead'].includes(why)
    expect(res.statusCode).toBe(isConflict ? 409 : 422)
    expect(res.json()).toMatchObject({ reason: isConflict ? why : 'update-refused' })
    expect(logged).toMatchObject(isConflict ? [{ reason: why }] : [{ reason: 'update-refused', check: why }])
    expect(await everything()).toEqual(before)
  })

  it('comes with a vector that names a lot of pages, and gets an answer', async () => {
    const ids = Array.from({ length: 68_000 }, (_, n) => (n < 16_000 ? n + 1 : n + 60_000))
    const vector = Uint8Array.from([...varUint(ids.length), ...ids.flatMap(id => [...varUint(id), 1])])
    const res = await call(app, sam, assessmentId, '_sync', {
      ...positionOf(page), vector: base64(vector), update: base64(updateOf(page.doc, doc => setText(doc, '18', 'x'))),
    })
    expect(res.json()).toMatchObject({ status: 409, reason: 'ahead' })
  })

  it.each([['NaN', NaN, 1], ['Infinity', Infinity, 1], ['2 ** 100', 2 ** 100, 1], ['a clock that is none', 70_000, NaN]])(
    'comes with a vector that names a page that cannot be: %s', async (_what, id, clock) => {
      const vector = base64(Uint8Array.from([1, ...varUint(id), ...varUint(clock)]))
      const update = base64(updateOf(page.doc, doc => setText(doc, '18', 'x')))
      expect((await call(app, sam, assessmentId, '_sync', { ...positionOf(page), vector, update })).statusCode).toBe(200)
      expect((await call(app, sam, assessmentId, '_sync', { ...positionOf(page), vector })).statusCode).toBe(200)
    })

  it('and is taken when it only looks like one', async () => {
    const update = rawUpdate({ items: [
      { holds: content.trues(1), root: 'instances', key: '16.1[0]' },
      { holds: content.deleted(3), root: 't:18' },
      { ...typed, origin: [90_000, 3] },
    ], deletes: [[90_000, 1, 3], [NOOR, 0, 1]] })
    expect((await send(update)).statusCode).toBe(200)
  })
})
