import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import {
  changeBy,
  clocksOf,
  countTogether,
  extend,
  fits,
  isKnownRemoval,
  isWithin,
  takenFrom,
  textWith,
  textWithout,
  wasStored,
} from '../../src/clocks.js'
import type { Clocks } from '../../src/clocks.js'
import { answerText } from '../../src/layout.js'

const TEXT = '9.1'
const EMPTY = new Y.Doc()

/** A replica that remembers what was done in it, one update for each step. */
class Replica {
  readonly doc = new Y.Doc()
  readonly updates: Uint8Array[] = []

  constructor(id: number, ...from: Replica[]) {
    this.doc.clientID = id
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === null) this.updates.push(update)
    })
    this.follow(...from)
  }

  type(at: number, text: string, remove = 0): this {
    const held = answerText(this.doc, TEXT)
    this.doc.transact(() => {
      held.delete(at, remove)
      held.insert(at, text)
    }, null)
    return this
  }

  follow(...others: Replica[]): this {
    for (const { doc } of others) Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(doc), 'another')
    return this
  }

  get text(): string {
    return answerText(this.doc, TEXT).toString()
  }
}

const updateAt = ({ updates }: Replica, at: number): Uint8Array => updates[at] as Uint8Array
const clocks = (...of: [id: number, clock: number][]): Clocks => new Map(of)

describe('the clocks', () => {
  it('tell whether all of an update can go in', () => {
    const one = new Replica(1).type(0, 'abc').type(3, 'de')
    const other = new Replica(2, one).type(1, 'x').type(0, '', 1)
    expect(fits(updateAt(one, 0), clocks())).toBe(true)
    expect(fits(updateAt(one, 1), clocks())).toBe(false)
    expect(fits(updateAt(one, 1), clocks([1, 3]))).toBe(true)
    expect(fits(updateAt(other, 0), clocks([1, 1]))).toBe(false)
    expect(fits(updateAt(other, 0), clocks([1, 5]))).toBe(true)
    // A removal needs what it removes.
    expect(fits(updateAt(other, 1), clocks())).toBe(false)
    expect(fits(updateAt(other, 1), clocks([1, 1]))).toBe(true)
  })

  it('follow an update as far as nothing is missing before it', () => {
    const { updates } = new Replica(1).type(0, 'abc').type(3, 'de').type(5, 'f')
    const [first, second, third] = updates as [Uint8Array, Uint8Array, Uint8Array]
    const known = clocks([2, 7])
    extend(known, second)
    expect(known).toEqual(clocks([2, 7]))
    extend(known, first)
    extend(known, first)
    expect(known).toEqual(clocks([2, 7], [1, 3]))
    // Yjs marks the hole that the second one leaves.
    extend(known, Y.mergeUpdates([first, third]))
    expect(known).toEqual(clocks([2, 7], [1, 3]))
    extend(known, Y.mergeUpdates([second, third]))
    expect(known).toEqual(clocks([2, 7], [1, 6]))
  })

  it('are the ones of a document that has all of that', () => {
    const one = new Replica(1).type(0, 'abc')
    expect(clocksOf(new Replica(2, one).type(0, 'x').doc)).toEqual(clocks([1, 3], [2, 1]))
  })
})

describe('isWithin', () => {
  it('counts what an update adds and what it deletes', () => {
    const one = new Replica(1).type(0, 'abc')
    const two = new Replica(2, one).type(0, 'x').type(2, '', 1)
    const [added, deleted] = two.updates as [Uint8Array, Uint8Array]
    expect(isWithin(added, clocks([2, 1]))).toBe(true)
    expect(isWithin(added, clocks([1, 3]))).toBe(false)
    // The second character of the other one.
    expect(isWithin(deleted, clocks([1, 2]))).toBe(true)
    expect(isWithin(deleted, clocks([1, 1]))).toBe(false)
    expect(isWithin(deleted, clocks())).toBe(false)
  })
})

