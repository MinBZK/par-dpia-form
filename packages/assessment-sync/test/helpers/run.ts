import * as fc from 'fast-check'
import { expect } from 'vitest'
import * as Y from 'yjs'
import { hasRow, isInRow } from '../../src/entries.js'
import type { KeptEntry } from '../../src/entries.js'
import { readKept } from '../../src/kept.js'
import { rawText, rootsOf } from '../../src/layout.js'
import type { Unplaced } from '../../src/putBack.js'
import { removeInstance, setCompleted, setValue } from '../../src/write.js'
import { DAMAGED, MISFIT } from './damaged.js'
import type { Part, RoomModel } from './roomModel.js'
import type { StoredValue } from './serverModel.js'
import { answer, stateOf } from './states.js'
import { TabStorage } from './tabStorage.js'
import { settled } from './virtualClock.js'
import { vectorOf, World } from './world.js'
import type { Connection, Page, Travelling } from './world.js'

const TEXT = '9.1'
const ROW_TEXT = '2.1[1]/2.1.t'
const TEXTS = [TEXT, ROW_TEXT]
const VALUES = ['0.1', '2.1[1]/2.1.2'] as const
const STALE_MS = 10_000

const start = stateOf({
  '0.1': answer('begin'),
  '9.1': answer('begin '),
  '2.1': [
    { _index: 0, '2.1.t': answer('') },
    { _index: 1, '2.1.t': answer('rij '), '2.1.2': answer('begin') },
  ],
})

const pick = <T>(from: readonly T[], at: number): T | undefined => from[at % from.length]

/** When the last requests of a page arrive. */
type Arrival = (typeof ARRIVALS)[number] | 'late'
const ARRIVALS = ['before', 'after', 'never'] as const

/** Work of this age is in the storage: it goes there every two seconds. */
const KEPT_MS = 2_000

/** A character that was typed: in which answer, on which page and when. */
interface Typed {
  address: string
  on: Page
  at: number
}

/** A world, and what its people did in it, to compare with what is stored in the end. */
export class Run {
  readonly world: World
  /** Every character that was typed. No two are the same. */
  readonly typed = new Map<string, Typed>()
  /** Characters that were stored twice at some time. */
  private readonly doubled = new Set<string>()
  /** Characters that stood twice in a page when the host set the text aside. One of them can be stored. */
  private readonly twice = new Set<string>()
  /** Letters of the first text that someone took out, and in which tab. */
  readonly erased = new Map<string, TabStorage>()
  /** Characters that stood in a row when someone removed it. */
  readonly removed = new Set<string>()
  /** Characters of an answer that someone cleared when their page did not show its row any more. */
  readonly cleared = new Set<string>()
  /** Characters nobody had stored when the person who typed them removed the row they stood in. */
  readonly tookOut = new Map<string, TabStorage>()
  /** Characters that went with their page: nobody stored them, and its tab is closed or its storage did not have them. */
  readonly forgiven = new Set<string>()
  /** Characters whose page went the same way while its last request did arrive: nobody hears that a row was gone. */
  private readonly unheard = new Set<string>()
  /** Items on a list that a person is done with, or that went with their page. */
  private readonly dismissed = new Map<number, KeptEntry>()
  /** Work that only the last requests of its page had: its storage had no room. */
  private readonly entrusted: { work: readonly KeptEntry[]; last: readonly Travelling[] }[] = []
  /** Where and when a value was chosen, and what the person saw there. */
  readonly chosen = new Map<unknown, { on: Page; at: number; seen: unknown[] }>()
  /** Whether some timer ran late, or a clock was set. */
  isSlow = false
  /** Whether two tabs hold the same unsent work. */
  isDuplicated = false
  private next = 0x4e00

  private constructor(rooms: number) {
    this.world = new World(start, rooms)
  }

  /** Everyone has a page, and with live servers a connection to one of them. */
  static async start(users: string[], rooms: number): Promise<Run> {
    const run = new Run(rooms)
    for (const [at, user] of users.entries()) {
      const page = await run.world.page(user, TEXTS)
      if (rooms > 0) run.world.connect(page, at % rooms)
    }
    return run
  }

  get alive(): Page[] {
    return this.world.pages.filter((page) => page.isAlive)
  }

  /** Everything that ever was on a list. */
  private get listed(): Unplaced[] {
    return this.world.pages.flatMap(({ listed }) => [...listed.values()])
  }

  /** Whether work was refused twice in a row, and went to a list. */
  private get hasGivenUp(): boolean {
    return this.listed.some(({ reason }) => reason === 'update-refused')
  }

  private get mayDouble(): boolean {
    const { hasLostWork, hasStoredLate } = this.world
    return this.hasGivenUp || hasStoredLate || (this.isDuplicated && hasLostWork)
  }

