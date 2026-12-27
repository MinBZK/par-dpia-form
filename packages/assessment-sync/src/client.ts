import * as Y from 'yjs'
import { TextBinding } from './binding.js'
import type { ShowChanges } from './binding.js'
import { changesOf } from './changes.js'
import { hasRow, heldAt, isInRow, rowContent, sameHeld, sameRow, writerOf } from './entries.js'
import type { KeptEntry, Stretch } from './entries.js'
import { readKept, writeKept } from './kept.js'
import type { KeptWork } from './kept.js'
import { answerText, LAYOUT_VERSION, rootsOf } from './layout.js'
import type {
  Clock,
  KeptStorage,
  OpenedDocument,
  Refusal,
  Reply,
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
import { Unsent } from './unsent.js'
import type { TextDelta } from './view.js'
import { dropAnswer } from './write.js'

/** The time between the starts of two writes, until the server names another. */
const PACE_MS = 750
/** The wait after the first, the second and every later request in a row that got no answer. */
const RETRY_MS = [5_000, 15_000, 45_000]
/** The longest wait the server can ask for. */
const MAX_WAIT_MS = 300_000
/** The wait before a next write after a second refusal in a row: that one can well be refused too. */
const REFUSED_MS = 10_000
/** The wait before the server is asked again for what it did not have. */
const LOOK_MS = 2_000
/** What the server does not have after this long, it is not going to have. */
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
const KEPT = { by: 'an earlier page' }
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
  /** Holds what the server acknowledged or sent, and nothing else. */
  private acked = new Y.Doc()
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
  /** The number of items on their way. A change that comes in between can show that they are stored. */
  private sending = 0
  private failures = 0
  private wantsPull = false
  private pace = PACE_MS
  private sendAt = 0
  private retryAt = 0
  /** Until when this client knows what is stored, at least. */
  private syncedAt = 0
  /** The last change that was handed on during an open. The answer to that open can be older. */
  private early: StoredChange | null = null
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
  /** What an earlier page knew about the updates that are being applied. */
  private restoring = new Map<string, Touch>()
  /** The touches of the transaction whose update comes next. */
  private noted = new Map<string, Touch>()
  private toldStatus = ''
  /** The last time `now` gave, and how far the clock has been set back in all. */
  private time = 0
  private setBack = 0

  constructor({ transport, storage, clock, randomId, host }: ClientOptions) {
    this.transport = transport
    this.storage = storage
    this.clock = clock
    this.randomId = randomId
    this.host = host
    this.inherit()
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
    return { lineage: this.lineage, layout: LAYOUT_VERSION, seq: this.seq, vector: Y.encodeStateVector(this.acked) }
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
    if (this.phase === 'open' && !this.isBlind(0) && !this.hasConflict()) {
      const updates = this.unsent.updates()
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
      if (isReadable(update) && this.take(update) && seq === this.seq + 1 && !hasGap(this.acked)) this.seq = seq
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

  private entries(touches: Iterable<Touch>, doc: Y.Doc, acked: Y.Doc): KeptEntry[] {
    return Array.from(touches, (touch) => {
      if (touch.kind !== 'text') return touch
      const { address, since } = touch
      return { kind: 'answer', address, since, base: heldAt(acked, address), mine: heldAt(doc, address) }
    })
  }

  private isStale(since: number): boolean {
    return this.now() - since > STALE_MS
  }

  /** Whether something waited so long without a word from the server that a pull has to come first. */
  private isBlind(from = this.sending): boolean {
    if (!this.isStale(this.syncedAt)) return false
    const touched = [...this.unsent.touched(from).values()]
    return touched.some(({ kind, since }) => kind !== 'text' && this.isStale(since))
  }

  /** Whether a value or a removed row waited so long that someone else could change the same thing, and did. */
  private hasConflict(): boolean {
    return [...this.unsent.touched().values()].some((touch) => {
      if (!this.isStale(touch.since)) return false
      if (touch.kind === 'answer') {
        const theirs = heldAt(this.acked, touch.address)
        const isAsBefore = touch.base !== undefined && sameHeld(theirs, touch.base)
        return !isAsBefore && !sameHeld(theirs, touch.mine) && !this.isOwn(touch.address)
      }
      if (touch.kind !== 'row' || touch.mine) return false
      const theirs = rowContent(this.acked, touch.address)
      return theirs !== null && !sameRow(theirs, touch.base ?? null)
    })
  }

  /** Whether this person stored an answer themselves, behind an answer that got lost. */
  private isOwn(address: string): boolean {
    const writer = writerOf(this.acked, address)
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
        this.noted.set(key, (origin === KEPT && this.restoring.get(key)) || touch)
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
    const { beforeState, afterState, deleteSet } = transaction
    const [client, clock] = [...afterState].find(([id, clock]) => (beforeState.get(id) ?? 0) < clock) ?? [null, null]
    // An update of an earlier page can hold a removal that is younger than a request that stored the rest of it.
    const end = origin === KEPT && deleteSet.clients.size > 0 ? null : clock
    this.unsent.items.push({ update, client, end, since: this.now(), touches: this.noted })
    this.isDirty = true
    if (!this.isLoading) this.step()
  }

  /**
   * Take a stored change into both replicas. `arrived` is how many items the
   * server has with it. False when that went wrong: then a new replica comes.
   */
  private take(update: Uint8Array, arrived = 0, dropped: readonly string[] = []): boolean {
    const { doc, acked } = this
    const answers = [...this.unsent.touched().values()].filter(isAnswer)
    const placed = this.entries(
      answers.filter(({ address }) => address.includes('[')),
      doc,
      acked,
    ).map((entry) => ({ entry, hadRow: hasRow(doc, entry.address) }))

    const { length: waiting } = this.unsent.items
    const sent = this.unsent.items.splice(0, arrived)
    for (const item of sent) Y.applyUpdate(acked, item.update)
    this.renewRows(sent.flatMap((item) => [...item.touches.values()]))
    let isWhole = false
    try {
      Y.applyUpdate(acked, update)
      const { length } = this.unsent.items
      this.unsent.dropStored((client) => Y.getState(acked.store, client))
      this.sending = Math.max(0, this.sending - (length - this.unsent.items.length))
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

    const isLost = ({ address }: KeptEntry, hadRow: boolean): boolean =>
      dropped.includes(address) || (isWhole && hadRow && !hasRow(doc, address))
    const lost = placed.filter(({ entry, hadRow }) => isLost(entry, hadRow)).map(({ entry }) => entry)
    this.leaveOut(this.takeOut(lost), 'gone')
    return isWhole
  }

  /** Take what is left of answers without a row out of the document. Gives back the ones that held something. */
  private takeOut(entries: readonly KeptEntry[]): KeptEntry[] {
    for (const { address } of entries) this.unsent.forget(touchKey({ kind: 'answer', address }))
    this.doc.transact(() => {
      for (const { address } of entries) if (!hasRow(this.doc, address)) dropAnswer(this.doc, address)
    }, CLEAN_UP)
    return entries.filter((entry) => entry.kind !== 'answer' || !sameHeld(entry.mine, null))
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
    return howStored(doc, address, this.ownIds, (client) => Y.getState(this.acked.store, client))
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
    this.written = raw
    // That page may have dismissed what this one still has. It can also have had no room to keep it.
    const more = unplaced.filter(({ id }) => !this.unplaced.some((item) => item.id === id))
    if (more.length === 0) return
    this.unplaced.push(...more)
    this.isListNew = true
  }

  private works(): KeptWork[] {
    if (this.replica === null || this.unsent.items.length === 0) return this.inherited
    const { replica, acked, refused, lineage } = this
    // Under an id of someone else the server holds other things than these updates say.
    const updates = refused === 'client-id' ? [] : this.unsent.updates()
    const entries = this.entries(this.unsent.touched().values(), replica, acked)
    // Also what is stored of it: a next page takes all under an id it finds in the updates for its own.
    const mixed = this.mixed.filter(({ client }) => this.unsent.items.some((item) => item.client === client))
    const work = { lineage, updates, isRefused: refused !== null, entries, ...(mixed.length > 0 && { mixed }) }
    return [...this.inherited, work]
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
    this.unsent = new Unsent()
    this.inherited = []
    this.refused = null
    this.aheadSince = null
    this.syncedAt = this.now()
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
    // Also when the server has it already: nobody heard its answer to a last request.
    const answers = applied.filter(({ kind }) => kind === 'answer' || kind === 'left')
    const gone = this.takeOut(answers.filter(({ address }) => !hasRow(doc, address)))
    // After the kept updates, because it has to differ from the ids in them.
    let id = 0
    while (id <= 0xffff || doc.store.clients.has(id)) id = this.randomId()
    doc.clientID = id
    this.ownIds.add(id)
    const mixedIn = new Set(works.flatMap(({ mixed = [] }) => mixed.map(({ address }) => address)))
    const isMixed = ({ address }: KeptEntry): boolean => mixedIn.has(address)
    const { check, unplaced, mixed } = doc.transact(() => putBack(doc, entries, typed, isMixed))
    this.mixed.push(...mixed)
    const lost = entries.flatMap((entry) => (entry.kind === 'row' ? Object.keys(entry.lost ?? {}) : []))
    const unsure = unplaced.flatMap(({ entry: { kind, address } }) =>
      kind === 'answer' && lost.includes(address) && !unstored.has(address) ? [address] : [],
    )
    this.unsent.keepAge(entries)
    this.isLoading = false
    this.putOnList(unplaced)
    this.leaveOut(gone, 'gone')

    this.persist()
    for (const binding of this.bindings) binding.follow([], SERVER)
    this.tell(() => this.host.replaced())
    const looks = [...new Set([...check, ...unsure])]
    if (looks.length > 0) this.tell(() => this.host.check(looks))
  }

  /**
   * Apply the updates of an earlier replica. Gives back what has to be written
   * again, because they are of no use. `unstored` gets the answers in a removed
   * row of which nothing is stored.
   */
  private restore(
    { updates, isRefused, entries, mixed = [] }: KeptWork,
    typed: Map<KeptEntry, TextDelta>,
    unstored: Set<string>,
  ): KeptEntry[] {
    if (updates.length === 0) return entries
    const trial = new Y.Doc()
    const deltas = new Map<string, TextDelta>()
    try {
      Y.applyUpdate(trial, Y.encodeStateAsUpdate(this.doc))
      for (const { address } of entries.filter(isAnswer)) {
        answerText(trial, address).observe((event) => deltas.set(address, event.delta as TextDelta))
      }
      trial.transact(() => {
        for (const update of updates) Y.applyUpdate(trial, update)
      })
    } catch {
      return entries
    }
    if (hasGap(trial)) return entries
    for (const update of updates) for (const id of Y.parseUpdateMeta(update).from.keys()) this.ownIds.add(id)
    const isKnown = (one: Stretch): boolean =>
      this.mixed.some(({ client, from, to }) => client === one.client && from === one.from && to === one.to)
    this.mixed.push(...mixed.filter((stretch) => !isKnown(stretch)))
    this.restoring = new Map()
    const compared = entries.map((entry): KeptEntry => {
      if (entry.kind === 'left') return entry
      if (entry.kind === 'answer' && entry.mine?.kind === 'text') {
        const { address } = entry
        // The server took it out with the row, and the answer that says so got lost.
        if (!hasRow(this.doc, address)) return entry
        const [base, mine, delta] = [heldAt(this.doc, address), heldAt(trial, address), deltas.get(address)]
        const text: KeptEntry = { ...entry, base, mine }
        if (base?.kind === 'text' && delta !== undefined) typed.set(text, delta)
        return text
      }
      if (entry.kind === 'row' && entry.lost !== undefined) {
        const lost = Object.entries(entry.lost).filter(([address]) => {
          const how = this.howStored(trial, address)
          if (how === 'none') unstored.add(address)
          return how !== 'all'
        })
        const row: KeptEntry = { ...entry, lost: Object.fromEntries(lost) }
        this.restoring.set(touchKey(row), row)
        return row
      }
      this.restoring.set(touchKey(entry), entry)
      return entry.kind === 'answer' && this.isOwn(entry.address)
        ? { ...entry, base: heldAt(this.doc, entry.address) }
        : entry
    })
    if (isRefused) return compared
    for (const update of updates) Y.applyUpdate(this.doc, update, KEPT)
    return []
  }

  // ---- Requests

  private job(): 'open' | 'send' | 'pull' | null {
    if (this.isBusy) return null
    if (this.phase === 'opening') return 'open'
    if (this.phase !== 'open') return null
    if (this.unsent.items.length > 0) return this.isBlind() ? 'pull' : 'send'
    return this.wantsPull ? 'pull' : null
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
    const job = this.job()
    if (job === null) return
    const at = job === 'send' ? Math.max(this.sendAt, this.retryAt) : this.retryAt
    this.cancelNext = this.clock.after(Math.max(0, at - this.now()), () => void this.run())
  }

  private async run(): Promise<void> {
    // Time alone can make that something has to give way.
    this.giveWay()
    const job = this.job()
    if (job === 'open') await this.fetch()
    else await this.exchange(job === 'send')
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

  private async exchange(isWrite: boolean): Promise<void> {
    const [portion = []] = isWrite ? this.unsent.portions() : []
    // Not with what this replica has but with what is acknowledged: work behind
    // a lost answer comes back in a pull, and counts as stored from then on.
    const request = {
      ...this.position,
      ...(isWrite && { update: Y.mergeUpdates(portion.map((item) => item.update)) }),
    }
    const startedAt = this.now()
    if (isWrite) this.sendAt = startedAt + this.pace
    this.sending = portion.length
    this.wantsPull = false
    const reply = await this.request(async () => {
      const answer = await this.transport.exchange(request)
      if (answer.status === 'ok') Y.decodeUpdate(answer.update)
      return answer
    })
    if (reply === undefined) return
    const arrived = this.sending
    this.sending = 0
    if (reply.status === 'ok') {
      if (isWrite) {
        this.aheadSince = null
        if (reply.nextAfterMs !== undefined) this.pace = waitOf(reply.nextAfterMs, PACE_MS)
        this.sendAt = startedAt + this.pace
      }
      // The server may have written its answer long before it came in. A pull
      // counts all the same: on a slow line nothing would ever be sent.
      this.syncedAt = isWrite ? startedAt : this.now()
      this.take(reply.update, arrived, reply.dropped)
      this.seq = Math.max(this.seq, reply.seq)
      if (reply.unavailable === true) this.stop('document-unavailable')
      else if (this.written !== null) this.persist()
    } else if (reply.status === 'refused') {
      this.refuse(reply.problem, isWrite)
    } else if (reply.status === 'current') {
      this.syncedAt = this.now()
    } else if (!isWrite) {
      this.wantsPull = true
    }
    // Everything that was handed on before this request is stored, and in its answer.
    const isAnswered = reply.status === 'ok' || reply.status === 'current'
    if (isAnswered && this.phase === 'open' && !this.wantsPull && hasGap(this.acked)) this.recover()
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
    this.phase = 'opening'
  }

  /** Go on without the answer to a request on its way. */
  private interrupt(): void {
    this.epoch++
    this.isBusy = false
    this.sending = 0
    this.cancelNext()
  }

  private refuse(problem: Refusal, isWrite: boolean): void {
    if (problem === 'session' || problem === 'reload' || problem === 'document-unavailable') {
      this.stop(problem)
      return
    }
    if (problem === 'ahead') {
      this.waitForServer()
      return
    }
    this.phase = 'opening'
    if (!isWrite) return
    // The second time in a row it is the work itself, unless the document was replaced once more.
    const isAgain = this.rescuedFrom !== null && !(problem === 'lineage' && this.rescuedFrom !== this.lineage)
    if (problem === 'forbidden' || isAgain) this.giveUp(problem)
    if (isAgain) this.sendAt = this.now() + REFUSED_MS
    // One of them is an id of someone else.
    if (problem === 'client-id') this.ownIds.clear()
    this.rescuedFrom = this.lineage
    this.refused = problem
  }

  /** The unsent work builds on something the server does not have, or not yet. */
  private waitForServer(): void {
    const now = this.now()
    this.aheadSince ??= now
    if (now - this.aheadSince >= GONE_MS) this.phase = 'opening'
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
    this.unsent.compact(this.sending)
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