describe('countTogether', () => {
  const stored = new Replica(1).type(0, 'abc')
  const colleague = new Replica(2, stored).type(3, 'x')

  it('stops at what needs more than the first one does', () => {
    const own = new Replica(3, stored).type(0, 'd').follow(colleague).type(5, 'e').type(0, '', 1).type(3, '', 1)
    const known = clocks([1, 3])
    expect(countTogether(own.updates, known)).toBe(1)
    expect(countTogether(own.updates, clocks([1, 3], [2, 1]))).toBe(4)
    expect(countTogether(own.updates.slice(1), known)).toBe(3)
    expect(known).toEqual(clocks([1, 3]))
    expect(countTogether([], known)).toBe(0)
  })

  it('counts what an update deletes, and what it stands in front of', () => {
    const deleted = new Replica(3, stored).type(0, 'd').follow(colleague).type(4, '', 1)
    expect(countTogether(deleted.updates, clocks([1, 3]))).toBe(1)
    const before = new Replica(3).type(0, 'd').follow(new Replica(2).type(0, 'x'))
    before.type(before.text.indexOf('x'), 'e')
    expect(countTogether(before.updates, clocks())).toBe(1)
  })

  it('knows a hole that Yjs marked', () => {
    const { updates } = new Replica(3).type(0, 'a').type(1, 'b').type(2, 'c')
    const [first, second, third] = updates as [Uint8Array, Uint8Array, Uint8Array]
    expect(countTogether([first, Y.mergeUpdates([first, third])], clocks())).toBe(1)
    expect(countTogether([first, second, third], clocks())).toBe(3)
  })
})

describe('textWith what someone else deleted', () => {
  const whole = ({ updates, doc }: Replica): string => textWith(takenFrom(updates, doc), doc, TEXT)

  it('has all that the updates added, where it stood', () => {
    const stored = new Replica(1).type(0, 'Een tekst.')
    const own = new Replica(2, stored).type(3, ' hele').type(8, ' korte').type(14, '!')
    const colleague = new Replica(3, own).type(5, '', 6).type(0, '', 1)
    expect(own.follow(colleague).text).toBe('en hrte! tekst.')
    expect(whole(own)).toBe('en hele korte! tekst.')
  })

  it('leaves out what this person deleted, and what was there before', () => {
    const stored = new Replica(1).type(0, 'Een tekst.')
    const own = new Replica(2, stored).type(3, ' korte').type(4, '', 2)
    own.doc.getMap('answers').set('0.1', { v: 'a' })
    own.updates.push(Y.encodeStateAsUpdate(own.doc, Y.encodeStateVector(stored.doc)))
    const colleague = new Replica(3, own).type(0, '', 10)
    own.follow(colleague)
    expect(own.text).toBe('kst.')
    expect(whole(own)).toBe(' rtekst.')
  })
})

describe('wasStored', () => {
  const one = new Replica(1).type(0, 'abcdef')
  const two = new Replica(2, one).type(0, 'x').type(2, '', 3)
  const known = clocks([1, 6], [2, 1])

  it('follows the clocks for what an update adds', () => {
    expect(wasStored(updateAt(two, 0), known, Y.encodeStateAsUpdate(EMPTY))).toBe(true)
    expect(wasStored(updateAt(two, 0), clocks([1, 6]), Y.encodeStateAsUpdate(two.doc))).toBe(false)
  })

  it('needs the server to name everything that an update deletes', () => {
    const deleted = updateAt(two, 1)
    expect(wasStored(deleted, known, Y.encodeStateAsUpdate(two.doc))).toBe(true)
    expect(wasStored(deleted, known, Y.encodeStateAsUpdate(EMPTY))).toBe(false)
    const less = new Replica(3, one).type(2, '', 2)
    expect(wasStored(deleted, known, updateAt(less, 0))).toBe(false)
    const other = new Replica(3, one).type(2, '', 4)
    expect(wasStored(deleted, known, updateAt(other, 0))).toBe(false)
    const more = new Replica(3, one).type(0, '', 6)
    expect(wasStored(deleted, known, updateAt(more, 0))).toBe(true)
  })
})

describe('isKnownRemoval', () => {
  const one = new Replica(1).type(0, 'abcdef')
  const two = new Replica(2, one).type(2, '', 3)

  it('is there when all of it is gone already, in one piece or in more', () => {
    const removal = updateAt(two, 0)
    expect(isKnownRemoval(removal, two.doc)).toBe(true)
    expect(isKnownRemoval(removal, one.doc)).toBe(false)
    expect(isKnownRemoval(removal, EMPTY)).toBe(false)
    expect(isKnownRemoval(removal, new Replica(3, one).type(2, '', 2).doc)).toBe(false)
    expect(isKnownRemoval(removal, new Replica(3, one).type(3, '', 2).type(2, '', 1).doc)).toBe(true)
  })

  it('is not there when the update adds something as well', () => {
    const { doc, updates } = new Replica(3, one).type(2, 'x', 3)
    expect(isKnownRemoval(updates[0] as Uint8Array, doc)).toBe(false)
  })
})