  type(page: Page, address: string, at: number): void {
    if (!page.editors.has(address)) return
    const character = String.fromCodePoint(this.next++)
    this.typed.set(character, { address, on: page, at: this.world.clock.time })
    page.type(address, at, character)
  }

  /** The first character that was there from the start goes. */
  erase(page: Page): void {
    const text = page.editors.get(TEXT)?.value ?? ''
    const at = text.search(/[a-z ]/)
    if (at < 0) return
    this.erased.set(text[at] as string, page.storage)
    page.type(TEXT, at, '', 1)
  }

  choose(page: Page, address: string): void {
    if (!page.isOpen || !hasRow(page.client.doc, address)) return
    const value = `keuze ${this.next++}`
    const held = page.store.get(address)
    const shown = held?.kind === 'value' ? held.value : null
    const values = [shown]
    // A change that came in too early takes away what stood there, and what it puts there comes later.
    const before = page.before.get(address)
    if (shown === null && before?.kind === 'value' && page.client.doc.store.pendingStructs !== null) {
      values.push(before.value)
    }
    const seen = values.flatMap((value) => [value, ...(this.chosen.get(value)?.seen ?? [])])
    this.chosen.set(value, { on: page, at: this.world.clock.time, seen })
    setValue(page.client.doc, address, value)
  }

  /** An answer of someone else hides the question of the first text: what this tab typed there goes to the list. */
  setAside(page: Page): void {
    if (!page.isOpen) return
    const before = [...rawText(page.client.doc, TEXT)]
    const own = before.filter((character) => this.typed.get(character)?.on === page)
    for (const [at, character] of before.entries()) if (before.indexOf(character) < at) this.twice.add(character)
    const stored = this.world.server.text(TEXT)
    const isOfOther = (character: string): boolean =>
      stored.includes(character) && (this.typed.get(character)?.on.user ?? page.user) !== page.user
    const others = before.filter(isOfOther)
    page.client.setAside({ address: TEXT, reason: 'hidden', by: '0.1' })
    const text = rawText(page.client.doc, TEXT)
    const listed = page.list.map(({ entry }) => textOf(entry)).join('')
    for (const character of others) expect(text, `${character} is of someone else`).toContain(character)
    for (const character of own) {
      // Someone else wrote it as far as a new document says, or it was put back with words of others.
      const isBefore = (this.typed.get(character)?.at as number) <= page.replacedAt
      const mayStay = this.world.server.lineage !== 'lineage 1' && isBefore
      if (mayStay && text.includes(character)) continue
      expect(text.includes(character), `${character} is still there`).toBe(false)
      expect(listed.includes(character), `${character} was set aside`).toBe(true)
      this.erased.set(character, page.storage)
    }
  }

  /** The person is done with something that has no place. */
  dismiss(page: Page, at: number): void {
    const item = pick(page.list, at)
    if (item === undefined) return
    this.dismissed.set(item.id, item.entry)
    page.client.dismiss(item.id)
    expect(page.list).not.toContain(item)
  }

  /** The page goes away. What it sent last arrives before the next one opens, after it, much later, or never. */
  async reload(page: Page, arrival: Arrival): Promise<Page> {
    const { world } = this
    const room = page.connection?.room
    const last = this.leave(page)
    const arrive = async (): Promise<void> => {
      await world.cut(page, true)
      for (const travelling of last) world.arrive(travelling)
    }
    if (arrival === 'before') await arrive()
    if (arrival === 'never') await world.cut(page)
    if (arrival === 'late') {
      await world.leaveBehind(page)
      world.late.push(...last)
    }
    const next = world.visit(page.user, TEXTS, page.storage)
    if (room !== undefined && arrival !== 'never') world.connect(next, world.rooms.indexOf(room))
    await world.clock.advance(0)
    const open = world.of(next)
    if (open !== undefined) await world.deliver(open)
    if (arrival === 'after') await arrive()
    return next
  }

  /** What the page sent last. The work goes with the page when neither that nor the storage has it. */
  leave(page: Page): Travelling[] {
    const work = page.client.unsentWork()
    const last = page.end()
    if (page.client.status.kept) return last
    this.takeAlong(page)
    this.entrusted.push({ work, last })
    return last
  }

  /** The list of a page goes with it. */
  private takeAlong(page: Page): void {
    for (const { id, entry } of page.list) this.dismissed.set(id, entry)
  }

  private forgiveWork(work: readonly KeptEntry[], gone = this.forgiven): void {
    for (const entry of work) {
      for (const character of textOf(entry)) if (!baseOf(entry).includes(character)) gone.add(character)
    }
  }

