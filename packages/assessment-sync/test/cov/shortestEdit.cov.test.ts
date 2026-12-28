import { describe, expect, it } from 'vitest'
import { shortestEdit } from '../../src/shortestEdit.js'

describe('shortestEdit', () => {
  it('gives nothing for equal lists, in a step for each pair and one for the route', () => {
    expect(shortestEdit([], [], 10)).toEqual({ hunks: [], steps: 1 })
    expect(shortestEdit([1, 2, 3], [1, 2, 3], 10)).toEqual({ hunks: [], steps: 4 })
  })

  it('gives what makes way for what, and takes neighbours together', () => {
    expect(shortestEdit([1, 2, 3, 4], [1, 5, 6, 4], 100).hunks).toEqual([{ from: 1, to: 3, at: 1, end: 3 }])
    expect(shortestEdit([1, 2, 3], [1, 3, 4], 100).hunks).toEqual([
      { from: 1, to: 2, at: 1, end: 1 },
      { from: 3, to: 3, at: 2, end: 3 },
    ])
    expect(shortestEdit([], [1, 2], 100).hunks).toEqual([{ from: 0, to: 0, at: 0, end: 2 }])
    expect(shortestEdit([1, 2], [], 100).hunks).toEqual([{ from: 0, to: 2, at: 0, end: 0 }])
  })

  it('stops at its limit', () => {
    const count = (from: number): number[] => Array.from({ length: 100 }, (_, at) => from + at)
    expect(shortestEdit(count(0), count(1000), 500)).toEqual({ hunks: null, steps: 500 })
    expect(shortestEdit(count(0), count(0), 50)).toEqual({ hunks: null, steps: 50 })
    expect(shortestEdit([1], [2], 0)).toEqual({ hunks: null, steps: 1 })
  })
})
