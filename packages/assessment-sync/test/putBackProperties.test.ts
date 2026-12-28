import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { checkDoc, orphansOf } from '../src/check.js'
import { hasRow, heldAt, rowContent, sameHeld, standingAt, textIn } from '../src/entries.js'
import type { Held, KeptEntry } from '../src/entries.js'
import { rootsOf } from '../src/layout.js'
import { putBack } from '../src/putBack.js'
import { touchKey } from '../src/touches.js'
import { docFromState } from '../src/translate.js'
import type { Json } from '../src/types.js'
import { holds } from './helpers/property.js'
import { answer, isText, stateOf } from './helpers/states.js'

const letters = fc.string({ unit: fc.constantFrom('a', 'b', ' ', '\n', '1'), maxLength: 12 })
const text = letters.map((value): Held => ({ kind: 'text', value }))
const value = fc.oneof(letters, fc.constant<Json>(['a', 'b'])).map((of): Held => ({ kind: 'value', value: of }))
const held = fc.oneof(text, value, fc.constant<Held>(null))
const place = fc.constantFrom('0.1', '9.1', '9.2', '2.1[1]/2.1.1', '2.1[1]/2.1.t', '2.1[2]/2.1.1', '2.1[4]/2.1.t')
const since = fc.nat({ max: 9 })

const rowOf = (holding: Held): Record<string, never> => ({ '2.1[1]/2.1.1': holding as never })
const entry: fc.Arbitrary<KeptEntry> = fc.oneof(
  {
    weight: 6,
    arbitrary: fc.record({ kind: fc.constant('answer' as const), address: place, since, base: held, mine: held }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('answer' as const), address: place, since, mine: held }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('row' as const),
      address: fc.constantFrom('2.1[1]', '2.1[2]', '2.1[3]'),
      since,
      base: fc.oneof(fc.constant(null), value.map(rowOf)),
      mine: fc.boolean(),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant('completed' as const),
      address: fc.constantFrom('0', '2'),
      since,
      mine: fc.boolean(),
    }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('left' as const), address: place, since }) },
)

/** Any document those entries can meet. */
const stored = fc
  .record({ short: fc.option(letters), long: fc.option(letters), first: fc.option(letters), second: fc.boolean() })
  .map(({ short, long, first, second }) =>
    docFromState(
      stateOf({
        ...(short !== null && { '0.1': answer(short) }),
        ...(long !== null && { '9.1': answer(long) }),
        '2.1': [
          { _index: 1, ...(first !== null && { '2.1.1': answer(first), '2.1.t': answer(first) }) },
          ...(second ? [{ _index: 2 }] : []),
        ],
      }),
      { isText },
    ),
  )

const copyOf = (doc: Y.Doc): Y.Doc => {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

describe('unsent work over any document (T11)', () => {
  it('ends in the document or in the list, and never nowhere', () =>
    holds(
      fc.property(entry, stored, (kept, doc) => {
        const before = copyOf(doc)
        const { check, unplaced } = putBack(doc, [kept])
        if (unplaced.length > 0) {
          // What this person took back is there after all.
          const isTakenBack = kept.kind === 'answer' && kept.mine === null && unplaced[0]?.reason === 'changed'
          expect(check).toEqual(isTakenBack ? [kept.address] : [])
          expect(unplaced).toEqual([{ entry: kept, reason: unplaced[0]?.reason, stored: standingAt(before, kept) }])
          expect(Y.encodeStateVector(doc)).toEqual(Y.encodeStateVector(before))
          return
        }
        const { address } = kept
        if (kept.kind === 'completed') expect(rootsOf(doc).completed.has(address)).toBe(kept.mine)
        if (kept.kind === 'row') expect(rowContent(doc, address) !== null).toBe(kept.mine)
        if (kept.kind !== 'answer') return
        const [mine, base, theirs, now] = [kept.mine, kept.base ?? null, heldAt(before, address), heldAt(doc, address)]
        const isUnchanged = kept.base !== undefined && sameHeld(mine, base)
        if (isUnchanged || sameHeld(mine, theirs)) expect(now).toEqual(theirs)
        else if (sameHeld(theirs, base)) expect(sameHeld(now, mine)).toBe(true)
        // Two texts became one: it holds every character that is new in mine or theirs.
        else
          expect(missing(textIn(base) ?? '', textIn(mine) ?? '', textIn(theirs) ?? '', textIn(now) ?? '')).toEqual([])
      }),
      10,
    ))

  it('leaves a document that keeps to the layout, without an answer that has no row', () =>
    holds(
      fc.property(fc.array(entry, { maxLength: 8 }), stored, (entries, doc) => {
        const { check, unplaced } = putBack(doc, entries)
        expect(checkDoc(doc)).toEqual([])
        expect(orphansOf(doc)).toEqual([])
        for (const address of check) expect(hasRow(doc, address) || entries.some(isRemovalOf(address))).toBe(true)
        for (const { entry: one } of unplaced) expect(entries).toContain(one)
        // Of two choices for one answer only the last one is given back. Every text is.
        const changed = unplaced.filter(({ reason }) => reason === 'changed').map((item) => item.entry)
        const choices = changed.filter((one) => !(one.kind === 'answer' && one.mine?.kind === 'text')).map(touchKey)
        expect(new Set(choices).size).toBe(choices.length)
      }),
      10,
    ))
})

const isRemovalOf =
  (address: string) =>
  (entry: KeptEntry): boolean =>
    entry.kind === 'row' && !entry.mine && address.startsWith(entry.address)

/** Characters of which the result has fewer than the two sides added, on top of what neither side removed. */
function missing(base: string, mine: string, theirs: string, now: string): string[] {
  const count = (of: string, character: string): number => of.split(character).length - 1
  return ['a', 'b', ' ', '\n', '1'].filter((character) => {
    const [was, one, other] = [base, mine, theirs].map((of) => count(of, character)) as [number, number, number]
    return count(now, character) < one + other - was
  })
}
