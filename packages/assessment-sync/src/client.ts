import * as Y from 'yjs'
import { TextBinding } from './binding.js'
import type { ShowChanges } from './binding.js'
import { changesOf } from './changes.js'
import {
  changeBy,
  clocksOf,
  extend,
  fits,
  isKnownRemoval,
  isWithin,
  takenFrom,
  textWith,
  textWithout,
  wasStored,
} from './clocks.js'
import type { Clocks } from './clocks.js'
import { hasRow, heldAt, isInRow, rowContent, sameHeld, sameRow, writerOf } from './entries.js'
import type { Held, KeptEntry, Stretch } from './entries.js'
import { NOTHING, readKept, writeKept } from './kept.js'
import type { KeptWork, Relay } from './kept.js'
import { answerText, LAYOUT_VERSION, rootsOf } from './layout.js'
import type {
  Clock,
  KeptStorage,
  OpenedDocument,
  Refusal,
  Reply,
  Road,
  RoadEvent,
  StopReason,
  StoredChange,
  Transport,
} from './protocol.js'
import { leftOut, putBack } from './putBack.js'
import type { LeftOut, Unplaced } from './putBack.js'
import { howStored, takeTyped } from './takeTyped.js'
import { isAnswer, touchesOf, touchKey } from './touches.js'
import type { Touch } from './touches.js'
import type { AnswerRead, DocChanges } from './types.js'
import { itemFrom, Unsent } from './unsent.js'
import type { Item } from './unsent.js'
import type { TextDelta } from './view.js'
import { dropAnswer } from './write.js'

/** The time between the starts of two writes, until the server names another. */
const PACE_MS = 750
/** The time between two messages on the road: what a person types in it goes along. */
const ROAD_PACE_MS = 100
/**
 * Without an answer for this long the road does not work, and a request goes
 * instead. A server has to give up sooner on what it could not store.
 */
const ROAD_WAIT_MS = 5_000
/** The wait after the first, the second and every later request in a row that got no answer. */
const RETRY_MS = [5_000, 15_000, 45_000]
/** The longest wait the server can ask for. */
const MAX_WAIT_MS = 300_000
/** The wait before a next write after a second refusal in a row: that one can well be refused too. */
const REFUSED_MS = 10_000
/** The wait before the server is asked again for what it did not have: about the time it takes to store what it handed on. */
const LOOK_MS = 2_000
/** What the server does not have after this long, it is not going to have: the tab that made it is gone. */
const GONE_MS = 10_000
/** From this age on unsent work also lies in the storage. */
const KEEP_AFTER_MS = 2_000
/**
 * Of two values written at the same time the one of the highest client id
 * stays, not the latest. An older one is only sent after a look at what is stored.
 */
const STALE_MS = 10_000
/** Browsers let the `keepalive` requests of a page hold 65,536 bytes together. */
const KEEPALIVE_BYTES = 60_000
/** What a last request takes next to its bytes: the names, the lineage and the numbers. */
const REQUEST_OVERHEAD = 300

// Origins of transactions the client makes itself.
const SERVER = { by: 'the server' }
const CLEAN_UP = { by: 'the client' }

export interface ClientStatus {
  /**
   * Nothing of the document waits to be stored. What is on the `unplaced` list
   * is no part of it, so a host does not say that everything is saved while
   * there is something on that list.
   */
  saved: boolean
  /** Requests in a row that got no answer. */
  failures: number
  /**
   * Whether unsent work and the `unplaced` list survive a reload: false when the
   * storage has no room for them, or cannot be used.
   */
  kept: boolean
  /** Why the client no longer exchanges, or null. */
  stopped: StopReason | null
}

/** What the client tells. The host decides what the person sees of it. */
export interface ClientHost {
  /**
   * Something in the document changed, by whomever. `origin` is what the host
   * gave to `transact`, or the binding a person typed in.
   */
  changed(changes: DocChanges, origin: unknown): void
  /** `client.doc` is another document from now on. Whoever showed the previous one reads everything again. */
  replaced(): void
  statusChanged(status: ClientStatus): void
  /**
   * Answers that need a look: the client put them together from two versions,
   * or cannot tell whether what the person took back is stored after all.
   */
  check(addresses: string[]): void
  /**
   * Work that has no place in the document: the whole list, after `open` when
   * there is something on it, and at every change of it. The client keeps it,
   * also over a reload, until the host calls `dismiss`.
   */
  unplaced(items: Unplaced[]): void
}

export interface ClientOptions {
  transport: Transport
  storage: KeptStorage
  clock: Clock
  /** A random integer of 32 bits. */
  randomId: () => number
  host: ClientHost
}

/** Something of this person that the host found no place for in the document. */
export interface SetAside {
  address: string
  reason: 'changed' | 'hidden'
  /** The question with the answer that hides this one. */
  by?: string
  /** What the person had. Without it that is what they typed in the text at this address, and it leaves the document. */
  mine?: AnswerRead
}

type Failed = { status: 'failed' }
type Relayed = Extract<RoadEvent, { type: 'update' }>
/** Something the client can do, and from when on. */
type Step = { at: number; run: () => void | Promise<void> }

/** A wait the server names, or another one when that is no number or not a sensible one. */
const waitOf = (ms: number, otherwise: number): number => (ms >= 0 && ms <= MAX_WAIT_MS ? ms : otherwise)

/** Whether something waits in a document for a change that is not there. */
const hasGap = ({ store }: Y.Doc): boolean => store.pendingStructs !== null || store.pendingDs !== null

function isReadable(update: Uint8Array): boolean {
  try {
    Y.decodeUpdate(update)
    return true
  } catch {
    return false
  }
}

function copyWith(doc: Y.Doc, updates: readonly Uint8Array[]): Y.Doc {
  const copy = new Y.Doc()
  for (const update of [Y.encodeStateAsUpdate(doc), ...updates]) Y.applyUpdate(copy, update)
  return copy
}

const isFilled = (entry: KeptEntry): boolean => entry.kind !== 'answer' || !sameHeld(entry.mine, null)

const text = (value: string): Held => ({ kind: 'text', value })

/** What a text answer holds without `updates`: `doc` has them, `before` does not. */
function heldWithout(updates: readonly Uint8Array[], doc: Y.Doc, before: Y.Doc, address: string): Held {
  const value = textWithout(updates, doc, before, address)
  return value === '' ? heldAt(before, address) : text(value)
}

