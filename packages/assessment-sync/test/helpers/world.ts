import { expect } from 'vitest'
import * as Y from 'yjs'
import type { TextBinding } from '../../src/binding.js'
import { DocumentClient } from '../../src/client.js'
import type { ClientHost, ClientStatus } from '../../src/client.js'
import { applyChanges } from '../../src/diff.js'
import { hasRow, heldAt } from '../../src/entries.js'
import type { Held } from '../../src/entries.js'
import { heldAddresses, rawText } from '../../src/layout.js'
import type {
  ExchangeAnswer,
  ExchangeRequest,
  OpenedDocument,
  Reply,
  Road,
  RoadEvent,
  RoadMessage,
} from '../../src/protocol.js'
import type { Unplaced } from '../../src/putBack.js'
import type { AssessmentState, DocChanges } from '../../src/types.js'
import { viewOf } from '../../src/view.js'
import { GIVE_UP_MS, RoomModel } from './roomModel.js'
import type { Part, Tab } from './roomModel.js'
import { ServerModel } from './serverModel.js'
import type { Sender, StoredValue } from './serverModel.js'
import { TabStorage } from './tabStorage.js'
import { settled, VirtualClock } from './virtualClock.js'

type Answer = Reply<OpenedDocument> | Reply<ExchangeAnswer> | { status: 'current' }

/** A request on its way. It arrives when the test says so, or not, and so does its answer. */
export interface Travelling {
  page: Page
  /** Null for an open. */
  request: ExchangeRequest | null
  last?: { keepalive: boolean }
  sender: Sender
  answer: Answer | null
  /** What was stored before the server answered. */
  stored: StoredValue[]
  resolve(answer: Answer): void
  reject(error: Error): void
}

/** A page that starts over waits this long after its last message. Nothing of it should get stored after that. */
const SETTLED_MS = 5_000

/** An update of more bytes does not fit in a message. */
const MAX_MESSAGE_BYTES = 500

/** A live connection of a page. What travels on it keeps its order, in both directions. */
export class Connection implements Tab {
  private readonly world: World
  readonly page: Page
  readonly room: RoomModel
  up: { message: RoadMessage; sender: Sender }[] = []
  down: { event: RoadEvent; part?: Part }[] = [{ event: { type: 'opened' } }]

  constructor(world: World, page: Page, room: RoomModel) {
    this.world = world
    this.page = page
    this.room = room
    room.tabs.add(this)
  }

  tell(event: RoadEvent, part?: Part): void {
    this.down.push({ event, part })
  }

  /** The next message reaches the server, however long it was on its way. */
  carry(): boolean {
    const next = this.up.shift()
    if (next === undefined) return false
    this.room.write(this, next.message, next.sender, this.world.clock.time)
    return true
  }

  /** The page hears the next event. */
  deliver(): boolean {
    const next = this.down.shift()
    if (next === undefined) return false
    if (next.part !== undefined) this.page.parts = [...this.page.parts, next.part]
    this.page.hearRoad(next.event)
    return true
  }
}

/** A server, a clock and the network between the server and any number of pages. */
export class World {
  readonly clock = new VirtualClock()
  readonly server: ServerModel
  readonly pages: Page[] = []
  /** Live servers next to the one stored document. Without any there are only requests. */
  readonly rooms: RoomModel[]
  /** Connections their page no longer has, while the server still reads what is on them. */
  ghosts: Connection[] = []
  /** Whether a live server stopped with work it had handed on and not stored. */
  hasLostWork = false
  /** Whether a live server stored something when its page could have written it anew already. */
  hasStoredLate = false
  requests: Travelling[] = []
  /** Requests that are still on their way after their page gave up on them. */
  late: Travelling[] = []
  private ids = 100_000

  constructor(state: AssessmentState, rooms = 0) {
    this.server = new ServerModel(state)
    this.rooms = Array.from({ length: rooms }, () => new RoomModel(this.server))
  }

  nextId(): number {
    return (this.ids += 7)
  }

  /** A new page that asks for the document. */
  visit(user: string, texts: string[] = [], storage = new TabStorage()): Page {
    const page = new Page(this, user, texts, storage)
    page.client.open()
    return page
  }

