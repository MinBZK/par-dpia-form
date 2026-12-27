// What people type, over real websockets: who gets it, what is stored of it and
// in whose name, and what one person can do to the text of another. Real
// tokens, the real Hocuspocus provider and the test database.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { HocuspocusProvider } from '@hocuspocus/provider'
import { and, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import WebSocket from 'ws'
import * as Y from 'yjs'
import { addInstance, answerText, LAYOUT_VERSION, readAnswer, removeInstance, setText, setValue } from '@overheid-assessment/sync'
import { buildApp, type BuildAppOptions } from '../src/app.js'
import { db } from '../src/db/connection.js'
import { assessmentDocuments, assessmentEdits, projectMembers } from '../src/db/schema.js'
import { LIVE_PATH } from '../src/live/liveServer.js'
import { maxUpdateBytes } from '../src/live/road.js'
import type { ProjectRole } from '../src/middleware/projectAccess.js'
import { base64, bytesOf, call, open, positionOf, replicaOf, updateOf, type Replica } from './helpers/documentClient.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from './helpers/fixtures.js'
import { answer, headersFor, put, stateOf, storedAssessment, storedDocument } from './helpers/savesClient.js'
import { getJwks } from './helpers/testContext.js'
import { truncateAll } from './helpers/testDb.js'

const STATE = stateOf({
  '1.1': answer('Een systeem'),
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 1, '2.1.1': answer('Naam') }],
})

interface Answer {
  type: 'stored' | 'refused'
  n: number
  reason?: string
  dropped?: string[]
}

/** A page that is open: the document as it holds it, on a real connection. */
interface Tab extends Replica {
  user: SeededUser
  provider: HocuspocusProvider
  /** Everything that came in but the heartbeat, in order. */
  signals: { type: string; [field: string]: unknown }[]
  closes: { code: number; reason: string }[]
  /** Sends what this changes, and gives back the number of the message. */
  write: (change: (doc: Y.Doc) => void) => number
  send: (update: Uint8Array, more?: Record<string, unknown>) => number
  answers: () => Answer[]
  answerTo: (n: number) => Promise<Answer>
  of: (type: string) => Record<string, unknown>[]
}

let sam: SeededUser
let noor: SeededUser
let projectId: string
let assessmentId: string
let log: { level: number; msg: string; [field: string]: unknown }[]
const apps: FastifyInstance[] = []
const tabs: Tab[] = []
const cleanUps: (() => Promise<unknown>)[] = []

const ORIGIN = 'http://localhost:5174'
const addressOf = (app: FastifyInstance) => `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}${LIVE_PATH}`
const eventually = <T>(assertion: () => T | Promise<T>, timeout = 5000) => vi.waitFor(assertion, { timeout, interval: 5 })
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const textIn = ({ doc }: Pick<Replica, 'doc'>, address: string) => answerText(doc, address).toString()
const liveLog = () => log.filter(({ msg }) => msg.startsWith('Live: ') && msg !== 'Live: connection closed')
const storedText = async (address: string, id = assessmentId) => {
  const held = (await storedAssessment(id)).cachedState.answers[address] as { value: unknown } | undefined
  return held?.value
}