/**
 * The replica of one assessment in one tab, and its exchange with the server.
 *
 * Write in `doc` with the writers of this package, or in a text through
 * `bindText`. The client sends it, keeps what is not acknowledged and puts it
 * back when the stored document turns out to be another one.
 */
export class DocumentClient {
  private readonly transport: Transport
  private readonly storage: KeptStorage
  private readonly clock: Clock
  private readonly randomId: () => number
  private readonly host: ClientHost

  private replica: Y.Doc | null = null
  /** Holds everything but the unsent work of this client. A colleague's part may not be stored yet. */
  private acked = new Y.Doc()
  /** How far the stored document goes, as far as this client knows. */
  private stored: Clocks = new Map()
  /** What colleagues did and is not stored yet, as far as this client knows, and when it came in. Oldest first. */
  private relays: Relay[] = []
  /** Own answers in rows that are stored by now, while message `n` with them still has to say what was dropped. */
  private overtaken: { n: number; entry: KeptEntry }[] = []
  private lineage = ''
  private seq = 0
  private unsent = new Unsent()
  /** The client ids this tab wrote under. */
  private readonly ownIds = new Set<number>()
  /** What this tab wrote under those ids that can hold words of others. */
  private readonly mixed: Stretch[] = []
  private readonly bindings = new Set<TextBinding>()

  /** From `leave` on it is `away`: the storage belongs to the next client by then, or to nobody. */
  private phase: 'new' | 'opening' | 'open' | 'stopped' | 'away' = 'new'
  private stopped: StopReason | null = null
  /** Why the replica cannot go on, while a new one is being fetched. */
  private refused: Refusal | 'outdated' | null = null
  /** The lineage in which work was refused, until a write is stored. */
  private rescuedFrom: string | null = null
  /** Since when the server says that unsent work builds on something it does not have. */
  private aheadSince: number | null = null
  /** Raised when the answer to a request on its way no longer counts. */
  private epoch = 0
  private isBusy = false
  /** The request on its way is a write. What comes after it waits for the answer. */
  private isWriting = false
  /** The number of the last message or write. */
  private number = 0
  private failures = 0
  private wantsPull = false
  private pace = PACE_MS
  private sendAt = 0
  private retryAt = 0
  /** Until when this client knows what is stored, at least. */
  private syncedAt = 0
  /** The last change that was handed on during an open. The answer to that open can be older. */
  private early: StoredChange | null = null
  /** What colleagues did during an open. */
  private earlyRelays: Relayed[] = []

  private readonly road: Road | undefined
  private isRoadOpen = false
  private roadAt = 0
  /** Since when the road owes an answer. */
  private waitingSince = 0
  /** When the last message left. */
  private sentAt = 0
  /** From then on nothing gets stored any more of what the road gave no answer about. */
  private settledAt = 0
  /** When something of a colleague may have passed by. */
  private unsureSince: number | null = null
  private loadedAt = 0
  /** When the client last asked what is stored, and got an answer. */
  private lookedAt = 0
  /** When to start over, because something that was handed on is not going to be stored. */
  private againAt: number | null = null
  /** Whether the next replica can take over what colleagues did and is not stored. */
  private trustsRelays = true
  private cancelNext = (): void => {}

  private unplaced: Unplaced[] = []
  /** Whether that list changed since the storage and the host got it. */
  private isListNew = false
  /** Work of other pages in this tab that waits for the document. */
  private inherited: KeptWork[] = []
  /** What the storage holds, as far as this client knows. */
  private written: string | null = null
  /** Whether something was changed since then. */
  private isDirty = false
  private keptAt = 0
  private hasRoom = true
  private canRead = true
  private cancelKeep: (() => void) | null = null

  private isLoading = false
  /** The touches of the transaction whose update comes next. */
  private noted = new Map<string, Touch>()
  private toldStatus = ''
  /** The last time `now` gave, and how far the clock has been set back in all. */
  private time = 0
  private setBack = 0

  constructor({ transport, storage, clock, randomId, host }: ClientOptions) {
    this.transport = transport
    this.road = transport.road
    this.storage = storage
    this.clock = clock
    this.randomId = randomId
    this.host = host
    this.inherit()
    this.road?.listen((event) => this.hear(event))
  }

  /** The replica. Read it here each time: the client replaces it. */
  get doc(): Y.Doc {
    if (this.replica === null) throw new Error('the document is not open yet')
    return this.replica
  }

  get status(): ClientStatus {
    return {
      saved: !this.isUnsaved,
      failures: this.failures,
      kept: this.hasRoom && this.canRead,
      stopped: this.stopped,
    }
  }

  /** What a request next to the exchange, for a new row or a filled answer, has to name. */
  get position(): { lineage: string; layout: number; seq: number; vector: Uint8Array } {
    return { lineage: this.lineage, layout: LAYOUT_VERSION, seq: this.seq, vector: Y.encodeStateVector(this.stored) }
  }

  /**
   * Everything that is not stored, for the ordinary save to take over when
   * there is no document. Also before `open`: then it is what an earlier page kept.
   */
  unsentWork(): KeptEntry[] {
    return this.works().flatMap((work) => work.entries)
  }

  /** Forget everything that is not stored, after the host took it over. The `unplaced` list stays. */
  discard(): void {
    this.forgetAll()
    this.persist()
    this.step()
  }

  /** The person is done with something on the `unplaced` list. */
  dismiss(id: number): void {
    const rest = this.unplaced.filter((item) => item.id !== id)
    if (rest.length === this.unplaced.length) return
    this.unplaced = rest
    this.renewList()
    this.step()
  }

  /**
   * Put something on the `unplaced` list, unless it holds nothing. Without
   * `mine` it is what this client wrote in the text, and what an earlier page
   * of this tab wrote and had not stored. The rest of the text stays, and so
   * does what was put back together with words of others. `origin` is what
   * `changed` gets when the document changes with it. Not before the document is open.
   */
  setAside({ address, reason, by, mine }: SetAside, origin: unknown = null): void {
    const { doc } = this
    const held = mine ?? {
      kind: 'text',
      value: doc.transact(() => takeTyped(doc, address, this.ownIds, this.mixed), origin),
    }
    if (sameHeld(held, null)) return
    const entry: KeptEntry = { kind: 'answer', address, since: this.now(), mine: held }
    this.putOnList(leftOut(doc, [entry], reason).map((item) => ({ ...item, ...(by !== undefined && { by }) })))
    this.step()
  }