describe('changeBy', () => {
  const stored = new Replica(1).type(0, 'Een korte tekst.')

  it('says where the updates added and deleted something', () => {
    const own = new Replica(2, stored).type(4, 'heel ').type(9, '', 6).type(0, 'Niet e', 1)
    const text = answerText(new Replica(3, stored).doc, TEXT)
    text.applyDelta([...changeBy(own.updates, own.doc, stored.doc, TEXT)])
    expect(own.text).toBe('Niet een heel tekst.')
    expect(text.toString()).toBe(own.text)
  })

  it('leaves out what a colleague did that is not in the document', () => {
    const colleague = new Replica(2, stored).type(4, 'heel ').type(9, '', 6)
    const own = new Replica(3, colleague).type(9, 'gewone ').type(4, 'een ')
    expect(own.text).toBe('Een een heel gewone tekst.')
    const text = answerText(new Replica(4, stored).doc, TEXT)
    text.applyDelta([...changeBy(own.updates, own.doc, stored.doc, TEXT)])
    expect(text.toString()).toBe('Een een korte gewone tekst.')
  })

  it('counts from what the document holds, without what is deleted there', () => {
    const own = new Replica(3, stored).type(10, 'een ').type(0, '', 4)
    const colleague = new Replica(2, stored).type(2, '', 8)
    own.follow(colleague)
    expect(colleague.text).toBe('Eetekst.')
    expect(changeBy(own.updates, own.doc, colleague.doc, TEXT)).toEqual([
      { delete: 2 },
      { insert: 'een ' },
      { retain: 6 },
    ])
  })

  it('deletes only what the updates deleted of a piece that is gone', () => {
    const own = new Replica(2, stored).type(6, '', 3)
    own.follow(new Replica(3, stored).type(4, '', 6))
    expect(own.text).toBe('Een tekst.')
    expect(changeBy(own.updates, own.doc, stored.doc, TEXT)).toEqual([{ retain: 6 }, { delete: 3 }, { retain: 7 }])
  })

  it('takes a piece that is gone as a whole', () => {
    const before = new Replica(4, stored).type(0, 'x'.repeat(500)).type(0, '', 500)
    const colleague = new Replica(2, before).type(3, 'y'.repeat(500)).type(3, '', 500)
    const own = new Replica(3, colleague).type(0, 'Niet e', 1)
    const looks = vi.spyOn(before.doc.store.clients, 'get')
    expect(changeBy(own.updates, own.doc, before.doc, TEXT)).toEqual([
      { delete: 1 },
      { insert: 'Niet e' },
      { retain: 15 },
    ])
    expect(looks.mock.calls.length).toBeLessThan(20)
  })
})

describe('textWithout', () => {
  const without = (own: Replica, before: Replica): string => textWithout(own.updates, own.doc, before.doc, TEXT)

  it('takes out what the updates added and puts back what they deleted', () => {
    const before = new Replica(1).type(0, 'Een tekst.')
    const own = new Replica(2, before).type(3, ' korte').type(9, '', 6).type(0, 'Niet e', 1)
    expect(own.text).toBe('Niet een korte.')
    expect(without(own, before)).toBe('Een tekst.')
  })

  it('leaves what a colleague typed in between, where it stands', () => {
    const before = new Replica(1).type(0, 'Een tekst.')
    const own = new Replica(2, before).type(3, ' korte')
    const colleague = new Replica(3, own).type(6, 'st')
    expect(own.follow(colleague).text).toBe('Een kostrte tekst.')
    expect(without(own, before)).toBe('Eenst tekst.')
  })

  it('leaves out what a colleague deleted, and what was typed and deleted again', () => {
    const before = new Replica(1).type(0, 'Een korte tekst.')
    const own = new Replica(2, before).type(4, 'heel ').type(4, '', 5).type(0, '', 3)
    const colleague = new Replica(3, before).type(4, '', 6)
    before.follow(colleague)
    expect(own.follow(colleague).text).toBe(' tekst.')
    expect(without(own, before)).toBe('Een tekst.')
  })

  it('leaves own text that the other document has already', () => {
    const before = new Replica(1).type(0, 'Een tekst.')
    const own = new Replica(2, before).type(0, 'a')
    before.follow(own)
    own.type(1, 'b')
    own.type(5, 'c')
    expect(without(own, before)).toBe('aEen tekst.')
  })
})
