import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRateCounter } from '../../src/live/limits.js'

afterEach(() => {
  vi.useRealTimers()
})

describe('createRateCounter', () => {
  it('counts per key within the window', () => {
    const counter = createRateCounter(1000)
    expect(counter.hit('a', 0)).toBe(1)
    expect(counter.hit('a', 500)).toBe(2)
    expect(counter.hit('b', 500)).toBe(1)
    expect(counter.hit('a', 999)).toBe(3)
  })

  it('starts a new window once the old one is over, measured from its first hit', () => {
    const counter = createRateCounter(1000)
    expect(counter.hit('a', 100)).toBe(1)
    expect(counter.hit('a', 1099)).toBe(2)
    expect(counter.hit('a', 1100)).toBe(1)
    expect(counter.hit('a', 2099)).toBe(2)
  })

  it('reads the clock itself when it is given no time', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10_000)
    const counter = createRateCounter(1000)
    expect(counter.hit('a')).toBe(1)
    vi.setSystemTime(10_999)
    expect(counter.hit('a')).toBe(2)
    vi.setSystemTime(11_000)
    expect(counter.hit('a')).toBe(1)
  })

  it('forgets the oldest key at the bound, so the memory cannot be filled', () => {
    const counter = createRateCounter(1000, 2)
    expect(counter.hit('a', 0)).toBe(1)
    expect(counter.hit('b', 0)).toBe(1)
    expect(counter.hit('a', 1)).toBe(2)
    // A third key pushes out `a`, the oldest. `b` keeps its count.
    expect(counter.hit('c', 2)).toBe(1)
    expect(counter.hit('b', 3)).toBe(2)
    expect(counter.hit('a', 4)).toBe(1)
  })

  it('counts a key that starts its next window as the newest, so it is not the next to go', () => {
    const counter = createRateCounter(1000, 3)
    counter.hit('a', 0)
    counter.hit('b', 1)
    expect(counter.hit('a', 1000)).toBe(1)
    counter.hit('c', 1001)
    // A fourth key pushes out `b`, whose window is now the oldest. `a` keeps its count.
    counter.hit('d', 1002)
    expect(counter.hit('a', 1003)).toBe(2)
  })

  it('holds ten thousand keys unless told otherwise', () => {
    const counter = createRateCounter(1000)
    for (let key = 0; key < 10_000; key += 1) counter.hit(String(key), 0)
    expect(counter.hit('0', 1)).toBe(2)
    counter.hit('one more', 2)
    expect(counter.hit('0', 3)).toBe(1)
  })
})