  /** A new page that has the document. */
  async page(user: string, texts: string[] = [], storage = new TabStorage()): Promise<Page> {
    const page = this.visit(user, texts, storage)
    await this.quiet()
    return page
  }

  of(page: Page): Travelling | undefined {
    return this.requests.find((travelling) => travelling.page === page && travelling.last === undefined)
  }

  arrive(travelling: Travelling): void {
    const { page, request, sender } = travelling
    if (travelling.answer !== null) return
    if (!page.hasSession) travelling.answer = { status: 'refused', problem: 'session' }
    else if (request === null) travelling.answer = this.server.open()
    else travelling.answer = this.server.exchange(page.user, request, page, sender)
    travelling.stored = [...this.server.values]
  }

  async deliver(travelling: Travelling): Promise<void> {
    this.arrive(travelling)
    this.requests = this.requests.filter((other) => other !== travelling)
    const { page, request, answer, stored, sender } = travelling
    if (answer?.status === 'ok' || answer?.status === 'current') {
      page.heard = new Set([...page.heard, ...stored])
      page.lookedAt = request?.update === undefined ? this.clock.time : Math.max(page.lookedAt, sender.sentAt)
    }
    travelling.resolve(answer as Answer)
    await settled()
  }

  /** The request does not arrive, or its answer does not. */
  async lose(travelling: Travelling): Promise<void> {
    this.requests = this.requests.filter((other) => other !== travelling)
    travelling.reject(new Error('lost'))
    await settled()
  }

  /** The page gives up on its request, which can still arrive. */
  async delay(travelling: Travelling): Promise<void> {
    if (travelling.answer === null) this.late.push(travelling)
    await this.lose(travelling)
  }

  arriveLate(at: number): void {
    const [travelling] = this.late.splice(at % Math.max(1, this.late.length), 1)
    if (travelling !== undefined) this.arrive(travelling)
  }

  /** Hand on one stored change to everyone but its sender. */
  async relay(at = 0): Promise<void> {
    const [relayed] = this.server.relayed.splice(at, 1)
    if (relayed === undefined) return
    for (const page of this.pages) {
      if (!page.isAlive || relayed.except.has(page)) continue
      if (relayed.change === null) {
        page.client.pull()
        continue
      }
      page.heard = new Set([...page.heard, ...relayed.values])
      page.client.receive(relayed.change)
    }
    await settled()
  }

  connect(page: Page, room = 0): void {
    page.connection = new Connection(this, page, this.rooms[room] as RoomModel)
  }

  /** The connection breaks. What was on its way to the page is gone, and the rest arrives or not. */
  async cut(page: Page, arrives = false): Promise<void> {
    const { connection } = page
    if (connection === null) return
    if (arrives) while (connection.carry());
    connection.room.tabs.delete(connection)
    page.connection = null
    if (page.isAlive) page.hearRoad({ type: 'closed' })
    await settled()
  }

  /** The page no longer has its connection, and the server does not know that yet. */
  async leaveBehind(page: Page): Promise<void> {
    if (page.connection === null) return
    this.ghosts.push(page.connection)
    page.connection = null
    if (page.isAlive) page.hearRoad({ type: 'closed' })
    await settled()
  }

  /** The server reads the next message of a connection that its page no longer has, or sees that it is gone. */
  haunt(at: number): void {
    const ghost = this.ghosts[at % Math.max(1, this.ghosts.length)]
    if (ghost === undefined || ghost.carry()) return
    ghost.room.tabs.delete(ghost)
    this.ghosts = this.ghosts.filter((other) => other !== ghost)
  }

  /** Whether something waited so long that the server may not store it any more. */
  private isStuck(room: RoomModel): boolean {
    return room.queue.some(({ receivedAt }) => this.clock.time - receivedAt > GIVE_UP_MS)
  }

  /** A live server stores its queue, or gives up on it. Gives back what did not get stored. */
  async flush(room: RoomModel): Promise<Part[]> {
    return this.isStuck(room) ? this.crash(room) : this.store(room)
  }

  private store(room: RoomModel, count = Infinity): Part[] {
    this.hasStoredLate ||= room.queue
      .slice(0, count)
      .some(({ sender }) => this.clock.time - sender.sentAt >= SETTLED_MS)
    return room.flush(count)
  }

