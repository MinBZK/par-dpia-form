import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { KeptEntry } from '../../src/entries.js'
import { readKept, writeKept } from '../../src/kept.js'
import type { Kept, KeptWork } from '../../src/kept.js'
import type { Unplaced } from '../../src/putBack.js'
import { TabStorage } from '../helpers/tabStorage.js'

const docWith = (typed: string): Y.Doc => {
  const doc = new Y.Doc()
  doc.getText('9.1').insert(0, typed)
  return doc
}
const text = (value: string): { kind: 'text'; value: string } => ({ kind: 'text', value })
const entry = (address: string, base: string, mine: string): KeptEntry => ({
  kind: 'answer',
  address,
  since: 5,
  base: text(base),
  mine: text(mine),
})
const update = Y.encodeStateAsUpdate(docWith('ÿ\u0000é'))
const work = (more: Partial<KeptWork> = {}): KeptWork => ({
  lineage: 'een',
  updates: [update],
  relayed: [{ update, since: 2 }],
  isRefused: false,
  sentAt: 4,
  entries: [entry('9.1', 'a', 'b'), { kind: 'completed', address: '2', since: 3, mine: true }],
  ...more,
})
const kept = (works: KeptWork[], unplaced: Unplaced[] = []): Kept => ({ works, unplaced })
const NOTHING = kept([])
const LIST: readonly Unplaced[] = [
  { id: 7, entry: entry('9.1', 'a', 'b'), reason: 'changed', stored: text('c') },
  { id: 8, entry: { kind: 'row', address: '2.1[1]', since: 5, mine: false }, reason: 'changed', stored: {} },
  { id: 9, entry: { kind: 'completed', address: '2', since: 5, mine: true }, reason: 'too-large', stored: false },
  { id: 10, entry: entry('2.1[1]/2.1.t', 'a', 'b'), reason: 'gone', stored: null },
  { id: 11, reason: 'hidden', by: '0.1', entry: entry('9.1', 'a', 'b'), stored: null },
]

/** Instead of what colleagues did: it says that there was something. */
const NO_UPDATE = Y.encodeStateAsUpdate(new Y.Doc())

const NOW = 1_000

