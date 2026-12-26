import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { applyChanges, diffTextAt } from '../src/diff.js'
import type { TextChange } from '../src/types.js'
import { repetitive } from './helpers/arbitraries.js'
import { holds } from './helpers/property.js'

const inPair = (text: string, at: number): boolean =>
  at > 0 &&
  at < text.length &&
  /[\uD800-\uDBFF]/.test(text[at - 1] as string) &&
  /[\uDC00-\uDFFF]/.test(text[at] as string)

function expectInOrder(before: string, changes: TextChange[]): void {
  let last = 0
  for (const { from, to, insert } of changes) {
    expect(from).toBeGreaterThanOrEqual(last)
    expect(to).toBeGreaterThanOrEqual(from)
    expect(to).toBeLessThanOrEqual(before.length)
    expect(inPair(before, from) || inPair(before, to)).toBe(false)
    expect(insert.isWellFormed()).toBe(true)
    expect(from < to || insert !== '').toBe(true)
    last = to
  }
}

/** One edit at a position in code points: what it takes out and what comes in its place. */
const place = fc.tuple(fc.nat({ max: 30 }), fc.nat({ max: 4 }), repetitive)
function edited(
  before: string,
  [at, remove, insert]: [number, number, string],
): { from: number; to: number; after: string } {
  const points = [...before]
  const start = points.slice(0, at).join('')
  const removed = points.slice(at, at + remove).join('')
  const from = start.length
  const to = from + removed.length
  return { from, to, after: start + insert + before.slice(to) }
}

describe('diffTextAt', () => {
  it('describes any edit, in order and with whole surrogate pairs (T1)', () =>
    holds(
      fc.property(repetitive, repetitive, fc.nat({ max: 40 }), (before, after, caret) => {
        const changes = diffTextAt(before, after, caret)
        expect(applyChanges(before, changes)).toBe(after)
        expectInOrder(before, changes)
      }),
      30,
    ))

  it('gives one insert or removal at the caret as it was made (T2)', () =>
    holds(
      fc.property(repetitive, place, fc.boolean(), (before, [at, remove, typed], isInsert) => {
        const insert = isInsert ? typed : ''
        const { from, to, after } = edited(before, [at, isInsert ? 0 : remove, insert])
        const changes = diffTextAt(before, after, from + insert.length)
        expect(changes).toEqual(before === after ? [] : [{ from, to, insert }])
      }),
      30,
    ))
})