  /** Nothing can be stored for a while. What waits too long is given up: its sender is cut off, the others hear of it. */
  async failToStore(room: RoomModel): Promise<void> {
    const isOver = ({ receivedAt }: Part): boolean => this.clock.time - receivedAt > GIVE_UP_MS
    const lost = room.queue.filter(isOver)
    if (lost.length === 0) return
    room.queue = room.queue.filter((part) => !isOver(part))
    const senders = new Set(lost.map(({ tab }) => tab))
    for (const tab of room.tabs) if (!senders.has(tab)) tab.tell({ type: 'again' })
    for (const tab of senders) {
      const { page } = tab as Connection
      room.tabs.delete(tab)
      if (page.connection === tab) await this.cut(page)
    }
  }

  /** A live server stops after it stored a part of its queue. Gives back what it had not stored. */
  async crash(room: RoomModel, stored = 0): Promise<Part[]> {
    // Nobody hears of what it stored just before.
    room.tabs.clear()
    const lost = [...this.store(room, this.isStuck(room) ? 0 : stored), ...room.queue.splice(0)]
    this.hasLostWork ||= lost.length > 0
    this.ghosts = this.ghosts.filter((ghost) => ghost.room !== room)
    for (const page of this.pages) if (page.connection?.room === room) await this.cut(page)
    return lost
  }

  /** Everything on the roads arrives, is stored and is answered. */
  private async moveRoads(): Promise<boolean> {
    let hasMoved = false
    for (const [at, page] of this.pages.entries()) {
      if (this.rooms.length > 0 && page.isAlive && page.connection === null) this.connect(page, at % this.rooms.length)
    }
    const connections = this.pages.flatMap(({ connection }) => connection ?? [])
    for (const connection of connections) while (connection.carry()) hasMoved = true
    for (const room of this.rooms) await this.flush(room)
    for (const connection of connections) while (connection.deliver()) hasMoved = true
    await settled()
    return hasMoved
  }

  /** Let time pass while everything arrives at once. */
  async pass(seconds: number): Promise<void> {
    for (let second = 0; second < seconds; second++) {
      await this.clock.advance(1_000)
      await this.moveRoads()
      for (const travelling of [...this.requests]) await this.deliver(travelling)
    }
  }

  /** Let everything happen that is on its way or waits for a moment. */
  async quiet(): Promise<void> {
    for (let round = 0; round < 200; round++) {
      await this.clock.advance(1_000)
      const hasMoved = await this.moveRoads()
      const [next] = this.requests
      if (next !== undefined) await this.deliver(next)
      else if (hasMoved) continue
      else if (this.pages.every((page) => !page.isAlive || page.client.status.saved || page.isStopped)) return
    }
    throw new Error('the pages do not come to rest')
  }
}

/** A page in a tab: a client, a store and editors that show what the client says, and what the client told. */
export class Page implements ClientHost {
  readonly client: DocumentClient
  readonly user: string
  readonly storage: TabStorage
  readonly editors = new Map<string, { value: string; binding: TextBinding }>()
  readonly store = new Map<string, Held>()
  /** What stood there before that, or last when nothing did. */
  readonly before = new Map<string, Held>()
  isAlive = true
  /** Nothing runs in this page any more. */
  private isKilled = false
  hasSession = true
  /** The browser runs the timers of this page once a minute. */
  isHidden = false
  heard: ReadonlySet<StoredValue> = new Set()
  /** What was handed on to this page over the road. */
  parts: readonly Part[] = []
  lookedAt = 0
  connection: Connection | null = null
  hearRoad: (event: RoadEvent) => void = () => {}
  statuses: ClientStatus[] = []
  replacements = 0
  replacedAt = 0
  checked: string[] = []
  /** When the client last asked for a look at an answer. */
  readonly checkedAt = new Map<string, number>()
  /** What the client says has no place, and all it ever said so of. */
  list: Unplaced[] = []
  readonly listed = new Map<number, Unplaced>()
  private readonly world: World
  private readonly texts: string[]