  /** A tab is closed for good. What it sent last arrives, or not. */
  async close(page: Page, arrives: boolean): Promise<void> {
    const work = page.client.unsentWork()
    const last = page.end()
    this.takeAlong(page)
    await this.world.cut(page, arrives)
    if (arrives) for (const travelling of last) this.world.arrive(travelling)
    const isStored = areStored(last)
    // Nobody hears it when the row of a text turns out to be gone.
    this.forgiveWork(work.filter(({ address }) => !isStored || !hasRow(this.world.server.doc, address)))
    for (const [character, tab] of this.erased) if (tab === page.storage) this.erased.delete(character)
  }

  /** What a server could not store comes again from the tab that sent it, also after a reload. Unless that tab is gone. */
  forgive(parts: readonly Part[]): void {
    for (const { tab, message } of parts) {
      const { storage } = (tab as Connection).page
      if (this.alive.some((page) => page.storage === storage)) continue
      for (const character of charactersIn(message.update)) this.forgiven.add(character)
    }
  }

  /** The browser ends a page. What was not in the storage yet goes with it, unless a request brings it. */
  async kill(page: Page, arrives: boolean): Promise<void> {
    const { world } = this
    const { storage } = page
    const room = page.connection?.room
    const there = charactersKept(storage)
    const { unplaced } = readKept(storage.text, Infinity)
    for (const [character, { on }] of this.typed) {
      if (on.storage === storage && !there.has(character)) this.forgiven.add(character)
    }
    for (const [character, tab] of this.erased) if (tab === storage) this.erased.delete(character)
    for (const { id, entry } of page.list) {
      if (!unplaced.some((item) => item.id === id)) this.dismissed.set(id, entry)
    }
    const sent = page.kill()
    await world.cut(page, arrives)
    if (arrives) for (const travelling of sent) world.arrive(travelling)
    const next = world.visit(page.user, TEXTS, storage)
    if (room !== undefined) world.connect(next, world.rooms.indexOf(room))
    await world.clock.advance(0)
  }

  /** Everything arrives, and everyone hears of everything. */
  async finish(): Promise<void> {
    const { world } = this
    while (world.late.length > 0) world.arriveLate(0)
    for (const { work, last } of this.entrusted) this.forgiveWork(work, areStored(last) ? this.unheard : this.forgiven)
    while (world.ghosts.length > 0) world.haunt(0)
    for (const room of world.rooms) this.forgive(await world.flush(room))
    for (const page of this.alive) {
      page.isHidden = false
      page.storage.room = Infinity
      page.client.keep()
      if (page.hasSession && !page.storage.isBlocked) continue
      page.hasSession = true
      page.storage.isBlocked = false
      page.client.open()
    }
    for (let round = 0; round < 4; round++) {
      while (world.server.relayed.length > 0) await world.relay()
      for (const page of this.alive) page.client.retry()
      await world.quiet()
      // Long enough to see that what a colleague did is not going to be stored.
      if (world.rooms.length > 0) await world.pass(15)
    }
  }

  expectInStep(): void {
    for (const page of this.alive) page.expectInStep()
  }

  /** After every step: what a page says of its work is true at that moment too. */
  watch(): void {
    expect(this.world.server.gaps, 'a gap in a request').toBe(0)
    for (const page of this.alive) {
      const { kept, saved } = page.client.status
      if (kept && !page.storage.isBlocked) this.expectKept(page)
      if (page.isOpen && saved) this.expectSaved(page)
    }
    for (const [character, { address }] of this.typed) {
      if (this.world.server.text(address).split(character).length > 2) this.doubled.add(character)
    }
  }

  private expectKept(page: Page): void {
    expect(readKept(page.storage.text, Infinity).unplaced).toEqual(page.list)
    if (this.isSlow) return
    const there = charactersKept(page.storage)
    for (const [character, { on, at }] of this.typed) {
      if (on !== page || this.world.clock.time - at < KEPT_MS || there.has(character)) continue
      expect(this.isHandled(character), `${character} is not kept`).toBe(true)
    }
  }

  private expectSaved(page: Page): void {
    const listed = page.list.map(({ entry }) => textOf(entry)).join('')
    for (const [character, { on }] of this.typed) {
      if (on.storage !== page.storage || listed.includes(character)) continue
      expect(this.isHandled(character), `${character} is not saved`).toBe(true)
    }
  }

  /** Whether a character was stored at some time, or nobody has to keep it any more. */
  private isHandled(character: string): boolean {
    const { seen, dropped } = this.world.server
    const isGone = [seen, dropped, this.removed, this.forgiven].some((characters) => characters.has(character))
    const gone = [...this.dismissed.values(), ...this.entrusted.flatMap(({ work }) => work)]
    return isGone || gone.some((entry) => textOf(entry).includes(character))
  }

