import { describe, expect, it } from 'vitest'
import { removedCharacters } from '../../src/utils/removedCharacters.js'

const [ONE, TWO] = ['De gemeente verwerkt de gegevens van inwoners.', 'Wij bewaren niets langer dan zeven jaar.']

// The least that can have gone: all but the longest row of characters that both
// texts have in the same order.
function leastGone(before: string, after: string): number {
  let best = Array<number>(after.length + 1).fill(0)
  for (const character of before) {
    const next = [0]
    for (let at = 0; at < after.length; at++) next.push(character === after[at] ? best[at] + 1 : Math.max(best[at + 1], next[at]))
    best = next
  }
  return before.length - best[after.length]
}

describe('removedCharacters', () => {
  it.each<[string, string, string, number]>([
    ['nothing changes', ONE, ONE, 0],
    ['text is added at the end', ONE, `${ONE} ${TWO}`, 0],
    ['text is added in the middle of a word', 'gemte', 'gemeente', 0],
    ['text is added at both ends', ONE, `# ${ONE}!`, 0],
    ['a short text gets something on both sides', 'nee', '**nee**', 0],
    ['a text moves to the front', ONE + TWO, `${TWO}${ONE}!`, TWO.length],
    ['a text moves to the end', TWO + ONE, `${ONE}${TWO}!`, ONE.length],
    ['a word is corrected', `De gemeetne. ${TWO}`, `De gemeente. ${TWO}`, 2],
    ['words at both ends are corrected', `teh ${ONE} edn`, `the ${ONE} end`, 4],
    ['text goes from the middle', ONE + TWO + ONE, ONE + ONE, TWO.length],
    ['text goes from both ends', TWO + ONE + TWO, ONE, 2 * TWO.length],
    ['one of two copies goes', ONE + TWO + ONE, `${TWO}!${ONE}`, ONE.length],
    ['the same letter goes', 'x'.repeat(80), 'x'.repeat(20), 60],
    ['everything goes', ONE, '', ONE.length],
  ])('counts what is gone when %s', (_how, before, after, gone) => {
    expect(removedCharacters(before, after)).toBe(gone)
  })

  it('counts a text that is replaced, though the new one has many of the same letters', () => {
    const [before, after] = ['Het is de taak van de gemeente om de aanvraag van een inwoner op tijd te beoordelen.', 'Een medewerker van het team kan de brief van de aanvrager niet zien, en ook niet om inzage vragen.']
    expect(leastGone(before, after)).toBeLessThan(45)
    expect(removedCharacters(before, after)).toBeGreaterThan(70)
  })

  it('counts what stays between two changes when that is short, or in the text more than once', () => {
    expect(removedCharacters('a van de b', 'c van de d')).toBe(10)
    expect(removedCharacters(`a${ONE.repeat(3)}b`, `c${ONE.repeat(3)}d`)).toBe(3 * ONE.length + 2)
  })

  it('counts everything between the first and the last change when it has to be quick', () => {
    expect(removedCharacters(`${ONE}a${TWO}b${ONE}`, `${ONE}c${TWO}d${ONE}`, true)).toBe(TWO.length + 2)
    expect(removedCharacters(ONE, `${ONE}!`, true)).toBe(0)
  })

  it('never counts less than there is gone', () => {
    // mulberry32
    let seed = 18
    const random = (below: number) => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % below
    }
    // Texts that repeat themselves, in which much of what goes is there twice,
    // with changes that take away, add and move.
    const words = ['De ', 'gemeente ', 'verwerkt ', 'persoonsgegevens ']
    const text = (length: number) => Array.from({ length }, () => words[random(words.length)]).join('')
    for (let round = 0; round < 1000; round++) {
      const before = text(random(30))
      let after = before
      for (let change = random(4); change >= 0; change--) {
        const at = random(after.length + 1)
        const [gone, left] = [after.slice(at, at + random(40)), after.slice(0, at) + after.slice(at + random(40))]
        const to = random(left.length + 1)
        after = left.slice(0, to) + (random(2) ? gone : text(random(4))) + left.slice(to)
      }
      expect(removedCharacters(before, after), `${before} -> ${after}`).toBeGreaterThanOrEqual(leastGone(before, after))
    }
  })
})
