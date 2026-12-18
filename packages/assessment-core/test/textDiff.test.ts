import { describe, it, expect } from 'vitest'
import { diffWords, hasChanges, type DiffSegment } from '../src/utils/textDiff'

// Helpers for asserting on the segment list.
const types = (segs: DiffSegment[]) => segs.map((s) => s.type)
const joined = (segs: DiffSegment[], type: DiffSegment['type']) =>
  segs
    .filter((s) => s.type === type)
    .map((s) => s.value)
    .join('')

describe('diffWords', () => {
  it('returns a single equal segment for identical text', () => {
    const segs = diffWords('hallo wereld', 'hallo wereld')
    expect(types(segs)).toEqual(['equal'])
    expect(segs[0].value).toBe('hallo wereld')
  })

  it('marks a replaced word as removed then added', () => {
    const segs = diffWords('een oud woord', 'een nieuw woord')
    expect(types(segs)).toEqual(['equal', 'removed', 'added', 'equal'])
    expect(joined(segs, 'removed').trim()).toBe('oud')
    expect(joined(segs, 'added').trim()).toBe('nieuw')
  })

  it('marks all tokens removed when new text is empty', () => {
    // Exercises the first tail-drain while loop (i < a.length after main loop).
    const segs = diffWords('drie woorden hier', '')
    expect(types(segs)).toEqual(['removed'])
    expect(segs[0].value).toBe('drie woorden hier')
  })

  it('marks all tokens added when old text is empty', () => {
    // Exercises the second tail-drain while loop (j < b.length after main loop).
    const segs = diffWords('', 'drie nieuwe woorden')
    expect(types(segs)).toEqual(['added'])
    expect(segs[0].value).toBe('drie nieuwe woorden')
  })

  it('handles completely different texts', () => {
    const segs = diffWords('aap noot mies', 'wim zus jet')
    expect(types(segs)).not.toContain('equal')
    expect(joined(segs, 'removed').trim()).toBe('aap noot mies')
    expect(joined(segs, 'added').trim()).toBe('wim zus jet')
  })

  it('merges consecutive removed/added segments', () => {
    // Removing two consecutive words produces one 'removed' segment.
    const segs = diffWords('a b c d', 'a d')
    const removed = segs.filter((s) => s.type === 'removed')
    expect(removed).toHaveLength(1)
    expect(removed[0].value.trim()).toBe('b c')
  })

  it('preserves trailing whitespace and newlines in the output', () => {
    const old = 'eerste alinea\n\ntweede alinea'
    const new_ = 'eerste alinea\n\ngewijzigde alinea'
    const segs = diffWords(old, new_)
    // 'eerste alinea\n\n' should be equal; 'tweede' removed; 'gewijzigde' added.
    const equal = joined(segs, 'equal')
    expect(equal).toContain('eerste')
    expect(equal).toContain('\n\n')
    expect(joined(segs, 'removed').trim()).toBe('tweede')
    expect(joined(segs, 'added').trim()).toBe('gewijzigde')
  })

  it('treats tokens as equal by their trimmed key (ignoring surrounding whitespace)', () => {
    // Both tokens have the same word but different trailing whitespace.
    const segs = diffWords('woord  ', 'woord\n')
    expect(types(segs)).toEqual(['equal'])
  })

  it('handles a leading whitespace token without crashing', () => {
    // tokenize produces a leading whitespace token when text starts with spaces.
    const segs = diffWords('  woord', 'woord')
    // The leading whitespace is a pure-whitespace token (key = ''), which the
    // LCS treats as never-equal, so it ends up removed.
    expect(joined(segs, 'removed')).toBe('  ')
    expect(joined(segs, 'equal').trim()).toBe('woord')
  })

  it('returns an empty array for two empty strings', () => {
    expect(diffWords('', '')).toEqual([])
  })
})

describe('hasChanges', () => {
  it('returns false for a fully equal diff', () => {
    expect(hasChanges(diffWords('zelfde tekst', 'zelfde tekst'))).toBe(false)
  })

  it('returns true when there are removed segments', () => {
    expect(hasChanges(diffWords('a b', 'a'))).toBe(true)
  })

  it('returns true when there are added segments', () => {
    expect(hasChanges(diffWords('a', 'a b'))).toBe(true)
  })

  it('returns false for an empty segment list', () => {
    expect(hasChanges([])).toBe(false)
  })
})