  /**
   * Fetch the document and put unsent work back in it: what an earlier page of
   * this tab kept, and what this client still had. Call it at the start, when
   * a page comes back from the back-forward cache and after a new login.
   */
  open(): void {
    this.interrupt()
    this.inherit()
    this.isListNew ||= this.unplaced.length > 0
    this.phase = 'opening'
    this.trustsRelays = true
    this.stopped = null
    this.failures = 0
    this.retryAt = 0
    this.step()
  }

  /** The page went out of sight and may not come back. Keeps what is unsent now, and sends nothing for it. */
  keep(): void {
    this.persist()
    this.step()
  }

  /**
   * The page goes away. Keeps what is unsent and sends it once more, without
   * waiting for the answer. From then on the client leaves the storage alone.
   * `open` goes on after it.
   */
  leave(): void {
    this.persist()
    if (this.phase === 'open' && !this.isBlind(0) && !this.hasConflict(0)) {
      const updates = this.unsent.lastUpdates(this.stored)
      const { position } = this
      const size = updates.reduce(
        (total, update) => total + Math.ceil((update.length + position.vector.length) / 3) * 4 + REQUEST_OVERHEAD,
        0,
      )
      for (const update of updates) {
        this.transport.exchange({ ...position, update }, { keepalive: size <= KEEPALIVE_BYTES }).catch(() => {
          // The next page finds it in the storage.
        })
      }
    }
    this.interrupt()
    this.phase = 'away'
  }

  /** Something may have changed on the server: a signal, a timer or a connection that came back. */
  pull(): void {
    this.wantsPull = true
    this.step()
  }

  /** Try again now and do not wait for the next attempt. */
  retry(): void {
    this.retryAt = 0
    this.sendAt = 0
    this.roadAt = 0
    this.pull()
  }

  /** Take in a change the server handed on, or its answer to a request next to the exchange. */
  receive(change: StoredChange): void {
    const { lineage, seq, update } = change
    if (this.phase === 'opening') this.early = change
    if (this.phase !== 'open') return
    if (lineage !== this.lineage) {
      this.fallBehind()
    } else if (seq > this.seq) {
      if (isReadable(update) && this.take(update, true) && seq === this.seq + 1 && !hasGap(this.acked)) this.seq = seq
      else this.fallBehind()
    }
    this.step()
  }

  /** There is something newer on the server, and this client does not know what. */
  private fallBehind(): void {
    this.wantsPull = true
    this.syncedAt = 0
  }

  /** Keep an editor equal to an answer. `show` gets what others change in it. */
  bindText(address: string, show: ShowChanges): TextBinding {
    const binding: TextBinding = new TextBinding(
      this,
      address,
      (changes) => this.tell(() => show(changes)),
      () => this.bindings.delete(binding),
    )
    this.bindings.add(binding)
    return binding
  }

  /** Call the host. When that throws the error surfaces on its own, and the exchange goes on. */
  private tell(call: () => void): void {
    try {
      call()
    } catch (error) {
      this.clock.after(0, () => {
        throw error
      })
    }
  }

  /** The time, which only goes forward here: a clock that is set back would hold up everything that is planned. */
  private now(): number {
    const time = this.clock.now()
    this.setBack = Math.max(this.setBack, this.time - time)
    this.time = time + this.setBack
    return this.time
  }

  // ---- What is unsent

  private get isUnsaved(): boolean {
    return this.unsent.items.length > 0 || this.inherited.length > 0
  }

  /** Whether there is something a next page needs. */
  private get hasSomething(): boolean {
    return this.isUnsaved || this.unplaced.length > 0
  }

  private forgetAll(): void {
    this.unsent = new Unsent()
    this.inherited = []
    this.isDirty = true
  }

  private entries(touches: Iterable<Touch>): KeptEntry[] {
    const { doc, acked } = this
    const updates = this.unsent.items.map(({ update }) => update)
    // A colleague who heard that a row is gone clears what is left in it, before this page heard of that.
    const taken = takenFrom(updates, doc)
    return Array.from(touches, (touch) => {
      if (touch.kind !== 'text') return touch
      const { address, since } = touch
      const base = heldWithout(updates, doc, acked, address)
      const whole = textWith(taken, doc, address)
      return { kind: 'answer', address, since, base, mine: whole === '' ? heldAt(doc, address) : text(whole) }
    })
  }

  private isStale(since: number): boolean {
    return this.now() - since > STALE_MS
  }

  /** Whether something waited so long without a word from the server that a pull has to come first. */
  private isBlind(from = this.unsent.underWay): boolean {
    if (!this.isStale(this.syncedAt)) return false
    const touched = [...this.unsent.touched(from).values()]
    return touched.some(({ kind, since }) => kind !== 'text' && this.isStale(since))
  }

  /** Whether a value or a removed row waited so long that someone else could change the same thing, and did. */
  private hasConflict(from = this.unsent.underWay): boolean {
    return [...this.unsent.touched(from).values()].some((touch) => this.isOvertaken(touch, this.acked))
  }

  /** The same of one change. `others` holds what everyone else did. */
  private isOvertaken(change: Touch | KeptEntry, others: Y.Doc): boolean {
    if (!this.isStale(change.since)) return false
    if (change.kind === 'answer') {
      const theirs = heldAt(others, change.address)
      const isAsBefore = change.base !== undefined && sameHeld(theirs, change.base)
      return !isAsBefore && !sameHeld(theirs, change.mine) && !this.isOwn(change.address, others)
    }
    if (change.kind !== 'row' || change.mine) return false
    const theirs = rowContent(others, change.address)
    return theirs !== null && !sameRow(theirs, change.base ?? null)
  }

  /** Whether this person stored an answer themselves, behind an answer that got lost. */
  private isOwn(address: string, doc = this.acked): boolean {
    const writer = writerOf(doc, address)
    return writer !== null && this.ownIds.has(writer)
  }

  /**
   * What waited so long that someone else changed the same thing gives way. The
   * updates that hold it are of no use then, so all of it is put back in the
   * document as it is stored. Not before a look at what that is.
   */
  private giveWay(): void {
    if (this.phase !== 'open' || this.isBusy || this.isStale(this.syncedAt) || !this.hasConflict()) return
    this.refused = 'outdated'
    this.phase = 'opening'
  }

  private leaveOut(entries: readonly KeptEntry[], reason: LeftOut['reason']): void {
    this.putOnList(leftOut(this.acked, entries, reason))
  }

