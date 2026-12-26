import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { diffText, findPart } from '../../src/text.js'
import type { TextChange } from '../../src/types.js'
import { holds } from '../helpers/property.js'

const apply = (before: string, changes: TextChange[]): string => {
  let result = ''
  let at = 0
  for (const change of changes) {
    result += before.slice(at, change.from) + change.insert
    at = change.to
  }
  return result + before.slice(at)
}

const HIGH = '\uD83D'
const GRIN = '\uDE00'
const BEAM = '\uDE01'

// Few different characters, so that a part often fits almost and starts to fit
// again halfway.
const repetitive = (maxLength: number) => fc.string({ unit: fc.constantFrom('a', 'b', HIGH), maxLength })

describe('findPart', () => {
  it('gives what indexOf gives', () =>
    holds(
      fc.property(repetitive(60), repetitive(6), (text, part) => {
        expect(findPart(text, part)).toBe(text.indexOf(part))
      }),
      20,
    ))

  it('gives what indexOf gives for a part that is in the text', () =>
    holds(
      fc.property(repetitive(60), fc.nat(60), fc.nat(60), (text, from, length) => {
        const part = text.slice(from, from + length)
        expect(findPart(text, part)).toBe(text.indexOf(part))
      }),
      20,
    ))
})

describe('diffText', () => {
  it('reports nothing for equal text', () => {
    expect(diffText('', '')).toEqual([])
    expect(diffText('gelijk', 'gelijk')).toEqual([])
  })

  it('finds a single insert, delete or replacement', () => {
    expect(diffText('', 'nieuw')).toEqual([{ from: 0, to: 0, insert: 'nieuw' }])
    expect(diffText('weg', '')).toEqual([{ from: 0, to: 3, insert: '' }])
    expect(diffText('Dit is tekst.', 'Dit is goede tekst.')).toEqual([{ from: 7, to: 7, insert: 'goede ' }])
    expect(diffText('Dit is goede tekst.', 'Dit is tekst.')).toEqual([{ from: 7, to: 13, insert: '' }])
    expect(diffText('een kat', 'een hond')).toEqual([{ from: 4, to: 7, insert: 'hond' }])
    expect(diffText('aa', 'a')).toEqual([{ from: 1, to: 2, insert: '' }])
    expect(diffText('ab', 'abab')).toEqual([{ from: 2, to: 2, insert: 'ab' }])
  })

  it('turns wrapping a selection into two inserts', () => {
    const before = 'Dit is een belangrijk woord in de zin.'
    expect(diffText(before, 'Dit is een **belangrijk woord** in de zin.')).toEqual([
      { from: 11, to: 11, insert: '**' },
      { from: 27, to: 27, insert: '**' },
    ])
    expect(diffText('zie de site', 'zie [de site](https://example.org)')).toEqual([
      { from: 4, to: 4, insert: '[' },
      { from: 11, to: 11, insert: '](https://example.org)' },
    ])
  })

  it('turns unwrapping into two deletes', () => {
    expect(diffText('Dit is een **belangrijk woord** in de zin.', 'Dit is een belangrijk woord in de zin.')).toEqual([
      { from: 11, to: 13, insert: '' },
      { from: 29, to: 31, insert: '' },
    ])
  })

  it('does so for a selection of any length', () => {
    const selection = 'De verwerking is nodig. '.repeat(2000)
    const plain = `Een zin. ${selection} Slot.`
    const bold = `Een zin. **${selection}** Slot.`
    for (const [before, after] of [[plain, bold], [bold, plain]] as const) {
      const changes = diffText(before, after)
      expect(changes).toHaveLength(2)
      expect(apply(before, changes)).toBe(after)
    }
  })

  it('replaces the whole span when an edit touches three places', () => {
    expect(diffText('a\nb\nc', '- a\n- b\n- c')).toEqual([{ from: 0, to: 4, insert: '- a\n- b\n- ' }])
  })

  it('keeps a surrogate pair whole when two emoji share their first half', () => {
    expect(diffText(`a${HIGH}${GRIN}b`, `a${HIGH}${BEAM}b`)).toEqual([{ from: 1, to: 3, insert: `${HIGH}${BEAM}` }])
    expect(diffText(`${HIGH}${GRIN}`, `${HIGH}${BEAM}${HIGH}${GRIN}`)).toEqual([
      { from: 0, to: 0, insert: `${HIGH}${BEAM}` },
    ])
  })

  it('keeps a surrogate pair whole when two emoji share their second half', () => {
    const other = '\uD83E'
    expect(diffText(`a${HIGH}${GRIN}b`, `a${other}${GRIN}b`)).toEqual([{ from: 1, to: 3, insert: `${other}${GRIN}` }])
  })

  it('inserts and deletes whole emoji', () => {
    expect(diffText('a😀b', 'a😀😀b')).toEqual([{ from: 3, to: 3, insert: '😀' }])
    expect(diffText('a😀😀b', 'a😀b')).toEqual([{ from: 3, to: 5, insert: '' }])
    expect(diffText('😀', '**😀**')).toEqual([
      { from: 0, to: 0, insert: '**' },
      { from: 2, to: 2, insert: '**' },
    ])
  })

  it('keeps pairs whole, not emoji: one made of several code points can lose or change a part', () => {
    expect(diffText('👨‍👩‍👧', '👨‍👩‍👦')).toEqual([{ from: 6, to: 8, insert: '👦' }])
    expect(diffText('👍🏽', '👍🏿')).toEqual([{ from: 2, to: 4, insert: '🏿' }])
    expect(diffText('👨‍👩‍👧', '👨‍👧')).toEqual([{ from: 3, to: 6, insert: '' }])
  })

  it('does not wrap or unwrap around half a pair in text that is not well formed', () => {
    expect(diffText(`q${GRIN}z`, `q${HIGH}${GRIN}yz`)).toEqual([{ from: 1, to: 2, insert: `${HIGH}${GRIN}y` }])
    expect(diffText(`q${HIGH}${GRIN}yz`, `q${GRIN}z`)).toEqual([{ from: 1, to: 4, insert: GRIN }])
    expect(diffText(`q${HIGH}z`, `qy${HIGH}${GRIN}z`)).toEqual([{ from: 1, to: 2, insert: `y${HIGH}${GRIN}` }])
    expect(diffText(`qy${HIGH}${GRIN}z`, `q${HIGH}z`)).toEqual([{ from: 1, to: 4, insert: HIGH }])
  })

  it('always describes the edit it was given', () => {
    const texts = ['', 'a', 'ab', 'abc', 'a😀b', '**a**', 'a\nb', '😀😁', 'aXbYc', 'xabcx', 'abcabc']
    for (const before of texts) {
      for (const after of texts) {
        const changes = diffText(before, after)
        expect(apply(before, changes)).toBe(after)
        expect(changes.length).toBeLessThanOrEqual(2)
      }
    }
  })
})
