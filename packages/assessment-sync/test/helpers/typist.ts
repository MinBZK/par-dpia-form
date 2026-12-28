import * as fc from 'fast-check'

/**
 * A person who edits text, and of whom the test knows what was typed. No typed
 * word stands in the text the test starts with, and each is typed once, so a
 * result can be asked for them without asking a comparison what changed.
 *
 * No old word begins and ends like a typed one either: "burger" with "burgers"
 * pasted over it looks the same as "burger" with an "s" typed behind it.
 */
export const OLD = ['persoon', 'gegevens', 'worden', 'opslag', 'recht', 'inzage', 'eist', 'nodig', 'leeftijd', 'school']
const TYPED: readonly (readonly string[])[] = [
  ['betrokkene', 'bewaartermijn', 'afgesproken', 'overheid', 'verwerker', 'noodzakelijk', 'inwoner', 'grondslag'],
  ['burgers', 'medewerker', 'toestemming', 'verwijderd', 'organisatie', 'onderzoek', 'aanvraag', 'beperkt'],
]
const TYPED_WORD = new RegExp(TYPED.flat().join('|'), 'g')
const WHOLE = new Set([...OLD, 'de', 'of', 'een'])

const between = fc.constantFrom(' ', ' ', ' ', ', ', '. ', '\n', '\n\n', ' de ', ' of een ', '** ', ' (')

/** What stands between the items of a list: a blank line does not end it. */
export const betweenItems = fc.constantFrom<string>('\n', '\n\n')

/** Prose, or a numbered list. Every word of OLD stands in it at most once. */
export const oldText: fc.Arbitrary<string> = fc
  .tuple(
    fc.shuffledSubarray(OLD, { minLength: 1 }),
    fc.array(between, { minLength: 10, maxLength: 10 }),
    fc.nat({ max: 9 }),
    betweenItems,
  )
  .map(([words, gaps, first, gap]) =>
    first < 4
      ? words.map((word, at) => `${word}${at === words.length - 1 ? '.' : gaps[at]}`).join('')
      : words.map((word, at) => `${first + at}. ${word}`).join(gap),
  )

/** One edit: `from` and `to` as parts of the text, how many words, and what stands between and behind them. */
export interface Edit {
  from: number
  size: number
  words: number
  gap: string
  end: string
}
export const edit: fc.Arbitrary<Edit> = fc.record({
  from: fc.nat({ max: 999 }),
  size: fc.oneof(fc.constant(0), fc.nat({ max: 60 }), fc.constant(999)),
  words: fc.nat({ max: 4 }),
  gap: fc.constantFrom(' ', ' ', ', ', '. ', '\n', '\n2. ', ' de '),
  end: fc.constantFrom('', '', ' ', '.', '\n'),
})

const isInWord = (text: string, at: number): boolean =>
  at > 0 && /^(\p{L}{2}|\p{N}{2})$/u.test(text.slice(at - 1, at + 1))

/** What the design system does with the numbers of a list after an edit, and where that leaves the caret. */
export function numbered(text: string, caret: number): { text: string; caret: number } {
  let next = 0
  let blank = 0
  let moved = 0
  let at = 0
  const lines = text.split('\n').map((line) => {
    const start = at
    at += line.length + 1
    const number = /^\d+(?=\. )/.exec(line)?.[0]
    blank = line === '' ? blank + 1 : 0
    if (number === undefined) {
      if (blank !== 1) next = 0
      return line
    }
    next = next === 0 ? Number(number) : next + 1
    if (start + number.length <= caret) moved += `${next}`.length - number.length
    return `${next}${line.slice(number.length)}`
  })
  return { text: lines.join('\n'), caret: caret + moved }
}

export class Typist {
  /** The words this person typed so far. */
  readonly typed: string[] = []
  private readonly left: string[]

  constructor(who: 0 | 1) {
    this.left = [...(TYPED[who] as readonly string[])]
  }

  /**
   * The text after an edit, and where the caret stands. What anybody typed
   * before is never taken out or split. Text over several lines, and text that
   * comes in the place of other text, does not stand against a word: the two
   * would be one new word, which can stand there twice. With `betweenWords`
   * nothing is typed inside a word: without a caret "sburgerschool" can be
   * "burgers" behind the "s", or "sburger" in front of it.
   */
  edit(text: string, { from, size, words, gap, end }: Edit, betweenWords = false): { text: string; caret: number } {
    let start = Math.round((from / 999) * text.length)
    if (size > 0 || betweenWords) while (isInWord(text, start)) start--
    let stop = Math.min(text.length, start + size)
    if (stop > start) while (isInWord(text, stop)) stop++
    for (const { index, 0: word } of text.matchAll(TYPED_WORD)) {
      if (index < start && start < index + word.length) start = index + word.length
      if (index >= start && index < stop) stop = index
    }
    // A piece of a word can begin and end like a typed word, so only whole words go.
    const removed = text.slice(start, Math.max(start, stop)).match(/\p{L}+/gu) ?? []
    const isWhole = !isInWord(text, start) && !isInWord(text, stop) && removed.every((word) => WHOLE.has(word))
    if (stop < start || !isWhole) stop = start
    const fresh = this.left.splice(0, words)
    this.typed.push(...fresh)
    let insert = fresh.length === 0 ? '' : fresh.join(gap) + end
    if (insert !== '' && (stop > start || insert.includes('\n'))) {
      if (isInWord(text.slice(0, start) + insert, start)) insert = ` ${insert}`
      if (isInWord(insert + text.slice(stop), insert.length)) insert += ' '
    }
    return numbered(text.slice(0, start) + insert + text.slice(stop), start + insert.length)
  }
}

export const timesIn = (text: string, word: string): number => text.split(word).length - 1

/** The words of the old text that both texts still hold as they stood in `before`. */
export const keptWords = (before: string, one: string, other: string): string[] =>
  OLD.filter((word) => [before, one, other].every((text) => text.match(/\p{L}+/gu)?.includes(word)))