  private putOnList(items: readonly LeftOut[]): void {
    for (const item of items) {
      let id = this.randomId()
      while (this.unplaced.some((other) => other.id === id)) id = this.randomId()
      this.unplaced.push({ id, ...item })
    }
    if (items.length > 0) this.renewList()
  }

  /** The next step stores the list, together with the work that is no longer on its way, and tells the host. */
  private renewList(): void {
    this.isListNew = true
    this.isDirty = true
  }

  // ---- The replica

  private readonly note = (transaction: Y.Transaction): void => {
    const { origin } = transaction
    const changes = changesOf(transaction)
    this.noted = new Map()
    if (origin !== SERVER && origin !== CLEAN_UP) {
      const unsent = this.unsent.touched()
      for (const touch of touchesOf(transaction, changes, this.acked, this.now(), unsent.values())) {
        const key = touchKey(touch)
        this.noted.set(key, touch)
        if (this.isLoading) continue
        // Whoever changes what is stored has seen it, also when an older change of theirs still waits.
        if (touch.kind === 'answer' && sameHeld(touch.base ?? null, heldAt(this.acked, touch.address))) {
          this.unsent.forget(key)
        }
      }
    }
    if (this.isLoading) return
    for (const binding of this.bindings) {
      if (!changes.answers.has(binding.address)) continue
      const text = answerText(this.doc, binding.address) as Y.AbstractType<any>
      const [event] = transaction.changedParentTypes.get(text) ?? []
      binding.follow((event?.delta ?? []) as TextDelta, origin)
    }
    this.tell(() => this.host.changed(changes, origin))
  }

  private readonly enqueue = (update: Uint8Array, origin: unknown, _doc: Y.Doc, transaction: Y.Transaction): void => {
    if (origin === SERVER) return
    const { beforeState, afterState } = transaction
    const [client, end] = [...afterState].find(([id, clock]) => (beforeState.get(id) ?? 0) < clock) ?? [null, null]
    this.unsent.items.push({ update, client, end, since: this.now(), touches: this.noted })
    this.isDirty = true
    if (!this.isLoading) this.step()
  }

  /**
   * Take a change into both replicas. `n` is the number of the message or the
   * write the server stored with it. False when that went wrong: then a new
   * replica comes.
   */
  private take(update: Uint8Array, isStored: boolean, n = 0, dropped: readonly string[] = []): boolean {
    const { doc, acked, stored } = this
    const answers = [...this.unsent.touched().values()].filter(isAnswer)
    const placed = this.entries(answers.filter(({ address }) => address.includes('['))).map((entry) => ({
      entry,
      hadRow: hasRow(doc, entry.address),
    }))

    const { length: waiting } = this.unsent.items
    const sent = this.unsent.arrive(n)
    for (const item of sent) {
      Y.applyUpdate(acked, item.update)
      extend(stored, item.update)
    }
    this.renewRows(sent.flatMap((item) => [...item.touches.values()]))
    const { items } = this.unsent
    let isWhole = false
    try {
      Y.applyUpdate(acked, update)
      if (isStored) {
        extend(stored, update)
        this.unsent.dropStored((client) => stored.get(client) ?? 0)
        this.dropRelays(update)
      }
      this.dropStoredLost()
      Y.applyUpdate(doc, update, SERVER)
      isWhole = true
    } catch {
      this.recover()
    }
    if (this.unsent.items.length < waiting) {
      this.rescuedFrom = null
      this.isDirty ||= this.written !== null
    }

    const late = this.overtaken.filter((one) => one.n <= n && dropped.includes(one.entry.address))
    // What was typed since then is not what was dropped.
    const isDropped = (address: string): boolean =>
      dropped.includes(address) && !late.some(({ entry }) => entry.address === address)
    const isLost = ({ entry: { address }, hadRow }: (typeof placed)[number]): boolean =>
      isDropped(address) || (isWhole && hadRow && !hasRow(doc, address))
    const lost = placed.filter(isLost)
    this.overtaken = this.overtaken.filter((one) => one.n > n)
    const letGo = items.filter((item) => item.n !== undefined && !this.unsent.items.includes(item))
    for (const { entry } of placed.filter((one) => !lost.includes(one))) {
      const item = letGo.findLast(({ touches }) => touches.has(touchKey(entry)))
      if (item !== undefined) this.overtaken.push({ n: item.n as number, entry })
    }
    this.leaveOut(late.map(({ entry }) => entry).filter(isFilled), 'gone')
    this.leaveOut(
      this.takeOut(
        lost.map(({ entry }) => entry),
        isStored,
      ),
      'gone',
    )
    return isWhole
  }

  /** What colleagues did waits no longer when it is stored, as `answer` of the server says. */
  private dropRelays(answer: Uint8Array): void {
    this.relays = this.relays.filter(({ update }) => !wasStored(update, this.stored, answer))
  }

  /**
   * Stop sending answers without a row, and give back the ones that held
   * something. What is left of them leaves the document once the removal is
   * stored. Until then it can be refused, and others would lose what they typed.
   */
  private takeOut(entries: readonly KeptEntry[], isGone: boolean): KeptEntry[] {
    for (const { address } of entries) this.unsent.forget(touchKey({ kind: 'answer', address }))
    this.doc.transact(() => {
      for (const { address } of isGone ? entries : []) if (!hasRow(this.doc, address)) dropAnswer(this.doc, address)
    }, CLEAN_UP)
    return entries.filter(isFilled)
  }

  /** A removed row is compared with what the person saw. What went out with this answer they wrote themselves. */
  private renewRows(sent: readonly Touch[]): void {
    for (const touch of this.unsent.touched().values()) {
      if (touch.kind !== 'row' || !touch.base) continue
      for (const { address } of sent.filter((other) => isAnswer(other) && isInRow(other.address, touch.address))) {
        const held = heldAt(this.acked, address)
        if (held === null) delete touch.base[address]
        else touch.base[address] = held
      }
    }
  }

  /** What went with a removed row is not lost any more once the stored document has it. */
  private dropStoredLost(): void {
    for (const touch of this.unsent.touched().values()) {
      if (touch.kind !== 'row' || touch.lost === undefined) continue
      for (const address of Object.keys(touch.lost)) {
        if (this.howStored(this.doc, address) === 'all') delete touch.lost[address]
      }
    }
  }

  private howStored(doc: Y.Doc, address: string): ReturnType<typeof howStored> {
    return howStored(doc, address, this.ownIds, (client) => this.stored.get(client) ?? 0)
  }

  // ---- Opening

