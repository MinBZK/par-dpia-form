import { describe, it, expect } from 'vitest'
import { answersById, dropRepeatedAnswers } from '../src/utils/answersById.js'
import { flattenGroupedAnswers } from '../../../packages/assessment-core/src/utils/groupedAnswers'

/**
 * Which copy of an answer counts, when a state holds it more than once, is
 * decided in two places: here for what the history records, and in
 * assessment-core for what is on screen and in an export. The backend cannot
 * import the core package (see src/utils/fieldId.ts), so this test holds the
 * two together. Change the order in one of them and this fails.
 */

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

type Row = { _index: number; [field: string]: unknown }

// Keys an attacker or an old state can combine: loose keys, the group an
// answer belongs to, a group around it and groups it has nothing to do with.
const LOOSE = ['0.1', '2.1.1[0]', '2.1.1[1]', '6.1.1.3[0]']
const GROUPS = ['2.1', '2.2', '2.10', '6.1', '6.1.1']
const CHILDREN = ['2.1.1', '2.1.2', '6.1.1.3']

function randomStates(count: number) {
  let seed = 20261223
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const shuffled = <T>(items: T[]): T[] => items.map(item => [random(), item] as const).sort((a, b) => a[0] - b[0]).map(pair => pair[1])
  let serial = 0

  return Array.from({ length: count }, () => {
    const entries: Array<[string, unknown]> = []
    for (const key of LOOSE) {
      if (random() < 0.5) entries.push([key, answer(`los ${serial++}`)])
    }
    for (const key of GROUPS) {
      if (random() < 0.5) continue
      entries.push([key, [0, 1].filter(() => random() < 0.7).map(index => ({
        _index: index,
        ...Object.fromEntries(CHILDREN.filter(() => random() < 0.5).map(child => [child, answer(`${key} ${serial++}`)])),
      }))])
    }
    return Object.fromEntries(shuffled(entries))
  })
}

const read = (answers: Record<string, unknown>) =>
  Object.fromEntries([...answersById(answers)].map(([id, held]) => [id, held.value]))

describe('which copy of an answer counts, here and in assessment-core', () => {
  const states = randomStates(2000)

  it('is the same copy for every state, in whatever order its keys come', () => {
    let withACopy = 0
    for (const answers of states) {
      const onScreen = { ...flattenGroupedAnswers(answers as Parameters<typeof flattenGroupedAnswers>[0]) }
      expect(onScreen, JSON.stringify(answers)).toEqual(read(answers))

      const reversed = Object.fromEntries(Object.entries(answers).reverse())
      expect(read(reversed), JSON.stringify(answers)).toEqual(read(answers))

      if (dropRepeatedAnswers({ answers }).dropped.length > 0) withACopy++
    }
    // Enough of the states hold an answer more than once to mean something.
    expect(withACopy).toBeGreaterThan(500)
  })

  it('is what is left when the other copies are taken out', () => {
    for (const answers of states) {
      const { state } = dropRepeatedAnswers({ answers }) as { state: { answers: Record<string, unknown> } }
      expect(read(state.answers), JSON.stringify(answers)).toEqual(read(answers))

      const places = Object.entries(state.answers).flatMap(([key, entry]) => Array.isArray(entry)
        ? (entry as Row[]).flatMap(row => Object.keys(row).filter(child => child !== '_index').map(child => `${child}[${row._index}]`))
        : [key])
      expect(new Set(places).size, JSON.stringify(answers)).toBe(places.length)
      expect(dropRepeatedAnswers(state).dropped).toEqual([])
    }
  })
})