  constructor(world: World, user: string, texts: string[], storage: TabStorage) {
    this.world = world
    this.user = user
    this.texts = texts
    this.storage = storage
    const sender = (): Sender => ({
      sentAt: world.clock.time,
      lookedAt: this.lookedAt,
      heard: this.heard,
      parts: this.parts,
    })
    const travel = (request: ExchangeRequest | null, last?: { keepalive: boolean }): Promise<never> =>
      new Promise<Answer>((resolve, reject) => {
        const sent = { page: this, request, last, sender: sender() }
        world.requests.push({ ...sent, answer: null, stored: [], resolve, reject })
      }) as Promise<never>
    const road: Road = {
      maxBytes: MAX_MESSAGE_BYTES,
      send: (message) => void this.connection?.up.push({ message, sender: sender() }),
      listen: (hear) => (this.hearRoad = hear),
    }
    this.client = new DocumentClient({
      transport: { open: () => travel(null), exchange: travel, ...(world.rooms.length > 0 && { road }) },
      storage,
      clock: {
        now: () => world.clock.now(),
        after: (ms, run) =>
          world.clock.after(this.isHidden ? Math.max(ms, 60_000) : ms, () => {
            if (!this.isKilled) run()
          }),
      },
      randomId: () => world.nextId(),
      host: this,
    })
    world.pages.push(this)
  }

  get isStopped(): boolean {
    return this.client.status.stopped !== null
  }

  get isOpen(): boolean {
    return this.replacements > 0
  }

  changed(changes: DocChanges): void {
    for (const address of changes.answers) this.show(address)
    if (changes.instances.size > 0) this.mount()
  }

  replaced(): void {
    this.replacements++
    this.replacedAt = this.world.clock.time
    this.store.clear()
    for (const address of heldAddresses(this.client.doc)) this.show(address)
    this.mount()
  }

  statusChanged(status: ClientStatus): void {
    this.statuses.push(status)
  }

  check(addresses: string[]): void {
    this.checked.push(...addresses)
    for (const address of addresses) this.checkedAt.set(address, this.world.clock.time)
  }

  unplaced(items: Unplaced[]): void {
    this.list = items
    for (const item of items) this.listed.set(item.id, item)
  }

  /** Replace a stretch of what an editor shows, the way a person does. */
  type(address: string, at: number, text: string, remove = 0): void {
    const editor = this.editors.get(address)
    if (editor === undefined) return
    const from = Math.min(at, editor.value.length)
    editor.value = editor.value.slice(0, from) + text + editor.value.slice(from + remove)
    editor.binding.type(editor.value, from + text.length)
  }

  /** The page goes away. What it sent last is on its way, and arrives when the test says so. */
  end(): Travelling[] {
    this.client.leave()
    this.isAlive = false
    return this.takeRequests().filter(({ last }) => last !== undefined)
  }

  /** The browser ends the page without a word to the client. Gives back what was on its way. */
  kill(): Travelling[] {
    this.isKilled = true
    this.isAlive = false
    return this.takeRequests()
  }

  private takeRequests(): Travelling[] {
    const mine = this.world.requests.filter(({ page }) => page === this)
    this.world.requests = this.world.requests.filter(({ page }) => page !== this)
    return mine
  }

  /** Every editor shows the view of its text, and the store holds what the document holds. */
  expectInStep(): void {
    if (!this.isOpen) return
    const { doc } = this.client
    for (const [address, { value }] of this.editors) expect(value).toBe(viewOf(rawText(doc, address)))
    const held = [...heldAddresses(doc)].map((address) => [address, heldAt(doc, address)] as const)
    expect(new Map([...this.store].filter(([, value]) => value !== null))).toEqual(new Map(held))
  }

  private show(address: string): void {
    const was = this.store.get(address) ?? null
    if (was !== null) this.before.set(address, was)
    this.store.set(address, heldAt(this.client.doc, address))
  }

  // An editor is there as long as its row is.
  private mount(): void {
    for (const address of this.texts) {
      const editor = this.editors.get(address)
      const isThere = hasRow(this.client.doc, address)
      if (editor !== undefined && !isThere) {
        editor.binding.release()
        this.editors.delete(address)
      } else if (editor === undefined && isThere) {
        const binding = this.client.bindText(address, (changes) => {
          const shown = this.editors.get(address) as { value: string }
          shown.value = applyChanges(shown.value, changes)
        })
        this.editors.set(address, { value: binding.text, binding })
      }
    }
  }
}

/** The stored document as one replica sees it. */
export const vectorOf = (doc: Y.Doc): Map<number, number> => Y.decodeStateVector(Y.encodeStateVector(doc))