  /** Take in what another page of this tab left. Before anything is written, because that would replace it. */
  private inherit(): void {
    const raw = this.readStorage()
    if (raw === this.written) return
    // That page took over what this client had written there. Only what comes after it is new.
    if (this.written !== null && !this.isDirty) {
      this.unsent = new Unsent()
      if (this.replica !== null) Y.applyUpdate(this.acked, Y.encodeStateAsUpdate(this.replica))
    }
    const { works, unplaced } = readKept(raw, this.now())
    this.inherited = works
    this.sentAt = Math.max(this.sentAt, ...works.map(({ sentAt }) => sentAt))
    this.settledAt = Math.max(this.settledAt, this.sentAt + ROAD_WAIT_MS)
    this.written = raw
    // That page may have dismissed what this one still has. It can also have had no room to keep it.
    const more = unplaced.filter(({ id }) => !this.unplaced.some((item) => item.id === id))
    if (more.length === 0) return
    this.unplaced.push(...more)
    this.isListNew = true
  }

  private works(): KeptWork[] {
    if (this.replica === null || this.unsent.items.length === 0) return this.inherited
    const { refused, lineage, sentAt, aheadSince } = this
    // Under an id of someone else the server holds other things than these updates say.
    const updates = refused === 'client-id' ? [] : this.unsent.updates(this.stored)
    const entries = this.entries(this.unsent.touched().values())
    // Also what is stored of it: a next page takes all under an id it finds in the updates for its own.
    const mixed = this.mixed.filter(({ client }) => this.unsent.items.some((item) => item.client === client))
    const ahead = aheadSince !== null && { aheadSince }
    const work = { lineage, updates, relayed: this.relays, ...ahead, isRefused: refused !== null, sentAt, entries }
    return [...this.inherited, { ...work, ...(mixed.length > 0 && { mixed }) }]
  }

  /** Go on with the document that was fetched. `doc` holds it. */
  private load(opened: OpenedDocument, doc: Y.Doc): void {
    const works = this.works()
    this.replica?.destroy()
    this.replica = doc
    this.acked = new Y.Doc()
    Y.applyUpdate(this.acked, opened.state)
    this.lineage = opened.lineage
    this.seq = opened.seq
    this.stored = clocksOf(doc)
    this.relays = []
    this.unsent = new Unsent()
    this.inherited = []
    this.refused = null
    this.aheadSince = null
    this.againAt = null
    this.syncedAt = this.now()
    this.loadedAt = this.syncedAt
    this.lookedAt = this.syncedAt
    const { early } = this
    this.early = null
    if (early !== null && (early.lineage !== opened.lineage || early.seq > opened.seq)) this.fallBehind()
    this.phase = 'open'
    doc.on('afterTransaction', this.note)
    doc.on('update', this.enqueue)

    this.isLoading = true
    const entries: KeptEntry[] = []
    const applied: KeptEntry[] = []
    const typed = new Map<KeptEntry, TextDelta>()
    const unstored = new Set<string>()
    for (const work of works) {
      const left = work.lineage === opened.lineage ? this.restore(work, typed, unstored) : work.entries
      entries.push(...left)
      if (left.length === 0) applied.push(...work.entries)
    }
    // The rest comes after what is written anew, which then builds on nothing that is not stored.
    const relayed = works.flatMap((work) => (work.lineage === opened.lineage ? work.relayed : []))
    const others = this.trustsRelays ? relayed.filter((relay) => !this.relays.includes(relay)) : []
    this.trustsRelays = true
    // What was handed on before this page listened, and is not in this document, is stored a moment later.
    this.unsureSince = this.isRoadOpen || this.relays.length > 0 ? this.now() : null
    // Also when the server has it already: nobody heard its answer to a last request.
    const answers = applied.filter(({ kind }) => kind === 'answer' || kind === 'left')
    const gone = this.takeOut(
      answers.filter(({ address }) => !hasRow(doc, address)),
      this.relays.length === 0,
    )
    // After the kept updates, because it has to differ from the ids in them.
    let id = 0
    while (id <= 0xffff || doc.store.clients.has(id)) id = this.randomId()
    doc.clientID = id
    this.ownIds.add(id)
    const mixedIn = new Set(works.flatMap(({ mixed = [] }) => mixed.map(({ address }) => address)))
    // What `typed` has is only of this person. A comparison can take along what a colleague typed.
    const hasOthers = works.some(({ relayed }) => relayed.length > 0)
    const isMixed = (entry: KeptEntry): boolean => mixedIn.has(entry.address) || (hasOthers && !typed.has(entry))
    // Written anew, it would have to give way again as soon as the rest of the colleagues is there.
    let ahead = doc
    try {
      if (others.length > 0)
        ahead = copyWith(
          doc,
          others.map(({ update }) => update),
        )
    } catch {
      // The one that does not go in starts the page over once more below.
    }
    const isLate = (entry: KeptEntry): boolean =>
      !(entry.kind === 'answer' && entry.mine?.kind === 'text') &&
      !this.isOvertaken(entry, doc) &&
      this.isOvertaken(entry, ahead)
    const late = entries.filter(isLate)
    const fresh = entries.filter((entry) => !late.includes(entry))
    const { check, unplaced, mixed } = doc.transact(() => putBack(doc, fresh, typed, isMixed))
    this.mixed.push(...mixed)
    const lost = entries.flatMap((entry) => (entry.kind === 'row' ? Object.keys(entry.lost ?? {}) : []))
    const unsure = unplaced.flatMap(({ entry: { kind, address } }) =>
      kind === 'answer' && lost.includes(address) && !unstored.has(address) ? [address] : [],
    )
    this.unsent.keepAge(entries)
    this.isLoading = false
    this.putOnList([...unplaced, ...leftOut(ahead, late, 'changed')])
    this.leaveOut(gone, 'gone')

    this.persist()
    for (const binding of this.bindings) binding.follow([], SERVER)
    this.tell(() => this.host.replaced())
    const looks = [...new Set([...check, ...unsure])]
    if (looks.length > 0) this.tell(() => this.host.check(looks))
    for (const { update, since } of others) {
      if (fits(update, clocksOf(doc))) this.takeRelayed(update, since)
    }
    this.relays.sort((a, b) => a.since - b.since)
    for (const relayed of this.earlyRelays.splice(0)) this.hearRelayed(relayed)
    this.dropRelays(opened.state)
  }

