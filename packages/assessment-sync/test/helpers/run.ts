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
import { answer, stateOf } from './states.js'
import { TabStorage } from './tabStorage.js'
import { vectorOf, World } from './world.js'
import type { Page, Travelling } from './world.js'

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
  readonly world = new World(start)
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
  /** Characters nobody had stored when the person who typed them removed the row they stood in. */
  readonly tookOut = new Map<string, TabStorage>()
  /** Characters that went with their page: its last request did not arrive, and its storage did not have them. */
  readonly forgiven = new Set<string>()
  /** Characters whose page went the same way while its last request did arrive: nobody hears that a row was gone. */
  private readonly unheard = new Set<string>()
  /** Items on a list that a person is done with, or that went with their page. */
  private readonly dismissed = new Map<number, KeptEntry>()
  /** Where and when a value was chosen, and what the person saw there. */
  readonly chosen = new Map<unknown, { on: Page; at: number; seen: unknown[] }>()
  /** Whether some timer ran late, or a clock was set. */
  isSlow = false
  private next = 0x4e00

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

  type(page: Page, address: string, at: number): void {
    if (!page.editors.has(address)) return
    const character = String.fromCodePoint(this.next++)
    this.typed.set(character, { address, on: page, at: this.world.clock.time })
    page.type(address, at, character)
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
    const last = this.leave(page, arrival !== 'never')
    if (arrival === 'before') for (const travelling of last) world.arrive(travelling)
    if (arrival === 'late') world.late.push(...last)
    const next = world.visit(page.user, TEXTS, page.storage)
    await world.clock.advance(0)
    const open = world.of(next)
    if (open !== undefined) await world.deliver(open)
    if (arrival === 'after') for (const travelling of last) world.arrive(travelling)
    return next
  }

  /** What the page sent last. The work goes with the page when neither that nor the storage has it. */
  leave(page: Page, willArrive: boolean): Travelling[] {
    const work = page.client.unsentWork()
    const last = page.end()
    if (page.client.status.kept) return last
    for (const { id, entry } of page.list) this.dismissed.set(id, entry)
    const gone = willArrive && last.length > 0 ? this.unheard : this.forgiven
    for (const entry of work) {
      for (const character of textOf(entry)) if (!baseOf(entry).includes(character)) gone.add(character)
    }
    return last
  }

  /** The browser ends a page. What was not in the storage yet goes with it, unless a request brings it. */
  async kill(page: Page, arrives: boolean): Promise<void> {
    const { world } = this
    const { storage } = page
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
    if (arrives) for (const travelling of sent) world.arrive(travelling)
    world.visit(page.user, TEXTS, storage)
    await world.clock.advance(0)
  }

  /** Everything arrives, and everyone hears of everything. */
  async finish(): Promise<void> {
    const { world } = this
    while (world.late.length > 0) world.arriveLate(0)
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
    return isGone || [...this.dismissed.values()].some((entry) => textOf(entry).includes(character))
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
   * texts are put together by their words.
   */
  expectNothingLost(mayDouble = this.hasGivenUp): void {
    this.expectListsKept()
    this.expectRowsListed()
    this.expectListTrue()
    const listed = [...this.alive.flatMap(({ list }) => list.map(({ entry }) => entry)), ...this.dismissed.values()]
      .map(textOf)
      .join('')
    for (const [character, { address, at }] of this.typed) {
      const times = this.world.server.text(address).split(character).length - 1
      const isElsewhere =
        listed.includes(character) ||
        this.removed.has(character) ||
        this.forgiven.has(character) ||
        (this.unheard.has(character) && this.world.server.dropped.has(character)) ||
        (address === ROW_TEXT && this.world.server.seen.has(character))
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
      expect(replaced === undefined || sender.heard.has(replaced), what).toBe(false)
      expect(sender.sentAt - sender.lookedAt, what).toBeLessThanOrEqual(STALE_MS)
    }
  }
}

const textOf = (entry: KeptEntry): string =>
  entry.kind === 'answer' && entry.mine?.kind === 'text' ? entry.mine.value : ''

const baseOf = (entry: KeptEntry): string =>
  entry.kind === 'answer' && entry.base?.kind === 'text' ? entry.base.value : ''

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
    const text = page.editors.get(TEXT)?.value ?? ''
    const at = text.search(/[a-z ]/)
    if (at < 0 || a % 2 !== 0) return
    run.erased.set(text[at] as string, page.storage)
    page.type(TEXT, at, '', 1)
  },
  choose: (run, page, _a, b) => run.choose(page, VALUES[b % 2] as string),
  complete: (_run, page) => {
    if (page.isOpen) setCompleted(page.client.doc, '0', !rootsOf(page.client.doc).completed.has('0'))
  },
  removeRow: (run, page) => {
    if (!page.isOpen) return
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
    if (b % 2 === 0) page.client.receive({ lineage, seq: seq + (b % 3), update })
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
    if (run.alive.length < 5) run.world.visit(page.user, TEXTS, new TabStorage(page.storage.text))
  },
  back: async (run, page, a, b) => {
    run.type(page, TEXT, a)
    const between = await run.reload(page, pick(ARRIVALS, b) as Arrival)
    if (a % 2 === 0) run.type(between, TEXT, a)
    await run.world.clock.advance(800)
    const travelling = run.world.of(between)
    if (travelling !== undefined && a % 3 !== 0) await run.world.deliver(travelling)
    for (const last of run.leave(between, b % 2 === 0)) if (b % 2 === 0) run.world.arrive(last)
    page.isAlive = true
    page.client.open()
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

export type Weights = Partial<Record<keyof typeof acts, number>>

const usual: Weights = { type: 9, erase: 2, choose: 2, complete: 1, wait: 6, arrive: 2, deliver: 7, relay: 3, pull: 1 }

export async function play(users: string[], steps: [keyof typeof acts, number, number, number][]): Promise<Run> {
  const run = new Run()
  for (const user of users) await run.world.page(user, TEXTS)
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

export const stepsWith = (more: Weights): fc.Arbitrary<[keyof typeof acts, number, number, number][]> => {
  const kinds = Object.entries({ ...usual, ...more }).map(([act, weight]) => ({
    weight,
    arbitrary: fc.constant(act as keyof typeof acts),
  }))
  const small = fc.nat({ max: 11 })
  return fc.array(fc.tuple(fc.oneof(...kinds), small, small, small), { minLength: 10, maxLength: 60, size: 'max' })
}