  /** Everyone holds what is stored, and nothing waits for anything. */
  expectConverged(): void {
    const { doc } = this.world.server
    expect(doc.store.pendingStructs).toBeNull()
    for (const page of this.alive) {
      expect(page.client.status).toEqual({ saved: true, failures: 0, kept: true, stopped: null })
      expect(vectorOf(page.client.doc)).toEqual(vectorOf(doc))
      const kept = page.list.length === 0 ? null : { works: [], unplaced: page.list }
      expect(page.storage.text && readKept(page.storage.text, Infinity)).toEqual(kept)
      for (const address of TEXTS) {
        expect(page.editors.get(address)?.value ?? '').toBe(this.world.server.text(address))
      }
    }
  }

  /**
   * Every typed character is stored once. One from a row that someone removed,
   * or that was refused twice, is in the list of whoever typed it. Unless it
   * was stored before the row went, or the remover had it in sight. After the
   * second refusal what is typed next goes with updates nobody has, so the
   * texts are put together by their words. It can stand there twice too when
   * two tabs hold it and what it builds on got lost, because each writes it
   * anew, and when a server stored it after its page had done so.
   */
  expectNothingLost(mayDouble = this.mayDouble): void {
    this.expectListsKept()
    this.expectRowsListed()
    this.expectListTrue()
    const dismissed = [...this.dismissed.values()].map(textOf).join('')
    // A list that someone else has says nothing to whoever typed it.
    const isListed = (character: string, { storage }: Page): boolean =>
      this.alive.some(
        (page) => page.storage === storage && page.list.some(({ entry }) => textOf(entry).includes(character)),
      )
    for (const [character, { address, on, at }] of this.typed) {
      const times = this.world.server.text(address).split(character).length - 1
      const { seen, dropped, goneRows } = this.world.server
      // Whoever removes a row takes along what is stored in it only when that is stored too.
      const wasStoredInRow = address === ROW_TEXT && seen.has(character)
      const isRowGone = goneRows.has('2.1[1]')
      const isElsewhere =
        dismissed.includes(character) ||
        isListed(character, on) ||
        this.cleared.has(character) ||
        (this.removed.has(character) && (isRowGone || !wasStoredInRow)) ||
        this.forgiven.has(character) ||
        (this.unheard.has(character) && dropped.has(character)) ||
        (wasStoredInRow && isRowGone)
      if (times === 0) expect(isElsewhere, `${character} is gone`).toBe(true)
      if (!this.doubled.has(character)) continue
      const isMarked = this.world.pages.some(({ checkedAt }) => (checkedAt.get(address) ?? 0) >= at)
      expect(mayDouble && isMarked, `${character} stood there twice, and stands there ${times} times`).toBe(true)
    }
  }

  /**
   * What a person took out is not on their list while it is stored as well.
   * Unless they are asked to look at it from then on, or a put back text had it
   * before: twice in their own page, or in the page of someone else who sends it later.
   */
  private expectListTrue(): void {
    for (const page of this.alive) {
      const rows = page.list.flatMap(({ entry }) => (entry.kind === 'row' && !entry.mine ? [entry] : []))
      for (const { entry, reason } of page.list) {
        const isOfRow = reason === 'changed' && rows.some(({ address }) => isInRow(entry.address, address))
        if (reason !== 'hidden' && !isOfRow) continue
        const stored = this.world.server.text(entry.address)
        for (const character of textOf(entry)) {
          const typed = this.typed.get(character)
          if (typed === undefined || baseOf(entry).includes(character) || !stored.includes(character)) continue
          // A removed row is listed as the person saw it, with what a colleague had typed in it.
          if (isOfRow && typed.on.storage !== page.storage) continue
          const isMarked = this.world.pages.some(({ storage, checkedAt }) => {
            const isOwn = storage === page.storage && !this.twice.has(character)
            return (checkedAt.get(entry.address) ?? 0) >= (isOwn ? entry.since : typed.at)
          })
          expect(isMarked, `${character} is on a list, and stored`).toBe(true)
        }
      }
    }
  }

  /** When a removed row stays because of someone else, a list has what the remover had typed in it too. */
  expectRowsListed(): void {
    const { seen, doc } = this.world.server
    // A later removal of the row did succeed.
    if (!rootsOf(doc).instances.has('2.1[1]')) return
    for (const { storage, listed } of this.world.pages) {
      if (![...listed.values()].some(({ entry }) => entry.kind === 'row' && !entry.mine)) continue
      const there = this.listed.map(({ entry }) => textOf(entry)).join('')
      for (const [character, tab] of this.tookOut) {
        if (tab !== storage || seen.has(character) || this.forgiven.has(character)) continue
        expect(there.includes(character), `${character} went with a row that is there`).toBe(true)
      }
    }
  }

  /** What was on the list of a page is on the list of the page that is in its tab now, until someone is done with it. */
  private expectListsKept(): void {
    for (const { storage, list } of this.alive) {
      const pages = this.world.pages.filter((page) => page.storage === storage)
      const ids = new Set(pages.flatMap(({ listed }) => [...listed.keys()]))
      const missing = [...ids].filter((id) => !this.dismissed.has(id) && !list.some((item) => item.id === id))
      expect(missing).toEqual([])
    }
  }