  /**
   * Apply the updates of an earlier replica. Gives back what has to be written
   * again, because they are of no use. `unstored` gets the answers in a removed
   * row of which nothing is stored.
   */
  private restore(work: KeptWork, typed: Map<KeptEntry, TextDelta>, unstored: Set<string>): KeptEntry[] {
    const { updates, relayed, aheadSince, isRefused, entries, mixed = [] } = work
    if (updates.length === 0) return entries
    const { doc } = this
    const others = relayed.map(({ update }) => update)
    // Work that is written anew builds on nothing that is not stored.
    const colleagues = this.trustsRelays && !isRefused ? relayed : []
    // One that a colleague's other work has to come before can wait. The person's own work cannot.
    const takes = (copy: Y.Doc): boolean => updates.every((update) => isWithin(update, clocksOf(copy)))
    let after: Y.Doc
    let isWhole: boolean
    try {
      after = copyWith(doc, [...others, ...updates])
      isWhole = takes(copyWith(doc, [...colleagues.map(({ update }) => update), ...updates]))
    } catch {
      return entries
    }
    if (!takes(after)) return entries
    if (isWhole) {
      for (const relay of colleagues) {
        Y.applyUpdate(this.acked, relay.update)
        Y.applyUpdate(doc, relay.update, SERVER)
        this.relays.push(relay)
      }
    }
    for (const update of updates) for (const id of Y.parseUpdateMeta(update).from.keys()) this.ownIds.add(id)
    const isKnown = (one: Stretch): boolean =>
      this.mixed.some(({ client, from, to }) => client === one.client && from === one.from && to === one.to)
    this.mixed.push(...mixed.filter((stretch) => !isKnown(stretch)))
    const rewritten = copyWith(doc, [])
    const compared = entries.map((entry): KeptEntry => {
      if (entry.kind === 'left') return entry
      if (entry.kind === 'answer' && entry.mine?.kind === 'text') {
        const { address } = entry
        // The server took it out with the row, and the answer that says so got lost.
        if (!hasRow(doc, address)) return entry
        const base = heldAt(doc, address)
        if (base !== null && base.kind !== 'text') return entry
        const delta = changeBy(updates, after, doc, address)
        const text = answerText(rewritten, address)
        text.applyDelta([...delta])
        const exact: KeptEntry = { ...entry, base, mine: { kind: 'text', value: text.toString() } }
        typed.set(exact, delta)
        return exact
      }
      if (entry.kind === 'row' && entry.lost !== undefined) {
        const lost = Object.entries(entry.lost).filter(([address]) => {
          const how = this.howStored(after, address)
          if (how === 'none') unstored.add(address)
          return how !== 'all'
        })
        return { ...entry, lost: Object.fromEntries(lost) }
      }
      return entry.kind === 'answer' && this.isOwn(entry.address)
        ? { ...entry, base: heldAt(doc, entry.address) }
        : entry
    })
    if (isRefused || !isWhole) return compared
    // It still waits for the same.
    if (colleagues.length > 0 && aheadSince !== undefined) this.aheadSince = aheadSince
    this.queueAgain(updates, compared)
    return []
  }

  /**
   * Apply kept updates and queue what they add. Not what went into the document,
   * because work of a colleague that waited for them can go in along with them.
   * The last one has what all of them changed.
   */
  private queueAgain(updates: readonly Uint8Array[], entries: readonly KeptEntry[]): void {
    const { doc, unsent } = this
    const first = unsent.items.length
    for (const update of updates) {
      // The one after it can be stored already. With what is stored of this one, a request would have a hole.
      const rest = Y.diffUpdate(update, Y.encodeStateVector(doc))
      const add = (): void => void unsent.items.push(itemFrom(rest, this.now()))
      doc.on('update', add)
      Y.applyUpdate(doc, update, SERVER)
      doc.off('update', add)
    }
    const [last] = unsent.items.slice(first).slice(-1)
    if (last === undefined) return
    const touches = entries.map((entry): Touch => {
      if (entry.kind !== 'answer' && entry.kind !== 'left') return entry
      const { address, since } = entry
      const mine = heldAt(doc, address)
      if (mine?.kind === 'text') return { kind: 'text', address, since }
      return entry.kind === 'answer' ? entry : { kind: 'answer', address, since, mine }
    })
    const touched = new Map(touches.map((touch) => [touchKey(touch), touch]))
    unsent.items[unsent.items.length - 1] = { ...last, touches: touched }
  }

  // ---- Requests

  /** What can happen next. */
  private plan(): Step[] {
    const { unsent, phase, retryAt, againAt } = this
    const steps: Step[] = []
    if (phase !== 'open' && phase !== 'opening') return steps
    const { underWay } = unsent
    if (underWay > 0 && !this.isWriting) {
      steps.push({ at: this.waitingSince + ROAD_WAIT_MS, run: () => this.hear({ type: 'closed' }) })
    }
    if (phase === 'opening') {
      // Not before every answer is in: what gets stored after all must not be written again.
      const isRewriting =
        this.refused !== null || !this.trustsRelays || this.inherited.some(({ isRefused }) => isRefused)
      const at = isRewriting ? Math.max(retryAt, this.settledAt) : retryAt
      if (!this.isBusy && underWay === 0) steps.push({ at, run: () => this.fetch() })
      return steps
    }
    if (againAt !== null) steps.push({ at: Math.max(againAt, retryAt), run: () => this.startOver() })
    const isBlind = this.isBlind()
    const [portion] = isBlind || this.hasConflict() ? [] : unsent.portions(underWay)
    if (portion !== undefined && !this.isWriting) {
      const size = portion.reduce((total, { update }) => total + update.length, 0)
      // The road only says that something is stored. What became of work that
      // was sent before, in a row that is gone by now, stands in the answer to a request.
      const fitsRoad = !portion.some(({ wasSent }) => wasSent) && size <= (this.road?.maxBytes ?? 0)
      if (this.isRoadOpen && fitsRoad) {
        steps.push({ at: this.roadAt, run: () => this.send(portion) })
      } else if (!this.isBusy && underWay === 0) {
        steps.push({ at: Math.max(this.sendAt, retryAt), run: () => this.exchange(unsent.first(portion, this.stored)) })
        return steps
      }
    }
    if (this.isBusy) return steps
    const lookAt = this.wantsPull || isBlind ? 0 : this.lookAt()
    if (lookAt !== null) steps.push({ at: Math.max(lookAt, retryAt), run: () => this.exchange() })
    return steps
  }

  private next(): Step | undefined {
    return this.plan().sort((a, b) => a.at - b.at)[0]
  }

