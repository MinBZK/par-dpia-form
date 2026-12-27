import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { KeptEntry } from '../../src/entries.js'
import { touchKey } from '../../src/touches.js'
import type { Touch } from '../../src/touches.js'
import { itemFrom, Unsent } from '../../src/unsent.js'
import type { Item } from '../../src/unsent.js'

const value = (of: string): { kind: 'value'; value: string } => ({ kind: 'value', value: of })
const choice = (address: string, since: number, base: string | undefined, mine: string): Touch => ({
  kind: 'answer',
  address,
  since,
  ...(base !== undefined && { base: value(base) }),
  mine: value(mine),
})

const itemWith = (...touches: Touch[]): Item => ({
  update: Y.encodeStateAsUpdate(new Y.Doc()),
  client: null,
  end: null,
  since: touches[0]?.since ?? 0,
  touches: new Map(touches.map((touch) => [touchKey(touch), touch])),
})

/** Nothing is stored yet. */
const NONE = new Map<number, number>()

const unsentOf = (...items: Item[]): Unsent => {
  const unsent = new Unsent()
  unsent.items.push(...items)
  return unsent
}

/** The updates of a replica, one for each step. */
function itemsOf(client: number, ...steps: ((text: Y.Text) => void)[]): Item[] {
  const doc = new Y.Doc()
  doc.clientID = client
  const items: Item[] = []
  doc.on('update', (update: Uint8Array, _origin: unknown, _doc: Y.Doc, { beforeState, afterState }: Y.Transaction) => {
    const end = afterState.get(client) ?? 0
    const wrote = end > (beforeState.get(client) ?? 0)
    items.push({ ...itemWith(), update, client: wrote ? client : null, end: wrote ? end : null })
  })
  for (const step of steps) step(doc.getText('t'))
  return items
}

const textAfter = (updates: Uint8Array[]): string => {
  const doc = new Y.Doc()
  for (const update of updates) Y.applyUpdate(doc, update)
  return doc.getText('t').toString()
}

describe('portions', () => {
  const many = (client: number, length: number): Item[] =>
    itemsOf(
      client,
      (text) => text.insert(0, 'x'.repeat(length)),
      (text) => text.delete(0, 1),
    )

  it('keeps the updates of one client id together, and a deletion with what is before it', () => {
    const items = [...many(1, 3), ...many(2, 3)]
    expect(unsentOf(...items).portions()).toEqual([items.slice(0, 2), items.slice(2)])
    // A deletion names no client id, so it goes along with any.
    expect(unsentOf(...items).portions(1)).toEqual([items.slice(1)])
    expect(unsentOf().portions()).toEqual([])
  })

  it('does not grow past what one request takes, and lets a larger item go alone', () => {
    const items = [...many(1, 700_000), ...many(1, 700_000), ...many(1, 3_000_000)]
    const sizes = unsentOf(...items)
      .portions()
      .map((portion) => portion.length)
    expect(sizes).toEqual([2, 2, 1, 1])
  })

  it('sends one update for each portion', () => {
    const items = itemsOf(
      1,
      (text) => text.insert(0, 'een'),
      (text) => text.insert(3, ' twee'),
      (text) => text.delete(0, 1),
    )
    const updates = unsentOf(...items).updates(NONE)
    expect(updates).toHaveLength(1)
    expect(textAfter(updates)).toBe('en twee')
  })
})

