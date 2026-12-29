import { describe, it, expect } from 'vitest'
import { mapPosition } from '../src/utils/caret'

describe('mapPosition', () => {
  it.each([
    ['text added behind it', 8, 'een twee drie', 'een twee drie vier', 8],
    ['text added ahead of it', 8, 'een twee drie', 'nul een twee drie', 12],
    ['text removed ahead of it', 8, 'een twee drie', 'twee drie', 4],
    ['the text around it replaced', 6, 'een twee drie', 'een zes drie', 7],
    ['everything removed', 3, 'een', '', 0],
    ['repeated letters', 1, 'aa', 'aaa', 1],
  ])('%s', (_, position, before, after, expected) => {
    expect(mapPosition(position, before, after)).toBe(expected)
  })
})