  /** Tell what changed and plan what comes next. Ends everything that happens to the client. */
  private step(): void {
    this.giveWay()
    this.planKeeping()
    if (this.isListNew) {
      this.isListNew = false
      this.tell(() => this.host.unplaced([...this.unplaced]))
    }
    const { status } = this
    if (JSON.stringify(status) !== this.toldStatus) {
      this.toldStatus = JSON.stringify(status)
      this.tell(() => this.host.statusChanged(status))
    }
    this.cancelNext()
    const next = this.next()
    if (next === undefined) return
    this.cancelNext = this.clock.after(Math.max(0, next.at - this.now()), () => this.run())
  }

  private run(): void {
    // Time alone can make that something has to give way.
    this.giveWay()
    const next = this.next()
    if (next !== undefined && next.at <= this.now()) void next.run()
    // The road goes on while a request waits for its answer.
    this.step()
  }

  private async fetch(): Promise<void> {
    const doc = new Y.Doc()
    rootsOf(doc)
    // Whoever asks from here on can know of something that is not in the answer.
    this.wantsPull = false
    const reply = await this.request(async () => {
      const opened = await this.transport.open()
      if (opened.status === 'ok' && opened.layout === LAYOUT_VERSION) Y.applyUpdate(doc, opened.state)
      return opened
    })
    if (reply === undefined) return
    if (reply.status === 'refused') {
      if (reply.problem === 'forbidden') this.giveUp(reply.problem)
      this.stop(reply.problem)
    } else if (reply.status === 'ok') {
      if (reply.layout === LAYOUT_VERSION) this.load(reply, doc)
      else this.stop('reload')
    }
    this.step()
  }

  /** Ask for what is new, and write a portion when there is one. */
  private async exchange(portion: readonly Item[] = []): Promise<void> {
    const isWrite = portion.length > 0
    // Not with what this replica has but with what is stored: work behind a
    // lost answer comes back in a pull, and counts as stored from then on.
    const request = {
      ...this.position,
      ...(isWrite && { update: Y.mergeUpdates(portion.map((item) => item.update)) }),
    }
    const startedAt = this.now()
    const n = ++this.number
    if (isWrite) {
      this.sendAt = startedAt + this.pace
      this.unsent.depart(portion.length, n, 'request')
      this.isWriting = true
    }
    this.wantsPull = false
    const reply = await this.request(async () => {
      const answer = await this.transport.exchange(request)
      if (answer.status === 'ok') Y.decodeUpdate(answer.update)
      return answer
    })
    if (reply === undefined) return
    if (isWrite) this.isWriting = false
    if (isWrite && reply.status !== 'ok') this.unsent.recall()
    if (reply.status === 'ok') {
      if (isWrite) {
        this.aheadSince = null
        if (reply.nextAfterMs !== undefined) this.pace = waitOf(reply.nextAfterMs, PACE_MS)
        this.sendAt = startedAt + this.pace
      }
      // The server may have written its answer long before it came in. A pull
      // counts all the same: on a slow line nothing would ever be sent.
      this.syncedAt = isWrite ? startedAt : this.now()
      this.take(reply.update, true, isWrite ? n : 0, reply.dropped)
      this.seq = Math.max(this.seq, reply.seq)
      this.review(startedAt)
      if (reply.unavailable === true) this.stop('document-unavailable')
      else if (this.written !== null) this.persist()
    } else if (reply.status === 'refused') {
      this.refuse(reply.problem, isWrite)
    } else if (reply.status === 'current') {
      this.syncedAt = this.now()
      this.review(startedAt)
    } else if (!isWrite) {
      this.wantsPull = true
    }
    // Everything that was handed on before this request is stored, and in its
    // answer. What colleagues did and is not stored yet is another matter.
    const isAnswered = (reply.status === 'ok' || reply.status === 'current') && this.phase === 'open'
    if (isAnswered && !this.wantsPull && this.relays.length === 0 && hasGap(this.acked)) this.recover()
    this.step()
  }

  /** Make a request. Undefined when the client went on without its answer. */
  private async request<R extends Reply<unknown> | { status: 'current' }>(
    send: () => Promise<R>,
  ): Promise<R | Failed | undefined> {
    const { epoch } = this
    this.isBusy = true
    // An answer that cannot be read is no answer.
    const reply: R | Failed = await send().catch(() => ({ status: 'failed' }))
    if (epoch !== this.epoch) return undefined
    const now = this.now()
    this.isBusy = false
    if (reply.status === 'failed') {
      this.backOff()
      return reply
    }
    this.failures = 0
    this.retryAt = reply.status === 'busy' ? now + Math.max(PACE_MS, waitOf(reply.afterMs, RETRY_MS[0] as number)) : 0
    return reply
  }