describe('touched', () => {
  it('goes from what stood there before the first change to what the last one made', () => {
    const touched = unsentOf(
      itemWith(choice('0.1', 1, 'a', 'b')),
      itemWith(choice('0.2', 2, undefined, 'x')),
      itemWith(choice('0.1', 3, 'b', 'c')),
      itemWith(choice('0.2', 4, 'x', 'y')),
    ).touched()
    expect([...touched.values()]).toEqual([choice('0.1', 1, 'a', 'c'), choice('0.2', 2, undefined, 'y')])
  })

  it('starts at the item that is asked for', () => {
    const unsent = unsentOf(itemWith(choice('0.1', 1, 'a', 'b')), itemWith(choice('0.1', 3, 'b', 'c')))
    expect([...unsent.touched(1).values()]).toEqual([choice('0.1', 3, 'b', 'c')])
  })

  it('takes a text that changed kind as what it is now', () => {
    const text: Touch = { kind: 'text', address: '9.1', since: 1 }
    const gone: Touch = { kind: 'answer', address: '9.1', since: 2, base: { kind: 'text', value: 'a' }, mine: null }
    expect([...unsentOf(itemWith(text), itemWith(gone)).touched().values()]).toEqual([gone])
    expect([
      ...unsentOf(itemWith(gone), itemWith({ ...text, since: 3 }))
        .touched()
        .values(),
    ]).toEqual([{ ...text, since: 2 }])
  })

  it('takes a completed task as it is now, from the first change on', () => {
    const done: Touch = { kind: 'completed', address: '2', since: 1, mine: true }
    const open: Touch = { kind: 'completed', address: '2', since: 5, mine: false }
    expect([...unsentOf(itemWith(done), itemWith(open)).touched().values()]).toEqual([{ ...open, since: 1 }])
  })

  it('forgets the answers of a row that was removed after them, and of no other row', () => {
    const removed: Touch = { kind: 'row', address: '2.1[1]', since: 4, base: {}, mine: false }
    const added: Touch = { kind: 'row', address: '2.1[2]', since: 5, base: null, mine: true }
    const unsent = unsentOf(
      itemWith(choice('2.1[1]/2.1.1', 1, 'a', 'b'), choice('2.1[2]/2.1.1', 1, 'a', 'b'), choice('0.1', 1, 'a', 'b')),
      itemWith({ kind: 'completed', address: '2', since: 2, mine: true }),
      itemWith(removed),
      itemWith(added),
    )
    expect([...unsent.touched().keys()]).toEqual([
      'answer#2.1[2]/2.1.1',
      'answer#0.1',
      'completed#2',
      'row#2.1[1]',
      'row#2.1[2]',
    ])
  })
})

describe('work that builds on work of others that is not stored', () => {
  /** What one person typed: on its own, twice behind something of a colleague, and behind something later of them. */
  function between(): { items: Item[]; colleague: Uint8Array[] } {
    const [own, other] = [new Y.Doc(), new Y.Doc()]
    own.clientID = 1
    other.clientID = 2
    const items: Item[] = []
    const colleague: Uint8Array[] = []
    own.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'other') return
      items.push({ ...itemWith(), update, client: 1, end: own.getText('t').length })
      Y.applyUpdate(other, update, 'own')
    })
    other.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'own') return
      colleague.push(update)
      Y.applyUpdate(own, update, 'other')
    })
    own.getText('t').insert(0, 'a')
    other.getText('t').insert(1, 'B')
    own.getText('t').insert(2, 'c')
    own.getText('t').insert(3, 'd')
    other.getText('t').insert(4, 'E')
    own.getText('t').insert(5, 'f')
    return { items, colleague }
  }
  const sizes = (updates: Uint8Array[]): number[] =>
    updates.map((update) => Y.decodeUpdate(update).structs.reduce((size, { length }) => size + length, 0))

  it('waits, and what is before it goes first', () => {
    const { items } = between()
    const unsent = unsentOf(...items)
    expect(unsent.first(items, NONE)).toEqual(items.slice(0, 1))
    // The first one goes whatever it needs, together with what needs no more.
    expect(unsent.first(items.slice(1), new Map([[1, 1]]))).toEqual(items.slice(1, 3))
    expect(unsent.first(items, new Map([[2, 1]]))).toEqual(items.slice(0, 3))
    expect(unsent.first(items, new Map([[2, 2]]))).toEqual(items)
  })

  it('stays apart from it in the storage and in a long list', () => {
    const { items, colleague } = between()
    const unsent = unsentOf(...items)
    expect(sizes(unsent.updates(NONE))).toEqual([1, 2, 1])
    expect(sizes(unsent.updates(new Map([[2, 2]])))).toEqual([4])
    unsent.compact(1, new Map([[2, 1]]))
    expect(sizes(unsent.items.map(({ update }) => update))).toEqual([1, 2, 1])
    expect(textAfter([...colleague, ...unsent.updates(NONE)])).toBe('aBcdEf')
  })

  it('goes once more with all of it when the page goes away', () => {
    const { items } = between()
    const unsent = unsentOf(...items)
    expect(sizes(unsent.lastUpdates(NONE))).toEqual([1, 4])
    expect(sizes(unsent.lastUpdates(new Map([[2, 2]])))).toEqual([4])
  })
})