  /** What someone took out of a text stays out, or a list says so. After a second refusal words can bring it back. */
  expectNothingBack(): void {
    if (this.hasGivenUp) return
    const text = this.world.server.text(TEXT)
    const entries = this.listed.map(({ entry }) => entry)
    for (const character of this.erased.keys()) {
      const isListed = entries.some((entry) => baseOf(entry).includes(character) && !textOf(entry).includes(character))
      if (!isListed) expect(text).not.toContain(character)
    }
  }

  /**
   * A value that waited too long takes the place of one its person saw. Or of
   * one that was stored right after its page had a look. What an earlier page
   * kept goes out in a request of its own, and what replaces it, puts back what
   * stood there or removes its row, right behind it. Or from another tab that
   * took over the same.
   */
  expectNoBlindWrites(): void {
    const { values } = this.world.server
    for (const [at, { address, by, from, to, sender }] of values.entries()) {
      const choice = this.chosen.get(to)
      if (choice === undefined || sender.sentAt - choice.at <= STALE_MS || choice.seen.includes(from)) continue
      // Over a choice of their own, in the same page.
      if (this.chosen.get(from)?.on === choice.on) continue
      const next = values.slice(at + 1).find((other) => other.address === address)
      if (next !== undefined && next.from === to && (next.by === by || next.to === null)) continue
      const replaced = values.slice(0, at).findLast((other) => other.address === address)
      if (replaced !== undefined && replaced.by === by && replaced.from === to) continue
      const what = `${String(to)} over ${String(from)}`
      const hasHeard = (value: StoredValue): boolean =>
        sender.heard.has(value) || sender.parts?.some((part) => part.values.includes(value)) === true
      expect(replaced === undefined || hasHeard(replaced), what).toBe(false)
      expect(sender.sentAt - sender.lookedAt, what).toBeLessThanOrEqual(STALE_MS)
    }
  }
}

const textOf = (entry: KeptEntry): string =>
  entry.kind === 'answer' && entry.mine?.kind === 'text' ? entry.mine.value : ''

const baseOf = (entry: KeptEntry): string =>
  entry.kind === 'answer' && entry.base?.kind === 'text' ? entry.base.value : ''

const areStored = (last: readonly Travelling[]): boolean =>
  last.length > 0 && last.every(({ answer }) => answer?.status === 'ok')

const charactersIn = (update: Uint8Array): string[] =>
  Y.decodeUpdate(update).structs.flatMap((struct) =>
    struct instanceof Y.Item && struct.content instanceof Y.ContentString ? [...struct.content.str] : [],
  )

/** What a next page finds in the storage. */
function charactersKept({ text }: TabStorage): Set<string> {
  const { works, unplaced } = readKept(text, Infinity)
  const entries = [...works.flatMap((work) => work.entries), ...unplaced.map(({ entry }) => entry)]
  const updates = works.flatMap((work) => work.updates)
  return new Set([...entries.flatMap((entry) => [...textOf(entry)]), ...updates.flatMap(charactersIn)])
}

type Act = (run: Run, page: Page, a: number, b: number) => void | Promise<void>