async function start(live: BuildAppOptions['live'] = {}, options: Partial<BuildAppOptions> = {}) {
  const app = await buildApp({
    logger: { level: 'info', stream: { write: (line: string) => { log.push(JSON.parse(line)) } } },
    documentsEnabled: true,
    documentLeads: true,
    ...options,
    live: { enabled: true, closeGraceMs: 200, storeIntervalMs: 100, ...live },
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  apps.push(app)
  return app
}

async function connect(app: FastifyInstance, user: SeededUser, { id = assessmentId, page }: { id?: string; page?: Replica } = {}): Promise<Tab> {
  let replica = page
  if (!replica) {
    const res = await open(app, user, id)
    expect(res.statusCode).toBe(200)
    replica = replicaOf(res.json())
  }
  const signals: Tab['signals'] = []
  const closes: Tab['closes'] = []
  class TabSocket extends WebSocket {
    constructor(address: string) {
      super(address, { origin: ORIGIN })
      this.on('close', (code, reason) => closes.push({ code, reason: reason.toString() }))
    }
  }
  const token = (await headersFor(user)).authorization.slice('Bearer '.length)
  const { doc } = replica
  const provider = new HocuspocusProvider({
    url: addressOf(app),
    name: id,
    token,
    WebSocketPolyfill: TabSocket,
    delay: 600_000,
    minDelay: 0,
    awareness: null,
    onStateless({ payload }) {
      const signal = JSON.parse(payload)
      if (signal.type === 'heartbeat') return
      signals.push(signal)
      if (signal.type === 'update' && signal.lineage === replica.lineage) Y.applyUpdate(doc, bytesOf(signal.update))
    },
  })
  let sent = 0
  const send: Tab['send'] = (update, more = {}) => {
    const n = ++sent
    provider.sendStateless(JSON.stringify({ type: 'write', n, lineage: replica.lineage, layout: LAYOUT_VERSION, update: base64(update), ...more }))
    return n
  }
  const answers = () => signals.filter(({ type }) => type === 'stored' || type === 'refused') as unknown as Answer[]
  const tab: Tab = {
    ...replica, user, provider, signals, closes, send, answers,
    write: change => send(updateOf(doc, change)),
    of: type => signals.filter(signal => signal.type === type),
    answerTo: n => eventually(() => {
      const found = answers().find(given => given.n === n)
      if (!found) throw new Error(`no answer to ${n}`)
      return found
    }),
  }
  tabs.push(tab)
  await eventually(() => expect(signals[0]).toMatchObject({ type: 'session' }))
  return tab
}

/** Someone else holds the assessment, so nothing of it can be stored until this is called. */
async function holdAssessment(work = async (_tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => {}, id = assessmentId) {
  let release!: () => void
  const released = new Promise<void>((resolve) => { release = resolve })
  let holder!: Promise<void>
  await new Promise<void>((locked, failed) => {
    holder = db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from assessment_instances where id = ${id} for update`)
      await work(tx)
      locked()
      await released
    })
    holder.catch(failed)
  })
  const letGo = async () => { release(); await holder }
  cleanUps.push(letGo)
  return letGo
}

/** The next transaction does its work, and `after` is what happens to the answer. */
function onNextCommit(after: () => Promise<unknown>) {
  const transaction = db.transaction.bind(db)
  const spy = vi.spyOn(db, 'transaction').mockImplementationOnce((async (...args: Parameters<typeof transaction>) => {
    const result = await transaction(...args)
    await after()
    return result
  }) as typeof db.transaction)
  cleanUps.push(async () => { spy.mockRestore() })
}

const loseNextAnswer = () => onNextCommit(() => Promise.reject(new Error('CONNECTION_CLOSED')))

const setRole = (user: SeededUser, role: ProjectRole) => db
  .update(projectMembers).set({ role })
  .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)))

async function person(displayName: string, role: ProjectRole = 'editor') {
  const user = await createUser({ displayName })
  await addMember(projectId, user.id, role)
  return user
}

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  log = []
  sam = await createUser({ displayName: 'Sam' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
  noor = await person('Noor')
  assessmentId = (await createAssessment(projectId, sam.id, { cachedState: STATE })).id
})

afterEach(async () => {
  for (const { provider } of tabs.splice(0)) provider.destroy()
  await Promise.all(cleanUps.splice(0).map(cleanUp => cleanUp()))
  await Promise.all(apps.splice(0).map(app => app.close()))
  // Nothing of what anybody typed, and not who it was.
  const written = JSON.stringify(log.filter(({ msg }) => msg.startsWith('Live: ')))
  for (const secret of ['geheim', sam.id, noor.id, assessmentId, sam.email]) expect(written).not.toContain(secret)
})

afterAll(async () => { await getJwks().close() })

describe('what someone types', () => {
  it('is with everyone else on the assessment before it is stored, whatever their role', async () => {
    const app = await start()
    const reader = await person('Lezer', 'viewer')
    const [a, b, own, r] = await Promise.all([sam, noor, sam, reader].map(user => connect(app, user)))
    const elsewhere = (await createAssessment(projectId, sam.id, { cachedState: STATE })).id
    const other = await connect(app, noor, { id: elsewhere })
    const stranger = new WebSocket(addressOf(app), { origin: ORIGIN })
    const received: unknown[] = []
    stranger.on('message', data => received.push(data))
    cleanUps.push(async () => stranger.terminate())
    await once(stranger, 'open')
    await b.answerTo(b.write(doc => setText(doc, '0', 'Eerst')))
    await eventually(() => { for (const tab of [a, b, own, r]) expect(tab.of('changed')).toEqual([{ type: 'changed', revision: 2, seq: 1 }]) })
    const letGo = await holdAssessment()

    const n = a.write(doc => setText(doc, '4', 'Wij leggen vast'))

    await eventually(() => { for (const tab of [b, own, r]) expect(textIn(tab, '4')).toBe('Wij leggen vast') })
    expect(a.answers()).toEqual([])
    await letGo()
    expect(await a.answerTo(n)).toEqual({ type: 'stored', n })
    expect(await storedText('4')).toBe('Wij leggen vast')
    expect(await storedDocument(assessmentId)).toMatchObject({ isUpToDate: true, seq: 2 })
    const edits = await db.select().from(assessmentEdits).where(eq(assessmentEdits.editedBy, sam.id))
    expect(edits).toMatchObject([{ editedBy: sam.id, newValue: { value: 'Wij leggen vast' } }])
    for (const tab of [a, b, own, r]) {
      await eventually(() => expect(tab.of('changed').slice(1)).toEqual([{ type: 'changed', revision: 3, seq: 2, relayed: true }]))
      expect(tab.of('again')).toEqual([])
    }
    expect(a.of('update')).toHaveLength(1)
    expect(other.signals).toHaveLength(1)
    expect(received).toEqual([])
    expect(liveLog()).toEqual([])
  })

  it('is all there is to know for who heard it, unless something else was stored in between', async () => {
    const [app, elsewhere] = [await start(), await start()]
    const [a, b, far] = [await connect(app, sam), await connect(app, noor), await connect(elsewhere, noor)]
    const isRelayed = async (revision: number) => {
      await eventually(() => { for (const tab of [a, b]) expect(tab.of('changed').at(-1)).toMatchObject({ revision }) })
      return [a, b].map(tab => tab.of('changed').at(-1)!.relayed)
    }
    // Between opening the document and connecting, a tab can have missed something.
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    expect(await isRelayed(2)).toEqual([undefined, undefined])
    await a.answerTo(a.write(doc => answerText(doc, '4').insert(3, ' twee')))
    expect(await isRelayed(3)).toEqual([true, true])

    await far.answerTo(far.write(doc => setText(doc, '18', 'Van de andere server')))
    await a.answerTo(a.write(doc => answerText(doc, '4').insert(8, ' drie')))
    expect(await isRelayed(5)).toEqual([undefined, undefined])
    expect(textIn(b, '18')).toBe('')
    await b.answerTo(b.write(doc => setText(doc, '0', 'Verder')))
    expect(await isRelayed(6)).toEqual([true, true])

    const update = updateOf(replicaCopy(a).doc, doc => setValue(doc, '2.1[0]/2.1.1', 'Per verzoek'))
    expect((await call(app, sam, assessmentId, '_sync', { ...positionOf(a), update: base64(update) })).statusCode).toBe(200)
    await a.answerTo(a.write(doc => answerText(doc, '4').insert(0, 'x')))
    expect(await isRelayed(8)).toEqual([undefined, undefined])
  })

  it('of two people in one text comes out the same for both and in the database, in the name of each', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', '[]')))
    await eventually(() => expect(textIn(b, '4')).toBe('[]'))

    for (let n = 0; n < 30; n++) {
      a.write(doc => answerText(doc, '4').insert(1, 'a'))
      b.write(doc => answerText(doc, '4').insert(answerText(doc, '4').length, 'b'))
      await sleep(10)
    }

    await eventually(async () => {
      expect(a.answers()).toHaveLength(31)
      expect(b.answers()).toHaveLength(30)
      expect(textIn(a, '4')).toBe(`[${'a'.repeat(30)}]${'b'.repeat(30)}`)
      expect(textIn(b, '4')).toBe(textIn(a, '4'))
      expect(await storedText('4')).toBe(textIn(a, '4'))
    })
    expect([...a.answers(), ...b.answers()].every(({ type }) => type === 'stored')).toBe(true)
    const versions = await app.inject({ url: `/api/v1/assessments/${assessmentId}/versions`, headers: await headersFor(sam) })
    expect(versions.json()[0].authorNames.sort()).toEqual(['Noor', 'Sam'])
  })

  it('of twenty people at typing speed is stored, all of it', async () => {
    const app = await start({ storeIntervalMs: 1000 })
    const people = await Promise.all(Array.from({ length: 20 }, (_, n) => person(`Persoon ${n}`)))
    const typing = await Promise.all(people.map(user => connect(app, user)))
    await typing[0].answerTo(typing[0].write(doc => setText(doc, '4', '-')))
    await eventually(() => { for (const tab of typing) expect(textIn(tab, '4')).toBe('-') })

    for (let n = 0; n < 15; n++) {
      for (const tab of typing) tab.write(doc => answerText(doc, '4').insert(0, 'x'))
      await sleep(100)
    }

    await eventually(() => {
      for (const [n, tab] of typing.entries()) expect(tab.answers()).toHaveLength(n === 0 ? 16 : 15)
    })
    expect(typing.flatMap(tab => tab.answers()).every(({ type }) => type === 'stored')).toBe(true)
    expect(typing.flatMap(({ closes }) => closes)).toEqual([])
    expect(await storedText('4')).toBe(`${'x'.repeat(300)}-`)
  }, 20_000)

  it('is stored in what is left of a large message', async () => {
    const app = await start()
    const tab = await connect(app, sam)
    const [{ road }] = tab.of('session') as [{ road: { maxBytes: number } }]
    expect(road).toEqual({ maxBytes: 48_768 })
    const sizeWith = (length: number) => updateOf(replicaCopy(tab).doc, doc => setText(doc, '4', 'x'.repeat(length))).length
    const length = road.maxBytes - (sizeWith(40_000) - 40_000)
    const update = updateOf(tab.doc, doc => setText(doc, '4', 'x'.repeat(length)))
    expect(update).toHaveLength(road.maxBytes)

    expect(await tab.answerTo(tab.send(update))).toMatchObject({ type: 'stored' })
    expect(await storedText('4')).toHaveLength(length)
  })

  it('has a size for the client that fits the message size of the server', () => {
    expect([64 * 1024, 1024, 512, 100, 1024 * 1024].map(maxUpdateBytes)).toEqual([48_768, 384, 0, 0, 65_536])
  })

  it('does not go back to the page it came from, also not over its next connection', async () => {
    const app = await start()
    const page = await connect(app, sam)
    await page.answerTo(page.write(doc => setText(doc, '4', 'Een')))
    const next = await connect(app, sam, { page })
    await next.answerTo(next.write(doc => answerText(doc, '4').insert(3, ' twee')))
    await page.answerTo(page.write(doc => answerText(doc, '4').insert(8, ' drie')))
    expect(await storedText('4')).toBe('Een twee drie')
    expect([...page.of('update'), ...next.of('update')]).toEqual([])
  })

  it('is news for who came in after it was handed on', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await b.answerTo(b.write(doc => setText(doc, '0', 'Van Noor')))
    const letGo = await holdAssessment()
    a.write(doc => setText(doc, '4', 'Eerder'))
    a.send(updateOf(replicaCopy(a).doc, doc => setText(doc, '9.9', 'x')))
    await eventually(() => expect(b.of('update')).toHaveLength(2))
    expect(textIn(b, '4')).toBe('Eerder')
    const page = replicaOf({ lineage: a.lineage, seq: 0, state: base64(Y.encodeStateAsUpdate(new Y.Doc())) })
    const late = await connect(app, noor, { page })
    await letGo()

    await eventually(() => {
      expect(late.of('changed')).toEqual([{ type: 'changed', revision: 3, seq: 2 }])
      expect(b.of('changed').at(-1)).toEqual({ type: 'changed', revision: 3, seq: 2, relayed: true })
    })
    // The server does not know whether the page heard what is refused before it connected.
    for (const tab of [b, late]) await eventually(() => expect(tab.of('again')).toHaveLength(1))
    expect(late.of('update')).toEqual([])
  })

  it('stays news for who came in while it waited behind something else', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    const page = replicaOf((await open(app, noor, assessmentId)).json())
    const letGo = await holdAssessment()
    await sleep(150)
    a.write(doc => answerText(doc, '4').insert(3, ' twee'))
    await eventually(() => expect(b.of('update')).toHaveLength(2))
    a.write(doc => answerText(doc, '4').insert(8, ' drie'))
    await eventually(() => expect(b.of('update')).toHaveLength(3))
    const late = await connect(app, noor, { page })
    await letGo()
    await eventually(() => {
      expect(late.of('changed')).toEqual([{ type: 'changed', revision: 3, seq: 2 }, { type: 'changed', revision: 4, seq: 3 }])
      expect(b.of('changed').at(-1)).toEqual({ type: 'changed', revision: 4, seq: 3, relayed: true })
    })
  })

  it('in a row that a colleague removed goes again, and everyone is told to look', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    const update = updateOf(b.doc, doc => setValue(doc, '2.1[1]/2.1.1', 'Achternaam'))
    await a.answerTo(a.write(doc => removeInstance(doc, '2.1', 1)))
    const n = b.send(update)
    expect(await b.answerTo(n)).toEqual({ type: 'stored', n, dropped: ['2.1[1]/2.1.1'] })
    await eventually(() => { for (const tab of [a, b]) expect(tab.of('changed').at(-1)).not.toHaveProperty('relayed') })
  })

  it('is stored in the turn of a request that builds on it', async () => {
    const app = await start({ storeIntervalMs: 60_000, giveUpMs: 120_000 })
    const tab = await connect(app, sam)
    await tab.answerTo(tab.write(doc => setText(doc, '4', 'Een')))
    const waits = tab.write(doc => answerText(doc, '4').insert(3, ' twee'))
    const update = updateOf(tab.doc, doc => answerText(doc, '4').insert(8, ' drie'))

    const res = await call(app, sam, assessmentId.toUpperCase(), '_sync', { ...positionOf(tab), update: base64(update) })

    expect(res.statusCode).toBe(200)
    expect(await tab.answerTo(waits)).toMatchObject({ type: 'stored' })
    expect(await storedText('4')).toBe('Een twee drie')
  })
})

/** Another page with the same document, so that this one does not get what it holds. */
function replicaCopy({ doc, lineage, seq }: Replica): Replica {
  return replicaOf({ lineage, seq, state: base64(Y.encodeStateAsUpdate(doc)) })
}

describe('a change that leaves the answers as they were', () => {
  const FIELD = '2.1[0]/2.1.1'
  const storedField = async () => ((await storedAssessment(assessmentId)).cachedState.answers['2.1'] as Record<string, unknown>[])[0]['2.1.1']
  const thereAndBack = (doc: Y.Doc) => { setValue(doc, FIELD, 'Anders'); setValue(doc, FIELD, 'E-mailadres') }

  /** Fetches as a page does that hears of a later `seq` than it has, or for what it did not get. */
  async function catchUp(tab: Tab): Promise<void> {
    const last = tab.of('changed').at(-1)
    if (last === undefined || last.relayed === true || (last.seq as number) <= tab.seq) return
    const { update, seq } = (await call(apps[0], tab.user, assessmentId, '_sync', positionOf(tab))).json()
    Y.applyUpdate(tab.doc, bytesOf(update))
    tab.seq = seq
  }

  const ORDERS: [which: string, samsId: number, noorsId: number][] = [['lower', 5_000_000, 6_000_000], ['higher', 6_000_000, 5_000_000]]

  it.each(ORDERS)('by request is heard, so an answer after it stays: that of the %s client id', async (_which, samsId, noorsId) => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    a.doc.clientID = samsId
    b.doc.clientID = noorsId
    const update = base64(updateOf(b.doc, thereAndBack))
    expect((await call(app, noor, assessmentId, '_sync', { ...positionOf(b), update })).statusCode).toBe(200)

    // The next answer is one that everybody hears.
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    await eventually(() => expect(a.of('changed')).toHaveLength(2))
    expect(a.of('changed')).toEqual([{ type: 'changed', revision: 1, seq: 1 }, { type: 'changed', revision: 2, seq: 2 }])
    await catchUp(a)
    await a.answerTo(a.write(doc => setValue(doc, FIELD, 'Van Sam')))

    expect(await storedField()).toMatchObject({ value: 'Van Sam' })
    await eventually(() => { for (const { doc } of [a, b]) expect(readAnswer(doc, FIELD)).toMatchObject({ value: 'Van Sam' }) })
  })

  it.each(ORDERS)('over a connection is heard by who came in after it was handed on: the answer of the %s client id stays', async (_which, samsId, noorsId) => {
    const app = await start()
    const b = await connect(app, noor)
    b.doc.clientID = noorsId
    const page = replicaOf((await open(app, sam, assessmentId)).json())
    page.doc.clientID = samsId
    const letGo = await holdAssessment()
    const n = b.write(thereAndBack)
    await sleep(50)
    const late = await connect(app, sam, { page })
    await letGo()
    await b.answerTo(n)

    await eventually(() => expect(late.of('changed')).toEqual([{ type: 'changed', revision: 1, seq: 1 }]))
    expect(late.of('update')).toEqual([])
    await catchUp(late)
    await late.answerTo(late.write(doc => setValue(doc, FIELD, 'Van Sam')))

    expect(await storedField()).toMatchObject({ value: 'Van Sam' })
    await eventually(() => expect(readAnswer(b.doc, FIELD)).toMatchObject({ value: 'Van Sam' }))
  })

  it('is all there is to know for who heard it, and a message that comes again says nothing', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    const update = updateOf(a.doc, thereAndBack)
    await a.answerTo(a.send(update))
    const last = { type: 'changed', revision: 2, seq: 2, relayed: true }
    await eventually(() => { for (const tab of [a, b]) expect(tab.of('changed').at(-1)).toEqual(last) })

    await a.answerTo(a.send(update))
    await sleep(50)
    for (const tab of [a, b]) expect(tab.of('changed')).toHaveLength(2)
    expect((await storedDocument(assessmentId))!.seq).toBe(2)
  })

  it('is not all there is to know when the server changed something along with it', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await a.answerTo(a.write(doc => removeInstance(doc, '2.1', 1)))
    // A page does not bring back a row by itself.
    const n = a.write(doc => addInstance(doc, '2.1', 1))
    expect(await a.answerTo(n)).toEqual({ type: 'stored', n })
    await eventually(() => { for (const tab of [a, b]) expect(tab.of('changed').at(-1)).toEqual({ type: 'changed', revision: 2, seq: 2 }) })
    expect(b.doc.getMap('instances').has('2.1[1]')).toBe(true)
    await catchUp(b)
    expect(b.doc.getMap('instances').has('2.1[1]')).toBe(false)
  })
})

describe('a message that is refused', () => {
  const wrong = (tab: Tab) => updateOf(replicaCopy(tab).doc, doc => setText(doc, '9.9', 'geheim'))

  it.each<[reason: string, isHandedOn: boolean, send: (tab: Tab, colleague: Tab) => number]>([
    ['update-refused', true, tab => tab.send(wrong(tab))],
    ['update-refused', false, tab => tab.send(Uint8Array.of(1, 2, 3))],
    ['update-refused', false, (tab) => {
      const { doc } = replicaCopy(tab)
      const [one, , three] = ['een', ' twee', ' drie'].map(text => updateOf(doc, d => answerText(d, '4').insert(answerText(d, '4').length, text)))
      return tab.send(Y.mergeUpdates([one, three]))
    }],
    ['lineage', true, tab => tab.send(updateOf(replicaCopy(tab).doc, doc => setText(doc, '4', 'x')), { lineage: 'verzonnen.1' })],
    ['reload', false, tab => tab.send(updateOf(replicaCopy(tab).doc, doc => setText(doc, '4', 'x')), { layout: 2 })],
    ['ahead', true, (tab) => {
      const { doc } = replicaCopy(tab)
      updateOf(doc, d => setText(d, '4', 'nooit verstuurd'))
      return tab.send(updateOf(doc, d => answerText(d, '4').insert(0, 'x')))
    }],
    ['client-id', false, (tab, colleague) => {
      const { doc } = replicaCopy(tab)
      doc.clientID = colleague.doc.clientID
      return tab.send(updateOf(doc, d => setText(d, '18', 'x')))
    }],
  ])('with "%s" (handed on: %s) is told to the sender, and taken back from who heard it', async (reason, isHandedOn, send) => {
    const app = await start()
    const [tab, colleague] = [await connect(app, sam), await connect(app, noor)]
    await colleague.answerTo(colleague.write(doc => setText(doc, '0', 'Van Noor')))
    const before = await storedAssessment(assessmentId)

    const n = send(tab, colleague)

    expect(await tab.answerTo(n)).toEqual({ type: 'refused', n, reason })
    // It goes on: what comes next is stored.
    await colleague.answerTo(colleague.write(doc => setText(doc, '18', 'Erna')))
    expect(colleague.of('update')).toHaveLength(isHandedOn ? 1 : 0)
    // After "ahead" the page sends it again. A tab that heard it looks itself whether it is stored.
    expect(colleague.of('again')).toHaveLength(isHandedOn && reason !== 'ahead' ? 1 : 0)
    expect(tab.of('again')).toEqual([])
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(before.currentVersion + 1)
    expect([...tab.closes, ...colleague.closes]).toEqual([])
  })

  it('with "document-unavailable" when no document can hold what is stored', async () => {
    const app = await start()
    const [tab, colleague] = [await connect(app, sam), await connect(app, noor)]
    await db.execute(sql`update assessment_instances set cached_state = '{}'::jsonb`)
    const n = tab.write(doc => setText(doc, '4', 'x'))
    expect(await tab.answerTo(n)).toEqual({ type: 'refused', n, reason: 'document-unavailable' })
    await eventually(() => expect(colleague.of('again')).toHaveLength(1))
  })

  it('with "client-id" when a colleague uses the id for something that is not stored yet', async () => {
    const app = await start()
    const [tab, colleague] = [await connect(app, sam), await connect(app, noor)]
    const letGo = await holdAssessment()
    colleague.write(doc => setText(doc, '18', 'Van Noor'))
    await eventually(() => expect(textIn(tab, '18')).toBe('Van Noor'))
    const { doc } = replicaCopy(tab)
    doc.clientID = colleague.doc.clientID
    const n = tab.send(updateOf(doc, d => setText(d, '4', 'x')))
    expect(await tab.answerTo(n)).toEqual({ type: 'refused', n, reason: 'client-id' })
    await letGo()
    expect(await colleague.answerTo(1)).toMatchObject({ type: 'stored' })
  })

  it('with "update-refused" for a page with more ids in a minute than anyone needs', async () => {
    const app = await start()
    const tab = await connect(app, sam)
    const updates = Array.from({ length: 61 }, () => updateOf(replicaCopy(tab).doc, doc => answerText(doc, '4').insert(0, 'x')))
    for (const update of updates.slice(0, 40)) tab.send(update)
    await tab.answerTo(40)
    for (const update of updates.slice(40)) tab.send(update)
    expect(await tab.answerTo(60)).toMatchObject({ type: 'stored' })
    expect(await tab.answerTo(61)).toEqual({ type: 'refused', n: 61, reason: 'update-refused' })
    // An update that only deletes is under no id.
    const n = tab.send(updateOf(replicaCopy(tab).doc, doc => answerText(doc, '1.1').delete(0, 1)))
    expect(await tab.answerTo(n)).toMatchObject({ type: 'stored' })
  })

  it.each([
    ['is no JSON', '{'],
    ['is no object', 'null', true],
    ['is something else', '{"type":"changed","revision":99}', true],
    ['has no number', '{"type":"write","lineage":"a","layout":1,"update":""}'],
    ['has a number that is none', '{"type":"write","n":1.5,"lineage":"a","layout":1,"update":""}'],
    ['has no layout', '{"type":"write","n":1,"lineage":"a","update":""}'],
    ['has a long lineage', `{"type":"write","n":1,"lineage":"${'a'.repeat(65)}","layout":1,"update":""}`],
    ['is no base64', '{"type":"write","n":1,"lineage":"a","layout":1,"update":"%%"}'],
    ['has no update', '{"type":"write","n":1,"lineage":"a","layout":1}'],
  ])('because it %s closes the connection, or is no message for the road', async (_what, payload, isIgnored = false) => {
    const app = await start()
    const [tab, colleague] = [await connect(app, sam), await connect(app, noor)]
    tab.provider.sendStateless(payload)
    if (isIgnored) expect(await tab.answerTo(tab.write(doc => setText(doc, '4', 'x')))).toMatchObject({ type: 'stored' })
    else await eventually(() => expect(tab.closes).toEqual([{ code: 1008, reason: 'Ongeldig bericht' }]))
    expect(colleague.of('changed')).toHaveLength(isIgnored ? 1 : 0)
  })

  it('because it holds no text at all closes the connection', async () => {
    const app = await start()
    const tab = await connect(app, sam)
    const name = Buffer.from(assessmentId)
    const socket = (tab.provider.configuration.websocketProvider as unknown as { webSocket: WebSocket }).webSocket
    socket.send(Buffer.from([name.length, ...name, 5, 200]))
    await eventually(() => expect(tab.closes).toEqual([{ code: 1008, reason: 'Ongeldig bericht' }]))
  })
})

describe('the answers come in the order of the messages', () => {
  // A deletion builds on nothing of a colleague, so it can be stored before text that does.
  it.each(['dropped', 'refused'])('when one that waited for a colleague is %s after a later one was stored', async (how) => {
    const [app, elsewhere] = [await start({ storeIntervalMs: 600 }), await start()]
    const [a, b, far] = [await connect(app, sam), await connect(app, noor), await connect(elsewhere, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    a.write(doc => setText(doc, '0', 'Van Sam'))
    await eventually(() => expect(textIn(b, '0')).toBe('Van Sam'))
    b.write((doc) => {
      setValue(doc, '2.1[1]/2.1.1', 'Van Noor')
      if (how === 'refused') setText(doc, '9.9', 'x')
    })
    await eventually(() => expect(a.of('update')).toHaveLength(1))
    a.write(doc => setValue(doc, '2.1[1]/2.1.1', 'Achternaam'))
    a.write(doc => answerText(doc, '1.1').delete(0, 1))
    if (how === 'dropped') await far.answerTo(far.write(doc => removeInstance(doc, '2.1', 1)))

    await eventually(() => expect(a.answers()).toHaveLength(4))
    expect(a.answers()).toEqual([
      { type: 'stored', n: 1 },
      { type: 'stored', n: 2 },
      how === 'dropped' ? { type: 'stored', n: 3, dropped: ['2.1[1]/2.1.1'] } : { type: 'refused', n: 3, reason: 'ahead' },
      { type: 'stored', n: 4 },
    ])
    expect(await storedText('1.1')).toBe('en systeem')
  })

  it.each<[reason: string, send: (tab: Tab, colleague: Tab) => number]>([
    ['forbidden', tab => tab.write(doc => setText(doc, '18', 'x'))],
    ['reload', tab => tab.send(updateOf(tab.doc, doc => setText(doc, '18', 'x')), { layout: 2 })],
    ['update-refused', tab => tab.send(Uint8Array.of(1, 2, 3))],
    ['client-id', (tab, colleague) => {
      const { doc } = replicaCopy(tab)
      doc.clientID = colleague.doc.clientID
      return tab.send(updateOf(doc, d => setText(d, '18', 'x')))
    }],
  ])('when one is refused with "%s" while text from before it still waits', async (reason, send) => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await b.answerTo(b.write(doc => setText(doc, '0', 'Van Noor')))
    const letGo = await holdAssessment()
    const waits = a.write(doc => setText(doc, '4', 'Een'))
    await eventually(() => expect(textIn(b, '4')).toBe('Een'))
    if (reason === 'forbidden') {
      await setRole(sam, 'viewer')
      app.live.memberChanged(projectId, sam.id)
      await eventually(() => expect(a.of('session').at(-1)).toMatchObject({ role: 'viewer' }))
    }
    const n = send(a, b)
    await sleep(150)
    expect(a.answers()).toEqual([])
    await letGo()

    expect(await a.answerTo(n)).toEqual({ type: 'refused', n, reason })
    expect(a.answers()).toEqual([
      reason === 'forbidden' ? { type: 'refused', n: waits, reason } : { type: 'stored', n: waits },
      { type: 'refused', n, reason },
    ])
  })

  it('and end with the one that was given up, also when a later one was still being checked', async () => {
    const app = await start({ giveUpMs: 700 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    const letGo = await holdAssessment()
    const other = replicaCopy(a).doc
    a.write(doc => setText(doc, '4', 'Een'))
    await eventually(() => expect(textIn(b, '4')).toBe('Een'))
    const letGoIds = await holdAssessment(async (tx) => {
      await tx.execute(sql`lock table assessment_document_clients in access exclusive mode`)
    }, (await createAssessment(projectId, sam.id, { cachedState: STATE })).id)
    await sleep(300)
    // Under another id, so its owner has to be looked up.
    a.send(updateOf(other, doc => setText(doc, '18', 'x')))
    await eventually(() => expect(a.closes).toEqual([{ code: 1013, reason: 'Niet op tijd opgeslagen' }]))
    await letGoIds()
    await letGo()
    await sleep(200)
    expect(a.answers()).toEqual([])
    expect(b.of('update')).toHaveLength(1)
    expect(await storedText('18')).toBeUndefined()
  })
})

describe('who may write', () => {
  it('is not a reader', async () => {
    const app = await start()
    const [r, colleague] = [await connect(app, await person('Lezer', 'viewer')), await connect(app, noor)]
    const n = r.write(doc => setText(doc, '4', 'x'))
    expect(await r.answerTo(n)).toEqual({ type: 'refused', n, reason: 'forbidden' })
    expect(colleague.signals).toHaveLength(1)
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)
  })

  it('is asked again when it is stored: a role lowered on another server passes on nothing after that', async () => {
    const app = await start()
    const [a, b, c] = [await connect(app, sam), await connect(app, noor), await connect(app, sam)]
    await setRole(noor, 'viewer')
    const mine = a.write(doc => setText(doc, '18', 'Van Sam'))
    const hers = b.write(doc => setText(doc, '4', 'x'))

    expect(await b.answerTo(hers)).toEqual({ type: 'refused', n: hers, reason: 'forbidden' })
    expect(await a.answerTo(mine)).toMatchObject({ type: 'stored' })
    await eventually(() => {
      for (const tab of [a, c]) expect(tab.of('again')).toHaveLength(1)
      expect(b.of('session').at(-1)).toMatchObject({ role: 'viewer' })
    })
    const heard = c.of('update').length
    const next = b.write(doc => setText(doc, '4', 'y'))
    expect(await b.answerTo(next)).toMatchObject({ reason: 'forbidden' })
    await a.answerTo(a.write(doc => setText(doc, '0', 'Nog een')))
    await eventually(() => expect(c.of('update')).toHaveLength(heard + 1))
    expect((await storedAssessment(assessmentId)).cachedState.answers).not.toHaveProperty('4')
  })

  it('is asked once the assessment is free: a role lowered while the text waits for it stores nothing', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    const letGo = await holdAssessment()
    const [hers, mine] = [b.write(doc => setText(doc, '4', 'x')), a.write(doc => setText(doc, '18', 'Van Sam'))]
    await eventually(async () => {
      const [{ waiting }] = await db.execute<{ waiting: number }>(sql`
        select count(*)::int as waiting from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`)
      expect(waiting).toBe(1)
    })
    await setRole(noor, 'viewer')
    await letGo()

    expect(await b.answerTo(hers)).toEqual({ type: 'refused', n: hers, reason: 'forbidden' })
    expect(await a.answerTo(mine)).toMatchObject({ type: 'stored' })
    await eventually(() => {
      expect(a.of('again')).toHaveLength(1)
      expect(b.of('session').at(-1)).toMatchObject({ role: 'viewer' })
    })
    expect(await storedText('4')).toBeUndefined()
  })

  it('and who may read is asked then too: someone who was removed on another server hears no more', async () => {
    const app = await start()
    const reader = await person('Lezer', 'viewer')
    const [a, r] = [await connect(app, sam), await connect(app, reader)]
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    await db.delete(projectMembers).where(eq(projectMembers.userId, reader.id))
    await a.answerTo(a.write(doc => answerText(doc, '4').insert(3, ' twee')))
    await eventually(() => expect(r.closes).toEqual([{ code: 4403, reason: 'Toegang ingetrokken' }]))
    await a.answerTo(a.write(doc => answerText(doc, '4').insert(8, ' drie')))
    expect(textIn(r, '4')).toBe('Een twee')
    expect(a.closes).toEqual([])
  })

  it('changes at once on the server where the role is lowered, and what waits is judged then', async () => {
    const app = await start({ storeIntervalMs: 500 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await b.answerTo(b.write(doc => setText(doc, '4', 'Mocht nog')))
    const waits = b.write(doc => answerText(doc, '4').insert(0, 'x'))
    const res = await app.inject({
      method: 'PUT', url: `/api/v1/projects/${projectId}/members/${noor.id}`, headers: await headersFor(sam), payload: { role: 'viewer' },
    })
    expect(res.statusCode).toBe(200)
    await eventually(() => expect(b.of('session').at(-1)).toMatchObject({ role: 'viewer' }))
    const heard = a.of('update').length
    const after = b.write(doc => answerText(doc, '4').insert(0, 'y'))
    expect(await b.answerTo(after)).toMatchObject({ reason: 'forbidden' })
    expect(await b.answerTo(waits)).toMatchObject({ reason: 'forbidden' })
    expect(a.of('update')).toHaveLength(heard)
    expect(await storedText('4')).toBe('Mocht nog')
  })
})

describe('what one person sends does not decide over the text of another', () => {
  // Of each kind as much as may wait. The colleague types on.
  it.each<[string, (tab: Tab, n: number) => [Uint8Array, Record<string, unknown>?]]>([
    ['of made-up documents, each time another', (tab, n) => [updateOf(replicaCopy(tab).doc, doc => setText(doc, '4', 'x')), { lineage: `verzonnen.${n}` }]],
    ['with a question that is none', tab => [updateOf(replicaCopy(tab).doc, doc => setText(doc, '9.9', 'x'))]],
    ['with a text that no answer can have', tab => [updateOf(replicaCopy(tab).doc, doc => setText(doc, '4', '\0'))]],
    ['that build on what nobody has', (tab) => {
      const { doc } = replicaCopy(tab)
      updateOf(doc, d => setText(d, '4', 'nooit verstuurd'))
      return [updateOf(doc, d => answerText(d, '4').insert(0, 'x'))]
    }],
    ['of another layout', tab => [updateOf(replicaCopy(tab).doc, doc => setText(doc, '4', 'x')), { layout: 7 }]],
    ['that are no update', () => [Uint8Array.of(9, 9, 9)]],
  ])('messages %s cost a colleague no turn', async (_what, make) => {
    const app = await start({ storeIntervalMs: 300, giveUpMs: 1200 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    const nonsense = Array.from({ length: 50 }, (_, n) => make(a, n))
    await b.answerTo(b.write(doc => setText(doc, '18', '-')))

    // Before the text of the colleague and after it, in the same turn.
    for (const [update, more] of nonsense.slice(0, 25)) a.send(update, more)
    await a.answerTo(1).catch(() => {})
    const waits: number[] = []
    for (const [update, more] of nonsense.slice(25)) {
      a.send(update, more)
      if (waits.length < 3) waits.push(b.write(doc => answerText(doc, '18').insert(0, 'n')))
    }
    const from = performance.now()
    for (const n of waits) expect(await b.answerTo(n)).toEqual({ type: 'stored', n })
    // One turn later, and never one for each of the messages.
    expect(performance.now() - from).toBeLessThan(900)

    await a.answerTo(50)
    expect(a.answers()).toHaveLength(50)
    expect(a.answers().every(({ type }) => type === 'refused')).toBe(true)
    expect([...a.closes, ...b.closes]).toEqual([])
    expect(await storedText('18')).toBe('nnn-')
  })

  it('and each is judged on its own document when that changes', async () => {
    const app = await start({ storeIntervalMs: 200 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', 'Oud')))
    const old = a.write(doc => answerText(doc, '4').insert(0, 'x'))
    await db.update(assessmentDocuments).set({ lineage: sql`gen_random_uuid()` })
    const c = await connect(app, noor)
    expect(c.lineage).not.toBe(b.lineage)
    const mixed = [a.write(doc => answerText(doc, '4').insert(0, 'y')), c.write(doc => setText(doc, '18', 'Nieuw')), b.write(doc => setText(doc, '0', 'z'))]

    expect(await a.answerTo(old)).toMatchObject({ reason: 'lineage' })
    expect(await a.answerTo(mixed[0])).toMatchObject({ reason: 'lineage' })
    expect(await c.answerTo(mixed[1])).toMatchObject({ type: 'stored' })
    expect(await b.answerTo(mixed[2])).toMatchObject({ reason: 'lineage' })
    expect(await storedText('18')).toBe('Nieuw')
  })

  it('also when it gives an error in the database', async () => {
    const app = await start({ storeIntervalMs: 100, giveUpMs: 600 })
    const reader = await connect(app, await person('Lezer', 'viewer'))
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await db.execute(sql.raw(`create function refuse_one() returns trigger language plpgsql as
      $$ begin if new.edited_by = '${sam.id}' then raise exception 'geheim'; end if; return new; end $$`))
    await db.execute(sql`create trigger refuse_one before insert on assessment_edits for each row execute function refuse_one()`)
    cleanUps.push(() => db.execute(sql`drop function refuse_one cascade`))

    a.write(doc => setText(doc, '4', 'x'))
    const mine: number[] = []
    for (let n = 0; n < 20; n++) {
      mine.push(b.write(doc => answerText(doc, '18').insert(0, 'n')))
      await sleep(40)
    }

    for (const n of mine) expect(await b.answerTo(n)).toMatchObject({ type: 'stored' })
    expect(await storedText('18')).toBe('n'.repeat(20))
    await eventually(() => expect(a.closes).toEqual([{ code: 1013, reason: 'Niet op tijd opgeslagen' }]))
    expect(a.answers()).toEqual([])
    for (const tab of [b, reader]) {
      expect(tab.closes).toEqual([])
      expect(tab.of('again')).toHaveLength(1)
    }
    expect(liveLog()).toContainEqual(expect.objectContaining({ msg: 'Live: connection closed, its text was not stored in time', messages: 1 }))
    expect(liveLog()).toContainEqual(expect.objectContaining({ msg: 'Live: storing text failed', code: 'P0001' }))
  })
})

describe('what waits to be stored', () => {
  it('has a bound per person over all their connections, and the others go on', async () => {
    const app = await start({ storeIntervalMs: 60_000, giveUpMs: 120_000 })
    const [one, two, b] = [await connect(app, sam), await connect(app, sam), await connect(app, noor)]
    await one.answerTo(one.write(doc => setText(doc, '4', '-')))
    for (let n = 0; n < 40; n++) one.write(doc => answerText(doc, '4').insert(0, 'a'))
    for (let n = 0; n < 40; n++) two.write(doc => answerText(doc, '18').insert(0, 'b'))
    await eventually(() => expect([...one.closes, ...two.closes]).toEqual([{ code: 1013, reason: 'Te veel tekst tegelijk' }]))
    const mine = b.write(doc => setText(doc, '0', 'Van Noor'))

    // A request of Noor stores what waits.
    await call(app, noor, assessmentId, '_sync', { ...positionOf(b), update: base64(updateOf(replicaCopy(b).doc, doc => setText(doc, '0', 'x'))) })
    expect(await b.answerTo(mine)).toMatchObject({ type: 'stored' })
    const stored = `${await storedText('4')}${await storedText('18') ?? ''}`
    expect(stored).toHaveLength(b.of('update').length)
    expect(stored.length).toBeLessThan(65)
    expect(liveLog()).toMatchObject([{ msg: 'Live: connection closed, more waits to be stored than typing can explain' }])
  })

  it('has a bound per assessment, and the connection that goes past it closes', async () => {
    const app = await start({ storeIntervalMs: 60_000, giveUpMs: 120_000, maxConnectionsPerDocument: 100 })
    const people = await Promise.all(Array.from({ length: 18 }, (_, n) => person(`Persoon ${n}`)))
    const typing = await Promise.all(people.map(user => connect(app, user)))
    await typing[0].answerTo(typing[0].write(doc => setText(doc, '4', '-')))
    for (const tab of typing) for (let n = 0; n < 58; n++) tab.write(doc => answerText(doc, '18').insert(0, 'x'))
    await eventually(() => expect(typing.flatMap(({ closes }) => closes)).not.toEqual([]))
    expect(typing.filter(({ closes }) => closes.length > 0).length).toBeLessThanOrEqual(2)
    const [open] = typing.filter(({ closes }) => closes.length === 0)
    await call(app, open.user, assessmentId, '_sync', { ...positionOf(open), update: base64(updateOf(replicaCopy(open).doc, doc => setText(doc, '0', 'x'))) })
    expect((await storedText('18') as string).length).toBeGreaterThan(900)
  }, 30_000)

  it('is still stored when everyone has left', async () => {
    const app = await start({ storeIntervalMs: 200 })
    const tab = await connect(app, sam)
    await tab.answerTo(tab.write(doc => setText(doc, '4', 'Een')))
    const colleague = await connect(app, noor)
    tab.write(doc => answerText(doc, '4').insert(3, ' twee'))
    await eventually(() => expect(colleague.of('update')).toHaveLength(1))
    tab.provider.destroy()
    colleague.provider.destroy()
    await eventually(async () => expect(await storedText('4')).toBe('Een twee'))
    expect(liveLog()).toEqual([])
  })

  it('is given up when it cannot be stored, with the connection it came from, and nothing else stops', async () => {
    const elsewhere = (await createAssessment(projectId, sam.id, { cachedState: STATE })).id
    const app = await start({ storeIntervalMs: 300, giveUpMs: 500 })
    const reader = await connect(app, await person('Lezer', 'viewer'))
    const [a, b, other] = [await connect(app, sam), await connect(app, noor), await connect(app, noor, { id: elsewhere })]
    await a.answerTo(a.write(doc => setText(doc, '0', 'Al opgeslagen')))
    const letGo = await holdAssessment()
    // Both in the turn that comes next.
    a.write(doc => setText(doc, '4', 'Nooit'))
    const from = performance.now()
    b.write(doc => setText(doc, '18', 'Ook niet'))
    expect(await other.answerTo(other.write(doc => setText(doc, '4', 'Elders')))).toMatchObject({ type: 'stored' })
    expect(performance.now() - from).toBeLessThan(400)

    for (const tab of [a, b]) await eventually(() => expect(tab.closes).toEqual([{ code: 1013, reason: 'Niet op tijd opgeslagen' }]))
    expect(performance.now() - from).toBeLessThan(1000)
    await letGo()
    await sleep(400)
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(2)
    expect([...a.answers(), ...b.answers()]).toHaveLength(1)
    expect(reader.closes).toEqual([])
    expect(reader.of('again')).toHaveLength(2)

    const back = await connect(app, sam)
    expect(await back.answerTo(back.write(doc => setText(doc, '4', 'Toch')))).toMatchObject({ type: 'stored' })
  })

  it('has one end, also when the store comes back after it was given up', async () => {
    const app = await start({ giveUpMs: 300 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    // Until this is over nobody can read for which document it was meant.
    const letGo = await holdAssessment(async (tx) => {
      await tx.execute(sql`lock table project_members in access exclusive mode`)
    })
    b.send(updateOf(b.doc, doc => setText(doc, '4', 'x')), { lineage: 'verzonnen.0' })
    await eventually(() => expect(b.closes).toHaveLength(1))
    expect(b.answers()).toEqual([])
    await letGo()
    await eventually(() => expect(a.of('again')).toHaveLength(2))
    expect(await a.answerTo(a.write(doc => setText(doc, '18', 'Verder')))).toMatchObject({ type: 'stored' })
  })

  it('is not said to be stored when the answer to its commit was lost', async () => {
    const [app, elsewhere] = [await start(), await start()]
    const [a, b, far] = [await connect(app, sam), await connect(app, noor), await connect(elsewhere, noor)]
    await far.answerTo(far.write(doc => removeInstance(doc, '2.1', 1)))
    loseNextAnswer()
    const update = updateOf(a.doc, doc => setValue(doc, '2.1[1]/2.1.1', 'Achternaam'))
    a.send(update)

    await eventually(() => expect(a.closes).toEqual([{ code: 1013, reason: 'Niet op tijd opgeslagen' }]))
    expect(a.answers()).toEqual([])
    await eventually(() => expect(b.of('changed')).toEqual([{ type: 'changed', revision: 2, seq: 2 }]))
    expect(b.of('again')).toEqual([])
    // By request its page finds out that the row is gone.
    const res = await call(app, sam, assessmentId, '_sync', { ...positionOf(a), update: base64(update) })
    Y.applyUpdate(a.doc, bytesOf(res.json().update))
    expect(a.doc.getMap('answers').has('2.1[1]/2.1.1')).toBe(false)
  })

  it('is stored but not answered when the commit of what came before it had no answer', async () => {
    const app = await start({ storeIntervalMs: 300 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    loseNextAnswer()
    a.write(doc => setText(doc, '4', 'Een'))
    await eventually(async () => expect(await storedText('4')).toBe('Een'))
    const hers = b.write(doc => setText(doc, '18', 'Van Noor'))
    a.write(doc => answerText(doc, '4').insert(3, ' twee'))

    expect(await b.answerTo(hers)).toEqual({ type: 'stored', n: hers })
    await eventually(() => expect(a.closes).toHaveLength(1))
    // For its page an answer to the second message says that the first is stored too.
    expect(a.answers()).toEqual([])
    expect(await storedText('4')).toBe('Een twee')
    await eventually(() => expect(b.of('changed').at(-1)).toEqual({ type: 'changed', revision: 4, seq: 2 }))
    expect(b.closes).toEqual([])
  })

  it('is stored the second time when it was not the first time', async () => {
    const app = await start()
    const a = await connect(app, sam)
    const spy = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('CONNECT_TIMEOUT'))
    cleanUps.push(async () => { spy.mockRestore() })
    expect(await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))).toEqual({ type: 'stored', n: 1 })
    expect(a.closes).toEqual([])
  })

  it('is looked up by everyone when it was given up before the answer came', async () => {
    const app = await start({ giveUpMs: 300 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    await sleep(150)
    onNextCommit(() => sleep(500))
    a.write(doc => answerText(doc, '4').insert(3, ' twee'))
    await eventually(() => expect(b.of('again')).toHaveLength(1))
    await eventually(() => expect(b.of('changed').at(-1)).toEqual({ type: 'changed', revision: 3, seq: 2 }))
    expect(a.answers()).toHaveLength(1)
  })

  it.each(['refused', 'given up'])('goes again from a page that heard it and connected again, when it is %s', async (how) => {
    const app = await start({ storeIntervalMs: 300, ...(how === 'given up' && { giveUpMs: 800 }) })
    const [a, b] = [await connect(app, noor), await connect(app, sam)]
    const letGo = await holdAssessment()
    a.write(doc => setText(doc, '4', 'Nooit'))
    await eventually(() => expect(textIn(b, '4')).toBe('Nooit'))
    b.provider.destroy()
    const next = await connect(app, sam, { page: b })
    if (how === 'refused') await setRole(noor, 'viewer')
    else await eventually(() => expect(a.closes).toHaveLength(1))
    await letGo()
    await eventually(() => expect(next.of('again')).toHaveLength(1))
    expect(a.of('again')).toEqual([])
    expect(await storedText('4')).toBeUndefined()
  })

  it('is not taken when its time was up before its page was looked up', async () => {
    const app = await start({ giveUpMs: 400 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    const letGo = await holdAssessment(async (tx) => {
      await tx.execute(sql`lock table assessment_document_clients in access exclusive mode`)
    })
    a.write(doc => setText(doc, '4', 'Te laat'))
    a.write(doc => answerText(doc, '4').insert(0, 'x'))
    await sleep(500)
    await letGo()
    await eventually(() => expect(a.closes).toEqual([{ code: 1013, reason: 'Niet op tijd opgeslagen' }]))
    expect(a.answers()).toEqual([])
    expect(await b.answerTo(b.write(doc => setText(doc, '18', 'Verder')))).toMatchObject({ type: 'stored' })
    expect(b.of('update')).toEqual([])
    expect(await storedText('4')).toBeUndefined()
  })

  it('is not taken when nobody can look up whose page it is', async () => {
    const app = await start()
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await db.execute(sql`alter table assessment_document_clients rename to elders`)
    const undo = () => db.execute(sql`alter table if exists elders rename to assessment_document_clients`)
    cleanUps.push(undo)
    a.write(doc => setText(doc, '4', 'geheim'))
    a.write(doc => answerText(doc, '4').insert(0, 'x'))
    await eventually(() => expect(a.closes).toEqual([{ code: 1011, reason: 'Interne fout' }]))
    expect(b.of('update')).toEqual([])
    expect(liveLog()).toMatchObject([{ msg: 'Live: update could not be checked', code: '42P01' }])
    await undo()
    expect(await b.answerTo(b.write(doc => setText(doc, '4', 'Weer')))).toMatchObject({ type: 'stored' })
  })
})

describe('a server that stops', () => {
  it('stores what waits first, says so, and takes in nothing more', async () => {
    const app = await start({ storeIntervalMs: 60_000, giveUpMs: 2000 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', 'Een')))
    const waits = a.write(doc => answerText(doc, '4').insert(3, ' twee'))
    await eventually(() => expect(textIn(b, '4')).toBe('Een twee'))
    const letGo = await holdAssessment()

    app.beginShutdown()
    const isClosed = app.close()
    await sleep(100)
    const late = a.write(doc => answerText(doc, '4').insert(0, 'z'))
    await sleep(100)
    await letGo()
    await isClosed

    expect(a.answers()).toEqual([{ type: 'stored', n: 1 }, { type: 'stored', n: waits }])
    expect(a.answers().some(({ n }) => n === late)).toBe(false)
    expect(textIn(b, '4')).toBe('Een twee')
    expect(await storedText('4')).toBe('Een twee')
    for (const { closes } of [a, b]) expect(closes).toMatchObject([{ code: 1012 }])
  })

  it('drops a message that is being checked at that moment', async () => {
    const app = await start({ storeIntervalMs: 60_000, giveUpMs: 1000 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`lock table assessment_document_clients in access exclusive mode`)
      await released
    })
    await sleep(50)
    a.write(doc => setText(doc, '4', 'x'))
    await sleep(50)
    const isClosed = app.close()
    await sleep(20)
    release()
    await Promise.all([holder, isClosed])
    expect(a.answers()).toEqual([])
    expect(b.of('update')).toEqual([])
    expect((await storedAssessment(assessmentId)).currentVersion).toBe(1)
  })

  it('and answers nothing after a message that it dropped', async () => {
    const app = await start({ giveUpMs: 2000 })
    const [a, b] = [await connect(app, sam), await connect(app, noor)]
    // So the server has something to wait for.
    const letGo = await holdAssessment()
    const waits = b.write(doc => setText(doc, '18', 'Van Noor'))
    await eventually(() => expect(textIn(a, '18')).toBe('Van Noor'))
    const elsewhere = (await createAssessment(projectId, sam.id, { cachedState: STATE })).id
    const letGoIds = await holdAssessment(async (tx) => {
      await tx.execute(sql`lock table assessment_document_clients in access exclusive mode`)
    }, elsewhere)
    a.write(doc => setText(doc, '4', 'x'))
    a.send(Uint8Array.of(1, 2, 3))
    await sleep(50)
    const isClosed = app.close()
    await letGoIds()
    await sleep(100)
    await letGo()
    await isClosed
    expect(b.answers()).toEqual([{ type: 'stored', n: waits }])
    expect(a.answers()).toEqual([])
  })
})

describe('two servers on one database', () => {
  it('store what comes in on both, and lose nothing', async () => {
    // On a busy machine four seconds can go by, and then a connection closes.
    const [one, two] = [await start({ giveUpMs: 20_000 }), await start({ giveUpMs: 20_000 })]
    const [a, b] = [await connect(one, sam), await connect(two, noor)]
    await a.answerTo(a.write(doc => setText(doc, '4', '-')))
    const pulled = await call(two, noor, assessmentId, '_sync', positionOf(b))
    Y.applyUpdate(b.doc, bytesOf(pulled.json().update))

    for (let n = 0; n < 20; n++) {
      a.write(doc => answerText(doc, '4').insert(0, 'a'))
      b.write(doc => answerText(doc, '4').insert(answerText(doc, '4').length, 'b'))
      await sleep(20)
    }

    await eventually(async () => {
      expect(a.answers()).toHaveLength(21)
      expect(b.answers()).toHaveLength(20)
    }, 20_000)
    expect([...a.answers(), ...b.answers()].every(({ type }) => type === 'stored')).toBe(true)
    expect(await storedText('4')).toBe(`${'a'.repeat(20)}-${'b'.repeat(20)}`)
    expect(b.of('update')).toEqual([])
  }, 30_000)
})

describe('the switches and the limits', () => {
  it.each([[false, true], [true, false]])('there is no road when only one of them is on (documents lead: %s)', async (documentLeads, hasLive) => {
    const app = await start({ enabled: hasLive }, { documentLeads })
    if (!hasLive) {
      expect((await call(app, sam, assessmentId, '_sync', positionOf(replicaOf((await open(app, sam, assessmentId)).json())))).statusCode).toBe(204)
      return
    }
    const page = replicaOf({ lineage: 'a.1', seq: 0, state: base64(Y.encodeStateAsUpdate(new Y.Doc())) })
    const [tab, colleague] = [await connect(app, sam, { page }), await connect(app, noor, { page })]
    expect(tab.of('session')).toEqual([{ type: 'session', userId: sam.id, role: 'owner' }])
    tab.write(doc => addInstance(doc, '2.1', 0))
    await put(app, sam, assessmentId, { state: STATE, baseRevision: 1 })
    await sleep(100)
    expect(tab.answers()).toEqual([])
    expect(colleague.of('update')).toEqual([])
    expect(tab.closes).toEqual([])
  })

  it('what someone types has a budget of its own', async () => {
    const app = await start({ maxMessagesPerMinute: 8, maxWritesPerMinute: 20 })
    const tab = await connect(app, sam)
    for (let n = 0; n < 20; n++) tab.write(doc => answerText(doc, '4').insert(0, 'x'))
    expect(await tab.answerTo(20)).toMatchObject({ type: 'stored' })
    expect(tab.closes).toEqual([])
    tab.write(doc => answerText(doc, '4').insert(0, 'x'))
    await eventually(() => expect(tab.closes).toEqual([{ code: 1008, reason: 'Te veel berichten' }]))
  })
})