describe('compact', () => {
  it('makes one item of each portion and leaves alone what is on its way', () => {
    const unsent = unsentOf(
      ...itemsOf(
        1,
        (text) => text.insert(0, 'a'),
        (text) => text.insert(1, 'b'),
        (text) => text.insert(2, 'c'),
      ),
    )
    const [sent] = unsent.items
    unsent.compact(1, NONE)
    expect(unsent.items).toHaveLength(2)
    expect(unsent.items[0]).toBe(sent)
    expect(unsent.items[1]).toMatchObject({ client: 1, end: 3 })
    expect(textAfter(unsent.updates(NONE))).toBe('abc')
  })

  it('makes an item that only deletes when all of its items do', () => {
    const [, first, second] = itemsOf(
      1,
      (text) => text.insert(0, 'abc'),
      (text) => text.delete(0, 1),
      (text) => text.delete(0, 1),
    )
    const unsent = unsentOf(first as Item, second as Item)
    unsent.compact(0, new Map([[1, 3]]))
    expect(unsent.items).toEqual([expect.objectContaining({ client: null, end: null })])
  })
})

describe('dropStored', () => {
  const steps = [
    (text: Y.Text): void => text.insert(0, 'a'),
    (text: Y.Text): void => text.delete(0, 1),
    (text: Y.Text): void => text.insert(0, 'b'),
  ]

  it('takes out what the stored document has, and the deletions before it', () => {
    const unsent = unsentOf(...itemsOf(1, ...steps))
    unsent.dropStored(() => 0)
    expect(unsent.items).toHaveLength(3)
    unsent.dropStored(() => 1)
    expect(unsent.items).toHaveLength(2)
    unsent.dropStored(() => 2)
    expect(unsent.items).toEqual([])
    unsent.dropStored(() => 2)
    expect(unsent.items).toEqual([])
  })

  it('keeps a deletion that nothing shows to be stored, also after it became one item with what is before it', () => {
    const unsent = unsentOf(...itemsOf(1, ...steps.slice(0, 2)))
    unsent.compact(0, NONE)
    unsent.dropStored(() => 1)
    expect(textAfter(unsent.updates(NONE))).toBe('')
  })

  it('looks at one request at a time, because that is what the server stores', () => {
    const unsent = unsentOf(...itemsOf(1, steps[0] as never), ...itemsOf(2, steps[0] as never))
    unsent.dropStored((client) => (client === 2 ? 1 : 0))
    expect(unsent.items).toHaveLength(2)
    unsent.dropStored(() => 1)
    expect(unsent.items).toHaveLength(1)
    unsent.dropStored(() => 1)
    expect(unsent.items).toEqual([])
  })

  it('keeps a deletion that went over the road, whatever is stored of what went after it', () => {
    const unsent = unsentOf(...itemsOf(1, ...steps))
    unsent.depart(1, 1, 'road')
    unsent.depart(2, 2, 'road')
    unsent.dropStored(() => 2)
    expect(textAfter(unsent.updates(NONE))).toBe('')
    expect(unsent.items).toMatchObject([{ client: null, n: 2 }])

    const together = unsentOf(...itemsOf(1, ...steps))
    together.depart(3, 1, 'road')
    together.recall()
    together.compact(0, NONE)
    together.dropStored(() => 2)
    expect(together.items).toHaveLength(1)
    const requested = unsentOf(...itemsOf(1, ...steps))
    requested.depart(3, 1, 'request')
    requested.recall()
    requested.compact(0, NONE)
    requested.dropStored(() => 2)
    expect(requested.items).toEqual([])
  })

  it('leaves only the deletions of an item that stays, so that no hole comes before what is next', () => {
    const [first, second, third] = itemsOf(
      1,
      (text) => text.insert(0, 'abc'),
      (text) => text.insert(3, 'd'),
      (text) => text.insert(4, 'e'),
    ) as [Item, Item, Item]
    const [, gone] = itemsOf(
      1,
      (text) => text.insert(0, 'abc'),
      (text) => text.delete(0, 1),
    ) as [Item, Item]
    const unsent = unsentOf(first, gone)
    unsent.compact(0, NONE)
    unsent.depart(1, 1, 'road')
    unsent.items.push(second)
    unsent.depart(1, 2, 'road')
    unsent.dropStored(() => 4)
    unsent.items.push(third)
    expect(unsent.items).toMatchObject([{ client: null, end: null, n: 1 }, { client: 1 }])
    const [update] = unsent.updates(new Map([[1, 4]])) as [Uint8Array]
    const { structs, ds } = Y.decodeUpdate(update)
    expect(structs.map(({ id, length }) => [id.clock, length])).toEqual([[4, 1]])
    expect([...ds.clients.values()].flat()).toMatchObject([{ clock: 0, len: 1 }])
  })
})