describe('kept work', () => {
  it('is read the way it was written, bytes included', () => {
    const storage = new TabStorage()
    const large = Y.encodeStateAsUpdate(
      docWith(Array.from({ length: 50_000 }, (_, at) => String.fromCharCode(at % 5000)).join('')),
    )
    const all = kept([work(), work({ lineage: 'twee', updates: [large, update], entries: [] })], [...LIST])
    expect(writeKept(storage, all)).toEqual({ text: storage.text, isWhole: true })
    expect(readKept(storage.read(), NOW)).toEqual(all)
  })

  it('is nothing when there is nothing, or nothing this version reads', () => {
    expect(readKept(null, NOW)).toEqual(NOTHING)
    expect(readKept('geen json', NOW)).toEqual(NOTHING)
    expect(readKept('null', NOW)).toEqual(NOTHING)
    expect(readKept(JSON.stringify({ format: 2, works: [], unplaced: LIST }), NOW)).toEqual(NOTHING)
    expect(readKept('{"format":1}', NOW)).toEqual(NOTHING)
    expect(readKept('{"format":1,"works":[null,5,{"updates":["geen base64!"]}]}', NOW)).toEqual(NOTHING)
  })

  it('goes without updates that are damaged, and keeps the entries', () => {
    const whole = Buffer.from(update).toString('base64')
    const relay = { update: whole, since: 2 }
    for (const updates of [['geen base64!'], [whole, 'AQEB'], [whole.slice(0, 4)], [5], 'x', null]) {
      const text = JSON.stringify({
        format: 1,
        works: [
          { ...work(), updates, relayed: [relay] },
          {
            ...work(),
            updates: [whole],
            relayed: Array.isArray(updates) ? updates.map((one) => ({ ...relay, update: one })) : updates,
          },
        ],
      })
      expect(readKept(text, NOW)).toEqual(kept([work({ updates: [] }), work({ relayed: [] })]))
    }
    for (const relayed of [[null, relay], [5], [whole]]) {
      const text = JSON.stringify({ format: 1, works: [{ ...work(), updates: [whole], relayed }] })
      expect(readKept(text, NOW)).toEqual(kept([work({ relayed: [] })]))
    }
  })

  it('goes without entries that are damaged', () => {
    const since = 5
    const good: KeptEntry[] = [
      { kind: 'answer', address: '0.1', since, base: null, mine: { kind: 'raw', raw: 7 } },
      { kind: 'answer', address: '0.1', since, mine: { kind: 'value', value: ['a'] } },
      { kind: 'row', address: '2.1[1]', since, base: { '2.1[1]/2.1.t': text('a') }, mine: false },
      { kind: 'row', address: '2.1[1]', since, base: null, mine: true },
      { kind: 'row', address: '2.1[2]', since, base: null, mine: false, lost: { '2.1[2]/2.1.t': text('a') } },
      { kind: 'completed', address: '2', since, mine: true },
      { kind: 'left', address: '9.1', since },
    ]
    const damaged = [
      null,
      'x',
      {},
      { ...good[0], since: 'gisteren' },
      { ...good[0], address: 5 },
      { ...good[0], address: 'geen adres' },
      { ...good[0], kind: 'iets' },
      { ...good[0], mine: undefined },
      { ...good[0], mine: 'a' },
      { ...good[0], mine: { kind: 'text', value: 5 } },
      { ...good[0], mine: { kind: 'value' } },
      { ...good[0], mine: { kind: 'iets', value: 'a' } },
      { ...good[0], base: 5 },
      { ...good[2], address: '2.1' },
      { ...good[2], base: 5 },
      { ...good[2], base: { '2.1[1]/2.1.t': 5 } },
      { ...good[2], mine: 'ja' },
      { ...good[4], lost: { '2.1[2]/2.1.t': 5 } },
      { ...good[5], address: 'geen taak' },
      { ...good[5], mine: null },
      { ...good[6], address: '' },
    ]
    const text1 = JSON.stringify({
      format: 1,
      works: [{ ...work({ updates: [], relayed: [] }), entries: [...damaged, ...good] }],
    })
    expect(readKept(text1, NOW)).toEqual(kept([work({ updates: [], relayed: [], entries: good })]))
  })

  it('goes without damaged notes on what can hold words of others, and keeps the work', () => {
    const good = { address: '9.1', client: 70_000, from: 0, to: 5 }
    const read = (mixed: unknown): Kept =>
      readKept(JSON.stringify({ format: 1, works: [{ ...work({ updates: [], relayed: [] }), mixed }] }), NOW)
    expect(read([null, { ...good, to: 'x' }, { ...good, address: 5 }, good])).toEqual(
      kept([work({ updates: [], relayed: [], mixed: [good] })]),
    )
    for (const mixed of [[], [null], 5, 'x', null])
      expect(read(mixed)).toEqual(kept([work({ updates: [], relayed: [] })]))
  })

  it('calls work old that says it was made later than now', () => {
    const one = entry('9.1', 'a', 'b')
    const storage = new TabStorage()
    writeKept(storage, kept([work({ entries: [one] })]))
    expect(readKept(storage.text, 5)).toEqual(kept([work({ entries: [one] })]))
    expect(readKept(storage.text, 4)).toEqual(kept([work({ entries: [{ ...one, since: 0 }] })]))
  })

  it('has sent nothing after now, and nothing at all when that time is damaged', () => {
    const storage = new TabStorage()
    writeKept(storage, kept([work({ sentAt: 7 })]))
    expect(readKept(storage.text, 7)).toEqual(kept([work({ sentAt: 7 })]))
    expect(readKept(storage.text, 6)).toMatchObject(kept([work({ sentAt: 6 })]))
    for (const sentAt of [undefined, null, 'x']) {
      const text = JSON.stringify({ format: 1, works: [{ ...work({ updates: [], relayed: [] }), sentAt }] })
      expect(readKept(text, NOW)).toEqual(kept([work({ updates: [], relayed: [], sentAt: 0 })]))
    }
  })

  it('keeps since when it waits for a colleague, and calls that long ago when the time is damaged', () => {
    const storage = new TabStorage()
    const waiting = (since: number): Kept => kept([work({ aheadSince: since, relayed: [{ update, since }] })])
    writeKept(storage, waiting(7))
    expect(readKept(storage.text, 7)).toEqual(waiting(7))
    expect(readKept(storage.text, 6)).toEqual(waiting(6))
    for (const since of [null, 'x']) {
      const text = JSON.parse(storage.text as string) as { works: { aheadSince: unknown; relayed: object[] }[] }
      for (const one of text.works) Object.assign(one, { aheadSince: since, relayed: [{ ...one.relayed[0], since }] })
      expect(readKept(JSON.stringify(text), 7)).toEqual(waiting(0))
    }
  })

  const long = 'x'.repeat(100_001)

  it('leaves out what stood there before a large answer', () => {
    const storage = new TabStorage()
    const row: KeptEntry = {
      kind: 'row',
      address: '2.1[1]',
      since: 1,
      base: { '2.1[1]/2.1.t': text(long) },
      mine: false,
    }
    writeKept(storage, kept([work({ entries: [entry('9.1', long, 'b'), entry('9.2', 'a', long), row] })]))
    const { base: _, ...withoutBase } = entry('9.1', long, 'b') as KeptEntry & { base: unknown }
    const { base: __, ...rowWithoutBase } = row
    const entries = [withoutBase, entry('9.2', 'a', long), rowWithoutBase]
    expect(readKept(storage.text, NOW)).toEqual(kept([work({ entries })]))
  })

  it('gives up large answers when the storage is full, and names them', () => {
    const storage = new TabStorage(null, 50_000)
    const entries = [entry('9.1', 'a', 'b'), entry('9.2', 'a', long)]
    expect(writeKept(storage, kept([work({ entries })], [...LIST]))?.isWhole).toBe(true)
    const left: KeptEntry[] = [entry('9.1', 'a', 'b'), { kind: 'left', address: '9.2', since: 5 }]
    expect(readKept(storage.text, NOW)).toEqual(kept([work({ entries: left })], [...LIST]))
  })

  it('gives up the updates after that: they are only for the same document', () => {
    const storage = new TabStorage(null, 50_000)
    expect(writeKept(storage, kept([work({ updates: [new Uint8Array(60_000)] })], [...LIST]))?.isWhole).toBe(true)
    expect(readKept(storage.text, NOW)).toEqual(
      kept([work({ updates: [], relayed: [{ update: NO_UPDATE, since: 2 }] })], [...LIST]),
    )
  })

  it('says so when nothing holds a large answer any more', () => {
    const entries = [entry('9.1', 'a', 'b'), entry('9.2', 'a', long)]
    const large = work({ updates: [new Uint8Array(60_000)], entries })
    const isWhole = (works: KeptWork[], room = 50_000): boolean | undefined =>
      writeKept(new TabStorage(null, room), kept(works))?.isWhole
    expect(isWhole([large])).toBe(false)
    expect(isWhole([work({ entries: [] }), large])).toBe(false)
    expect(isWhole([large], 90_000)).toBe(true)
    // Those updates only tell what the server has.
    expect(isWhole([{ ...large, isRefused: true }], 90_000)).toBe(false)
    expect(isWhole([{ ...large, isRefused: true }], Infinity)).toBe(true)
    // An earlier page lost this one.
    expect(isWhole([work({ updates: [], entries: [{ kind: 'left', address: '9.2', since: 5 }] })])).toBe(true)
  })

  it('gives up what was large in a removed row too, names it, and says so', () => {
    const lost = { '2.1[1]/2.1.t': text(long), '2.1[1]/2.1.1': text('naam') }
    const row: KeptEntry = { kind: 'row', address: '2.1[1]', since: 5, base: null, mine: false, lost }
    const storage = new TabStorage(null, 50_000)
    expect(writeKept(storage, kept([work({ entries: [row] })]))?.isWhole).toBe(false)
    const less = { ...row, lost: { ...lost, '2.1[1]/2.1.t': null } }
    expect(readKept(storage.text, NOW)).toEqual(kept([work({ entries: [less] })]))
  })

  it('says so when there is no room for anything, and leaves what was there', () => {
    const storage = new TabStorage('wat er stond', 20)
    expect(writeKept(storage, kept([work()]))).toBeNull()
    expect(storage.text).toBe('wat er stond')
  })

  describe('the list of what has no place', () => {
    const [item] = LIST as [Unplaced]

    it('goes without items that are damaged, whatever is wrong with the work', () => {
      const { stored: _, ...unknown } = item
      const damaged = [null, {}, { ...item, id: '7' }, { ...item, reason: 5 }, { ...item, entry: { kind: 'answer' } }]
      const unplaced = [...damaged, ...LIST, { ...item, stored: 5 }]
      const text = JSON.stringify({ format: 1, works: 'x', unplaced })
      expect(readKept(text, NOW)).toEqual(kept([], [...LIST, unknown]))
    })

    it('goes without what was large around it, and keeps what the person had', () => {
      const storage = new TabStorage()
      const large = { ...item, entry: entry('9.1', long, long), stored: text(long) }
      expect(writeKept(storage, kept([], [large]))?.isWhole).toBe(true)
      const mine = { kind: 'answer', address: '9.1', since: 5, mine: text(long) }
      expect(readKept(storage.text, NOW)).toEqual(kept([], [{ id: 7, reason: 'changed', entry: mine as KeptEntry }]))
    })

    it('gives up its large answers last, names them, and says so', () => {
      const storage = new TabStorage(null, 50_000)
      const large: Unplaced = { ...item, id: 11, entry: entry('9.3', 'a', long) }
      expect(writeKept(storage, kept([work()], [...LIST, large]))).toEqual({ text: storage.text, isWhole: false })
      const left: Unplaced = { ...large, entry: { kind: 'left', address: '9.3', since: 5 }, reason: 'not-kept' }
      expect(readKept(storage.text, NOW)).toEqual(
        kept([work({ updates: [], relayed: [{ update: NO_UPDATE, since: 2 }] })], [...LIST, left]),
      )
    })
  })
})
