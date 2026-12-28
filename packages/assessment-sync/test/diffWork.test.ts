import { describe, expect, it, vi } from 'vitest'
import { MAX_DIFF_STEPS, applyChanges, diffTextAt } from '../src/diff.js'

const work = vi.hoisted(() => ({ steps: 0 }))
vi.mock(import('../src/shortestEdit.js'), async (original) => {
  const { shortestEdit } = await original()
  return {
    shortestEdit: (...lists) => {
      const result = shortestEdit(...lists)
      work.steps += result.steps
      return result
    },
  }
})

describe('the work of diffTextAt', () => {
  const numbered = (items: number, from: number, between = '\n'): string =>
    Array.from({ length: items }, (_, at) => `${from + at}. punt ${(at * 7919) % 997}${between}`).join('')
  const unlike = (length: number, from: number, end = ''): string =>
    Array.from({ length }, (_, at) => String.fromCodePoint(from + ((at * 7919) % 20_000)) + end).join('')

  it.each([
    ['a long list that is numbered anew', `1. nul\n${numbered(20_000, 2)}`, `1. nul\n2. \n${numbered(20_000, 3)}`],
    ['such a list with blank lines', numbered(20_000, 1, '\n\n'), `1. \n\n${numbered(20_000, 2, '\n\n')}`],
    ['a list and a long text', `${unlike(2_000, 0x4e00, ' ')}\n${numbered(300, 1)}`, numbered(300, 2)],
    ['a long word', unlike(200_000, 0x4e00), unlike(200_000, 0x4e01)],
    ['a long line of short words', unlike(100_000, 0x4e00, ' '), unlike(100_000, 0x4e01, ' ')],
    ['many short lines', unlike(100_000, 0x4e00, '\n'), unlike(100_000, 0x4e01, '\n')],
    ['many changed lines among equal ones', 'a b\nc\n'.repeat(1000), 'a d\nc\n'.repeat(1000)],
    ['one letter over and over', 'a'.repeat(300_000), 'ab'.repeat(200_000)],
    ['empty lines', `x${'\n'.repeat(200_000)}`, `y${'\n \n'.repeat(100_000)}`],
  ])('stays under its bound for %s', (_, before, after) => {
    work.steps = 0
    const changes = diffTextAt(before, after, 10)
    expect(work.steps).toBeGreaterThan(0)
    expect(work.steps).toBeLessThanOrEqual(MAX_DIFF_STEPS)
    expect(applyChanges(before, changes)).toBe(after)
  })
})