describe('what is under way', () => {
  const four = (): Unsent =>
    unsentOf(...itemsOf(1, ...'abcd'.split('').map((c) => (text: Y.Text) => text.insert(0, c))))
  const numbers = (unsent: Unsent): (number | undefined)[] => unsent.items.map(({ n }) => n)

  it('leaves from the front, and one answer takes out what went before it too', () => {
    const unsent = four()
    expect(unsent.underWay).toBe(0)
    unsent.depart(1, 5, 'road')
    unsent.depart(2, 6, 'road')
    expect(unsent.underWay).toBe(3)
    expect(numbers(unsent)).toEqual([5, 6, 6, undefined])
    const [first, second, third, fourth] = unsent.items
    expect(unsent.arrive(4)).toEqual([])
    expect(unsent.arrive(5)).toEqual([first])
    expect(unsent.arrive(6)).toEqual([second, third])
    expect(unsent.items).toEqual([fourth])
  })

  it('comes back when no answer will come, and is marked as sent', () => {
    const unsent = four()
    expect(unsent.recall()).toBe(false)
    unsent.depart(1, 5, 'road')
    unsent.depart(2, 6, 'request')
    expect(unsent.recall(4)).toBe(false)
    expect(unsent.recall(5)).toBe(true)
    expect(numbers(unsent)).toEqual([undefined, 6, 6, undefined])
    // What is behind it is still on its way.
    expect(unsent.underWay).toBe(3)
    expect(unsent.recall()).toBe(true)
    expect(unsent.underWay).toBe(0)
    expect(unsent.items.map(({ wasSent }) => wasSent)).toEqual([true, true, true, undefined])
    unsent.compact(0, NONE)
    expect(unsent.items).toMatchObject([{ wasSent: true }])
  })
})

describe('itemFrom', () => {
  const [added, deleted] = itemsOf(
    7,
    (text) => text.insert(0, 'abc'),
    (text) => text.delete(0, 1),
  ).map(({ update }) => update) as [Uint8Array, Uint8Array]

  it('says by the clock what is stored of an update that only adds', () => {
    expect(itemFrom(added, 3)).toMatchObject({ update: added, client: 7, end: 3, since: 3, wasSent: true })
  })

  it('leaves that open for an update that deletes', () => {
    expect(itemFrom(deleted, 3)).toMatchObject({ client: null, end: null })
    expect(itemFrom(Y.mergeUpdates([added, deleted]), 3)).toMatchObject({ client: 7, end: null })
  })
})

describe('keepAge', () => {
  it('gives work the age it had, and leaves the rest', () => {
    const unsent = unsentOf(itemWith(choice('0.1', 9, 'a', 'b'), choice('0.2', 9, 'a', 'b')))
    unsent.keepAge([{ kind: 'answer', address: '0.1', since: 2, mine: value('b') }])
    expect([...unsent.touched().values()]).toEqual([choice('0.1', 2, 'a', 'b'), choice('0.2', 9, 'a', 'b')])
  })
  it('gives a removed row what went with it, and not a row that is there', () => {
    const row = (address: string, mine: boolean, more: object = {}): Touch =>
      ({ kind: 'row', address, since: 9, base: null, mine, ...more }) as Touch
    const lost = { '2.1[1]/2.1.1': value('naam') }
    const unsent = unsentOf(itemWith(row('2.1[1]', false), row('2.1[2]', false), row('2.1[3]', true)))
    unsent.keepAge([
      row('2.1[1]', false, { since: 1, lost }) as KeptEntry,
      row('2.1[2]', false, { since: 2 }) as KeptEntry,
      row('2.1[3]', false, { since: 3, lost }) as KeptEntry,
    ])
    expect([...unsent.touched().values()]).toEqual([
      row('2.1[1]', false, { since: 1, lost }),
      row('2.1[2]', false, { since: 2 }),
      row('2.1[3]', true, { since: 3 }),
    ])
  })
})

describe('forget', () => {
  it('drops the claim to an address and keeps the updates', () => {
    const unsent = unsentOf(itemWith(choice('0.1', 1, 'a', 'b'), choice('0.2', 1, 'a', 'b')))
    unsent.forget('answer#0.1')
    expect(unsent.items).toHaveLength(1)
    expect([...unsent.touched().keys()]).toEqual(['answer#0.2'])
  })
})