/** What can happen, each with two numbers that say where or how. */
const acts = {
  type: (run, page, a, b) => run.type(page, b % 4 === 0 ? ROW_TEXT : TEXT, a),
  erase: (run, page, a) => {
    if (a % 2 === 0) run.erase(page)
  },
  choose: (run, page, _a, b) => run.choose(page, VALUES[b % 2] as string),
  complete: (_run, page) => {
    if (page.isOpen) setCompleted(page.client.doc, '0', !rootsOf(page.client.doc).completed.has('0'))
  },
  removeRow: (run, page) => {
    if (!page.isOpen) return
    // Without the row this clears the whole answer, also what came in from others since.
    if (!hasRow(page.client.doc, ROW_TEXT))
      for (const [character, { address }] of run.typed) if (address === ROW_TEXT) run.cleared.add(character)
    // The document can hold a text of the row that no editor shows any more.
    for (const character of rawText(page.client.doc, ROW_TEXT)) {
      run.removed.add(character)
      const isStored = run.world.server.seen.has(character)
      if (run.typed.get(character)?.on === page && !isStored) run.tookOut.set(character, page.storage)
    }
    removeInstance(page.client.doc, '2.1', 1)
  },
  wait: (run, _page, a) => run.world.clock.advance([0, 200, 800, 2_500][a % 4] as number),
  waitLong: (run) => run.world.clock.advance(STALE_MS + 2_000),
  arrive: (run, page) => {
    const travelling = run.world.of(page)
    if (travelling !== undefined) run.world.arrive(travelling)
  },
  deliver: async (run, page) => {
    const travelling = run.world.of(page)
    if (travelling !== undefined) await run.world.deliver(travelling)
  },
  lose: async (run, page, a) => {
    const travelling = run.world.of(page)
    if (travelling === undefined) return
    if (a % 2 === 0) run.world.arrive(travelling)
    await run.world.lose(travelling)
  },
  /** The page gives up on a request that is still on its way. */
  delay: async (run, page) => {
    const travelling = run.world.of(page)
    if (travelling !== undefined) await run.world.delay(travelling)
  },
  arriveLate: (run, _page, a) => run.world.arriveLate(a),
  refuse: async (run, page) => {
    const travelling = run.world.of(page)
    if (travelling?.request?.update === undefined || travelling.answer !== null) return
    travelling.answer = { status: 'refused', problem: 'update-refused' }
    await run.world.deliver(travelling)
  },
  relay: (run, _page, a) => run.world.relay(a % Math.max(1, run.world.server.relayed.length)),
  dropRelay: (run) => void run.world.server.relayed.shift(),
  /** A change that is handed on, or the answer to a request that did arrive, is no use. */
  garble: async (run, page, a, b) => {
    const update = pick([...DAMAGED.map(([, damaged]) => damaged), MISFIT], a) as Uint8Array
    const { lineage, seq } = run.world.server
    if (b % 4 === 0) page.client.receive({ lineage, seq: seq + (b % 3), update })
    if (b % 4 === 2 && page.connection !== null) page.hearRoad({ type: 'update', lineage, update })
    const travelling = run.world.of(page)
    if (b % 2 === 0 || travelling === undefined) return
    run.world.arrive(travelling)
    const { answer } = travelling
    if (answer?.status !== 'ok') return
    travelling.answer = 'state' in answer ? { ...answer, state: update } : { ...answer, update }
    travelling.stored = []
    await run.world.deliver(travelling)
  },
  dismiss: (run, page, a) => run.dismiss(page, a),
  setAside: (run, page) => run.setAside(page),
  pull: (_run, page) => page.client.pull(),
  retry: (_run, page) => page.client.retry(),
  reload: async (run, page, a, b) => {
    if (a % 3 > 0) run.type(page, TEXT, a)
    await run.reload(page, pick(ARRIVALS, b) as Arrival)
  },
  reloadLate: async (run, page, a) => {
    if (a % 3 > 0) run.type(page, TEXT, a)
    await run.reload(page, 'late')
  },
  keep: (_run, page) => page.client.keep(),
  sleep: async (run, _page, a) => {
    run.world.clock.sleep([3_000, 6_000, 12_000, 3_600_000][a % 4] as number)
    await run.world.clock.advance(0)
  },
  kill: (run, page, a, b) => {
    run.type(page, TEXT, a)
    return run.kill(page, b % 2 === 0)
  },
  hide: (run, page) => {
    page.isHidden = !page.isHidden
    run.isSlow = true
  },
  setClock: (run, _page, a) => {
    run.world.clock.set([-3_600_000, 3_600_000, -5_000, 60_000][a % 4] as number)
    run.isSlow = true
  },
  fill: (_run, page, a) => void (page.storage.room = [0, 300, 1_500, Infinity][a % 4] as number),
  block: (_run, page) => void (page.storage.isBlocked = true),
  duplicate: async (run, page, a) => {
    run.type(page, TEXT, a)
    if (run.alive.length >= 5) return
    run.world.visit(page.user, TEXTS, new TabStorage(page.storage.text))
    run.isDuplicated ||= page.storage.text !== null
  },
  back: async (run, page, a, b) => {
    run.type(page, TEXT, a)
    const hadRoad = page.connection !== null
    const between = await run.reload(page, pick(ARRIVALS, b) as Arrival)
    if (a % 2 === 0) run.type(between, TEXT, a)
    await run.world.clock.advance(800)
    const travelling = run.world.of(between)
    if (travelling !== undefined && a % 3 !== 0) await run.world.deliver(travelling)
    for (const last of run.leave(between)) if (b % 2 === 0) run.world.arrive(last)
    await run.world.cut(between, b % 2 === 0)
    page.isAlive = true
    page.client.open()
    if (hadRoad) page.hearRoad({ type: 'closed' })
    run.type(page, TEXT, b)
  },
  expire: (_run, page) => {
    page.hasSession = false
  },
  logIn: async (run, page, a) => {
    if (page.hasSession) return
    page.hasSession = true
    if (a % 2 === 0) page.client.open()
    else await run.reload(page, 'never')
  },
  /** Two people in one place: the second one types right behind what the first one just did. */
  together: async (run, page, a, b) => {
    const other = pick(run.alive, a + 1) as Page
    run.type(page, TEXT, a)
    const character = [...run.typed.keys()].at(-1) as string
    await run.world.clock.advance(100)
    while (page.connection?.carry());
    while (other.connection?.deliver());
    await settled()
    run.type(other, TEXT, (other.editors.get(TEXT)?.value ?? '').indexOf(character) + 1)
    await run.world.clock.advance(b % 3 === 0 ? 0 : 100)
    if (b % 2 === 0) while (other.connection?.carry());
  },
  /** The answer to a pull says that work is stored before the road does. */
  overtake: async (run, page, a, b) => {
    run.type(page, TEXT, a)
    await run.world.clock.advance(0)
    run.type(page, TEXT, a + 1)
    run.erase(page)
    if (b % 3 > 0) page.client.keep()
    await run.world.clock.advance(100)
    run.type(page, TEXT, b)
    await run.world.clock.advance(100)
    const { connection } = page
    while (connection?.carry());
    if (connection !== null) run.forgive(await run.world.flush(connection.room))
    page.client.pull()
    await run.world.clock.advance(0)
    const travelling = run.world.of(page)
    if (travelling !== undefined) await run.world.deliver(travelling)
  },
  /** Someone removes a row while two others type in it. The server stores what the first of them typed, and refuses the removal. */
  refuseRemoval: async (run, page, a, b) => {
    const { alive, world } = run
    const [remover, third] = alive.filter((one) => one !== page)
    const room = page.connection?.room
    if (remover === undefined || third === undefined || room === undefined) return
    // Nobody can remove a row that their page does not show.
    if (!remover.isOpen || !hasRow(remover.client.doc, ROW_TEXT)) return
    acts.removeRow(run, remover)
    run.type(page, ROW_TEXT, a)
    await world.clock.advance(100)
    while (page.connection?.carry());
    run.forgive(await world.flush(room))
    while (third.connection?.deliver());
    await settled()
    run.type(third, ROW_TEXT, b)
    while (remover.connection?.carry());
    for (const part of room.queue) if (part.tab === remover.connection) part.problem = 'update-refused'
    while (third.connection?.deliver());
    await settled()
  },
  /** A colleague hears that the row is gone before the one who types in it does, and hands on what that clears. */
  clearAfter: async (run, page, a, b) => {
    const { world } = run
    const others = run.alive.filter((one) => one !== page && one.connection?.room === page.connection?.room)
    const other = pick(others, a)
    if (other === undefined) return
    const hear = async (one: Page): Promise<void> => {
      while (one.connection?.deliver());
      await world.clock.advance(0)
      const travelling = world.of(one)
      if (travelling !== undefined) await world.deliver(travelling)
    }
    for (const one of [page, other]) await hear(one)
    run.type(page, ROW_TEXT, a)
    await world.clock.advance(100)
    while (page.connection?.carry());
    await hear(other)
    world.server.write((doc) => removeInstance(doc, '2.1', 1))
    other.client.pull()
    await hear(other)
    await world.clock.advance(100)
    while (other.connection?.carry());
    while (page.connection?.deliver());
    await settled()
    if (b % 2 === 0) run.type(page, ROW_TEXT, b)
  },
  carry: (_run, page) => void page.connection?.carry(),
  hear: async (_run, page) => {
    page.connection?.deliver()
    await settled()
  },
  flush: async (run, _page, a) => run.forgive(await run.world.flush(pick(run.world.rooms, a) as RoomModel)),
  connect: (run, page, a) => {
    if (page.connection === null) run.world.connect(page, a % run.world.rooms.length)
  },
  cut: (run, page, a) => run.world.cut(page, a % 2 === 0),
  /** The page has another connection, or none, while the server still reads the previous one. */
  leaveBehind: async (run, page, a, b) => {
    const { connection } = page
    if (connection === null) return
    const again = (): void => run.world.connect(page, run.world.rooms.indexOf(connection.room))
    if (a % 3 === 0) {
      // Nobody told the page that the previous one closed.
      run.world.ghosts.push(connection)
      again()
    } else {
      await run.world.leaveBehind(page)
      if (b % 2 === 0) again()
    }
  },
  haunt: (run, _page, a) => run.world.haunt(a),
  /** A server stops, sometimes after it stored a part of what waited. */
  crash: async (run, _page, a, b) => {
    run.forgive(await run.world.crash(pick(run.world.rooms, a) as RoomModel, b % 4))
  },
  /** One of the messages that wait is not going to be stored. */
  reject: (run, _page, a, b) => {
    const part = pick((pick(run.world.rooms, a) as RoomModel).queue, b)
    if (part !== undefined) part.problem = 'update-refused'
  },
  /** Someone sends an update that says it comes from this tab. */
  impostor: (run, page, a, b) => {
    if (!page.isOpen || page.connection === null) return
    const doc = b % 2 === 0 ? run.world.server.doc : new Y.Doc()
    doc.clientID = page.client.doc.clientID
    doc.getText(`t:${TEXT}`).insert(0, 'abcdefgh'.slice(a % 8))
    page.hearRoad({ type: 'update', lineage: run.world.server.lineage, update: Y.encodeStateAsUpdate(doc) })
  },
  close: async (run, page, a, b) => {
    run.type(page, TEXT, a)
    if (run.alive.length > 1) await run.close(page, b % 2 === 0)
  },
  rebuild: async (run, page, a, b) => {
    run.type(page, TEXT, a)
    const travelling = run.world.of(page)
    if (travelling !== undefined && b % 2 === 0) {
      run.world.arrive(travelling)
      await run.world.lose(travelling)
    }
    run.world.server.rebuild()
  },
} satisfies Record<string, Act>