  private backOff(): void {
    this.retryAt = this.now() + (RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)] as number)
    this.failures++
  }

  /**
   * Something that came in does not go with the replica, or only a part of it
   * went in. Fetch the document again, and put the unsent work in that one.
   */
  private recover(): void {
    this.backOff()
    this.startOver()
  }

  /** Go on without the answer to a request on its way. */
  private interrupt(): void {
    this.epoch++
    this.isBusy = false
    this.isWriting = false
    this.recall()
    this.cancelNext()
  }

  /** No answer will come any more to what is on its way, or none that counts. It can still be stored for a while. */
  private recall(): void {
    if (!this.isWriting && this.unsent.recall()) this.settledAt = this.sentAt + ROAD_WAIT_MS
  }

  private refuse(problem: Refusal, isWrite: boolean): void {
    if (problem === 'session' || problem === 'reload' || problem === 'document-unavailable') {
      this.stop(problem)
      return
    }
    if (problem === 'ahead') {
      this.waitForOthers()
      return
    }
    this.startOver()
    if (!isWrite) return
    // The second time in a row it is the work itself, unless the document was replaced once more.
    const isAgain = this.rescuedFrom !== null && !(problem === 'lineage' && this.rescuedFrom !== this.lineage)
    if (problem === 'forbidden' || isAgain) this.giveUp(problem)
    if (isAgain) this.sendAt = this.roadAt = this.now() + REFUSED_MS
    // One of them is an id of someone else.
    if (problem === 'client-id') this.ownIds.clear()
    this.rescuedFrom = this.lineage
    this.refused = problem
  }

  /** Fetch the document and put the unsent work in it. What colleagues did and is not stored stays behind. */
  private startOver(): void {
    this.phase = 'opening'
    this.trustsRelays = false
  }

  /** The unsent work builds on something that is not stored. Whoever made that sends it again, or is gone. */
  private waitForOthers(): void {
    const now = this.now()
    this.recall()
    this.aheadSince ??= now
    if (now - this.aheadSince >= GONE_MS) this.startOver()
    else this.retryAt = now + LOOK_MS
  }

  private stop(reason: StopReason): void {
    this.phase = 'stopped'
    this.stopped = reason
    this.persist()
  }

  /** Put everything that is unsent on the list. */
  private giveUp(reason: Refusal): void {
    const work = this.unsentWork()
    // A text that was on its way out of the document stays there, as far as it is stored.
    const isAside = ({ address }: KeptEntry): boolean =>
      this.unplaced.some((item) => item.reason === 'hidden' && item.entry.address === address)
    const looks = new Set(work.filter(isAside).map(({ address }) => address))
    this.forgetAll()
    this.leaveOut(work, reason)
    if (looks.size > 0) this.tell(() => this.host.check([...looks]))
    // What the person does before there is a new replica comes on top of it, and must not bring it back.
    if (this.replica !== null) Y.applyUpdate(this.acked, Y.encodeStateAsUpdate(this.replica))
  }

  // ---- The road

  private send(portion: readonly Item[]): void {
    const now = this.now()
    const { lineage } = this
    const n = ++this.number
    if (this.unsent.underWay === 0) this.waitingSince = now
    this.unsent.depart(portion.length, n, 'road')
    this.sentAt = now
    this.roadAt = now + ROAD_PACE_MS
    const update = Y.mergeUpdates(portion.map((item) => item.update))
    this.tell(() => (this.road as Road).send({ n, lineage, layout: LAYOUT_VERSION, update }))
  }

  private hear(event: RoadEvent): void {
    this.isRoadOpen = event.type !== 'closed'
    if (this.phase !== 'open' && this.phase !== 'opening') return
    const isOpening = this.phase === 'opening'
    if (event.type === 'opened' || event.type === 'closed') {
      // A host can miss that the previous connection went.
      this.recall()
      this.unsureSince = this.now()
      // The server is there again. A wait it asked for itself stays.
      if (event.type === 'opened' && this.failures > 0) this.retryAt = 0
    } else if (event.type === 'update') {
      this.hearRelayed(event)
    } else if (event.type === 'stored') {
      this.takeStored(event.n, event.dropped)
    } else if (event.type === 'refused') {
      const isCurrent = this.unsent.recall(event.n)
      if (isCurrent && !isOpening) this.refuse(event.problem, true)
    } else if (isOpening) {
      this.earlyRelays = []
    } else {
      this.againAt ??= Math.max(this.now(), this.loadedAt + GONE_MS)
    }
    this.step()
  }

  private takeStored(n: number, dropped: readonly string[] = []): void {
    // An answer can come in after the road counted as closed.
    if (![...this.unsent.items, ...this.overtaken].some((one) => one.n === n)) return
    this.waitingSince = this.now()
    this.take(NOTHING, true, n, dropped)
    // The row went without a word to this client.
    if (dropped.length > 0) this.wantsPull = true
    if (this.written !== null) this.persist()
  }

  private takeRelayed(update: Uint8Array, since: number): void {
    if (isKnownRemoval(update, this.doc) || !this.take(update, false)) return
    this.relays.push({ update, since })
  }

  private hearRelayed(relayed: Relayed): void {
    const { lineage, update } = relayed
    if (this.phase === 'opening') {
      this.earlyRelays.push(relayed)
    } else if (lineage !== this.lineage || !isReadable(update) || this.isFromHere(update)) {
      this.unsureSince = this.now()
    } else {
      this.takeRelayed(update, this.now())
    }
  }

  /**
   * Whether this tab made an update, or says it did. The server can hand a
   * message from an earlier connection to the next one. As the work of a
   * colleague it would no longer count as unsent.
   */
  private isFromHere(update: Uint8Array): boolean {
    return Y.decodeUpdate(update).structs.some(({ id }) => this.ownIds.has(id.client))
  }

  /** When to look at what is stored because of what colleagues did, or null when there is no reason to. */
  private lookAt(): number | null {
    const at = this.lookedAt + LOOK_MS
    if (this.unsureSince !== null || hasGap(this.doc)) return at
    const [oldest] = this.relays
    return oldest === undefined ? null : Math.max(at, oldest.since + GONE_MS)
  }

  /** A look that began at `startedAt` says what is stored. What should have been there by then is not going to be. */
  private review(startedAt: number): void {
    this.lookedAt = startedAt
    if (this.unsureSince !== null && startedAt - this.unsureSince >= LOOK_MS) this.unsureSince = null
    const [oldest] = this.relays
    if (this.phase === 'open' && oldest !== undefined && startedAt - oldest.since >= GONE_MS) this.startOver()
  }

  // ---- The storage

  private planKeeping(): void {
    this.cancelKeep?.()
    this.cancelKeep = null
    if (this.phase === 'away') return
    if (!this.hasSomething) {
      if (this.written !== null || !this.hasRoom) this.clearStorage()
      return
    }
    if (!this.isDirty) return
    if (this.isListNew) {
      this.persist()
      return
    }
    const due = Math.max(this.unsent.items[0]?.since ?? 0, this.keptAt) + KEEP_AFTER_MS
    const wait = due - this.now()
    if (wait > 0) this.cancelKeep = this.clock.after(wait, () => this.step())
    else this.persist()
  }

  private persist(): void {
    this.cancelKeep?.()
    this.cancelKeep = null
    // Before there is a document the storage holds all there is, unless the list changed.
    if (this.phase === 'away' || !this.hasSomething || (this.replica === null && !this.isDirty)) return
    this.unsent.compact(this.unsent.underWay, this.stored)
    const written = writeKept(this.storage, { works: this.works(), unplaced: this.unplaced })
    this.keptAt = this.now()
    this.hasRoom = written?.isWhole === true
    // A list that does not fit is tried again with the next work, or when the page goes out of sight.
    this.isDirty = written === null && this.isUnsaved
    this.written = written?.text ?? this.written
  }

  private clearStorage(): void {
    this.isDirty = false
    try {
      this.storage.clear()
      this.written = null
      this.hasRoom = true
    } catch {
      this.hasRoom = false
    }
  }

  private readStorage(): string | null {
    try {
      const raw = this.storage.read()
      this.canRead = true
      return raw
    } catch {
      this.canRead = false
      return this.written
    }
  }
}