type Step = [act: keyof typeof acts, who: number, a: number, b: number]
export type Weights = Partial<Record<keyof typeof acts, number>>

const usual: Weights = { type: 9, erase: 2, choose: 2, complete: 1, wait: 6, arrive: 2, deliver: 7, relay: 3, pull: 1 }

export async function play(users: string[], steps: Step[], rooms = 0): Promise<Run> {
  const run = await Run.start(users, rooms)
  for (const [act, who, a, b] of steps) {
    await acts[act](run, pick(run.alive, who) as Page, a, b)
    run.expectInStep()
    run.watch()
  }
  await run.finish()
  run.expectInStep()
  run.watch()
  return run
}

/** Who types where, and which of the others hear of it before they type themselves. */
export type Turn = [who: number, at: number, heardBy: number]

/**
 * People type through each other, and a server stops after it stored a part of
 * that. Everyone is still there, so nobody waits for what never comes.
 */
export async function playStop(users: string[], turns: Turn[], stored: number, seconds: number): Promise<Run> {
  const run = await Run.start(users, 1)
  const { world, alive } = run
  // Past the looks that a page takes after an open.
  await world.pass(12)
  for (const [who, at, heardBy] of turns) {
    const page = pick(alive, who) as Page
    run.type(page, TEXT, at)
    await world.clock.advance(100)
    while (page.connection?.carry());
    for (const [number, other] of alive.entries()) {
      if ((heardBy >> number) % 2 === 1) while (other.connection?.deliver());
    }
    await settled()
  }
  await world.crash(world.rooms[0] as RoomModel, stored)
  await world.pass(seconds)
  return run
}

/** What one person does: type at some place, or reload the page, or choose something. */
export type Beat = [who: number, at: number, what: number]

/**
 * People type through each other without a pause, reload and choose, while
 * nothing can be stored for the first `failing` milliseconds. Gives back how long the
 * slowest character took to get stored, from the moment that storing worked.
 */
export async function playFailing(users: string[], beats: Beat[], failing: number): Promise<number> {
  const run = await Run.start(users, 1)
  const { world } = run
  const room = world.rooms[0] as RoomModel
  await world.pass(12)
  const from = world.clock.time + failing
  const waiting = new Map<string, number>()
  let slowest = 0
  for (const [beat, [who, at, what]] of beats.entries()) {
    const page = pick(run.alive, who) as Page
    if (what === 0) await run.reload(page, 'never')
    else if (what === 1) run.choose(page, VALUES[at % 2] as string)
    else run.type(page, TEXT, at)
    await world.clock.advance(125)
    const isFailing = world.clock.time < from
    for (const one of run.alive) {
      if (one.connection === null) world.connect(one)
      while (one.connection?.carry());
    }
    if (isFailing) await world.failToStore(room)
    else if (beat % 8 === 0) room.flush()
    for (const one of run.alive) while (one.connection?.deliver());
    await settled()
    for (const travelling of beat % 4 === 0 ? [...world.requests] : []) {
      if (isFailing && travelling.request?.update !== undefined) await world.lose(travelling)
      else await world.deliver(travelling)
    }
    while (world.server.relayed.length > 0) await world.relay()
    for (const [character, typed] of run.typed) {
      if (world.server.seen.has(character)) waiting.delete(character)
      else waiting.set(character, Math.max(typed.at, from))
    }
    for (const since of waiting.values()) slowest = Math.max(slowest, world.clock.time - since)
  }
  await run.finish()
  run.expectNothingLost(true)
  return slowest
}

export const stepsWith = (more: Weights): fc.Arbitrary<Step[]> => {
  const kinds = Object.entries({ ...usual, ...more }).map(([act, weight]) => ({
    weight,
    arbitrary: fc.constant(act as keyof typeof acts),
  }))
  const small = fc.nat({ max: 11 })
  return fc.array(fc.tuple(fc.oneof(...kinds), small, small, small), { minLength: 10, maxLength: 60, size: 'max' })
}
