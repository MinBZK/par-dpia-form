import { shortestEdit } from './shortestEdit.js'
import type { Hunk } from './shortestEdit.js'
import { splitsPair } from './text.js'
import type { TextChange } from './types.js'

/** The steps all comparisons of one `diffTextAt` may take together, see `shortestEdit`. */
export const MAX_DIFF_STEPS = 3_000_000

/** Apply changes that are in order and do not overlap. */
export function applyChanges(text: string, changes: readonly TextChange[]): string {
  let result = ''
  let at = 0
  for (const change of changes) {
    result += text.slice(at, change.from) + change.insert
    at = change.to
  }
  return result + text.slice(at)
}

// The number of an item is a piece of its own, so that a list that is numbered anew has equal items.
const LINES = /[ \t]*\d+[.)] |[^\n]*\n|[^\n]+/g
const WORDS = /[\p{L}\p{M}]+|\p{N}+|[^]/gu
const LETTER = /[\p{L}\p{M}]/u
const DIGIT = /\p{N}/u

// Whether `at` falls inside one of the pieces of WORDS.
function splitsWord(text: string, at: number): boolean {
  const [last, next] = [text.charAt(at - 1), text.charAt(at)]
  return (LETTER.test(last) && LETTER.test(next)) || (DIGIT.test(last) && DIGIT.test(next)) || splitsPair(text, at)
}

/**
 * Compare a stretch of two texts by the pieces `pattern` cuts them into. What
 * was typed ends at the caret, so no piece of `after` runs on past it. With
 * `wordsTwice` a piece with letters counts for two and any other for one, so
 * that the way that keeps a word goes before the way that keeps a number.
 */
function compare(
  before: string,
  after: string,
  stretch: Hunk,
  caret: number,
  pattern: RegExp,
  wordsTwice: boolean,
  limit: number,
): { hunks: Hunk[] | null; steps: number } {
  const seen = new Map<string, number>()
  // `items` are equal where the pieces are, `starts` says where each stands in
  // the text. The second item of a word stands at its end and holds nothing.
  const cut = (...parts: string[]): { items: number[]; starts: number[] } => {
    const items: number[] = []
    const starts: number[] = []
    let at = 0
    for (const [piece] of parts.flatMap((part) => [...part.matchAll(pattern)])) {
      const item = seen.get(piece) ?? 2 * seen.size
      seen.set(piece, item)
      items.push(item)
      starts.push(at)
      at += piece.length
      if (wordsTwice && LETTER.test(piece)) {
        items.push(item + 1)
        starts.push(at)
      }
    }
    starts.push(at)
    return { items, starts }
  }
  const { from, to, at, end } = stretch
  const middle = Math.min(Math.max(caret, at), end)
  const old = cut(before.slice(from, to))
  const fresh = cut(after.slice(at, middle), after.slice(middle, end))
  const { hunks, steps } = shortestEdit(old.items, fresh.items, limit)
  const place = (hunk: Hunk): Hunk => ({
    from: from + (old.starts[hunk.from] as number),
    to: from + (old.starts[hunk.to] as number),
    at: at + (fresh.starts[hunk.at] as number),
    end: at + (fresh.starts[hunk.end] as number),
  })
  return { hunks: hunks?.map(place) ?? null, steps }
}

/**
 * What differs within a stretch, by word. Where that takes too many steps it
 * goes by line first and then by word within the lines that differ, so that
 * the lines that did not change stay out of it. Every comparison takes its
 * steps from what the ones before it left.
 */
function compareWithin(before: string, after: string, stretch: Hunk, caret: number): Hunk[] {
  let left = MAX_DIFF_STEPS
  const within = (part: Hunk, pattern: RegExp, wordsTwice: boolean, share: number): Hunk[] | null => {
    const { hunks, steps } = compare(before, after, part, caret, pattern, wordsTwice, Math.floor(left * share))
    left -= steps
    return hunks
  }
  const words = within(stretch, WORDS, true, 1 / 3)
  if (words !== null) return words
  const lines = within(stretch, LINES, true, 1 / 2) ?? [stretch]
  return lines.flatMap((line, index) => {
    if (line.from === line.to || line.at === line.end) return [line]
    const share = 1 / (lines.length - index)
    return within(line, WORDS, true, share / 2) ?? within(line, WORDS, false, share) ?? [line]
  })
}

/**
 * An insert or a removal can often shift and still give the same text ("a b"
 * out of "a a b"). This puts it at the caret, or else where its own ends split
 * no word and where it touches the fewest letters and digits, so that a new
 * word stays whole and what a colleague types at a word stays with it.
 */
function settle(before: string, after: string, hunk: Hunk, caret: number, lowest: number, highest: number): Hunk {
  const inserts = hunk.from === hunk.to
  if (!inserts && hunk.at !== hunk.end) return hunk
  const [text, start, end] = inserts ? [after, hunk.at, hunk.end] : [before, hunk.from, hunk.to]
  const costOf = (shift: number): number => {
    const [from, to] = [hunk.from + shift, hunk.to + shift]
    if (hunk.end + shift === caret && !splitsPair(before, from) && !splitsPair(before, to)) return -1
    const splits = Number(splitsWord(text, start + shift)) + Number(splitsWord(text, end + shift))
    const beside = [before.charAt(from - 1), before.charAt(to)]
    return 3 * splits + beside.filter((unit) => LETTER.test(unit) || DIGIT.test(unit)).length
  }
  let best = 0
  let least = costOf(0)
  const weigh = (shift: number): void => {
    const cost = costOf(shift)
    if (cost < least) [best, least] = [shift, cost]
  }
  for (let shift = -1; hunk.from + shift >= lowest && before[hunk.from + shift] === text[end + shift]; shift--)
    weigh(shift)
  for (let shift = 1; hunk.to + shift <= highest && before[hunk.to + shift - 1] === text[start + shift - 1]; shift++)
    weigh(shift)
  return { from: hunk.from + best, to: hunk.to + best, at: hunk.at + best, end: hunk.end + best }
}

/**
 * Whether the text between two changes goes along with them. Text that is no
 * longer than what changed on both sides of it is more likely typed anew than
 * left standing. Two inserts are marks around a text, two removals take them away.
 */
function belongTogether(one: Hunk, next: Hunk): boolean {
  if (one.from === one.to && next.from === next.to) return false
  if (one.at === one.end && next.at === next.end) return false
  const kept = next.from - one.to
  return [one, next].every(({ from, to, at, end }) => kept <= Math.max(to - from, end - at))
}

/**
 * A stretch without the equal text at its start and its end. What was typed
 * ends at the caret, so the equal end starts no earlier than there, unless the
 * equal start leaves it more.
 */
function trim(before: string, after: string, stretch: Hunk, caret: number): Hunk {
  let { from, to, at, end } = stretch
  const dropEnd = (upTo: number): void => {
    while (to > from && end > Math.max(at, upTo) && before.charCodeAt(to - 1) === after.charCodeAt(end - 1)) {
      to--
      end--
    }
  }
  dropEnd(caret)
  while (from < to && at < end && before.charCodeAt(from) === after.charCodeAt(at)) {
    from++
    at++
  }
  dropEnd(at)
  return { from, to, at, end }
}

// Whether a change is one insert or one removal.
const isOne = (before: string, { from, to, at, end }: Hunk): boolean =>
  (from === to || at === end) && !splitsPair(before, from) && !splitsPair(before, to)

/**
 * The changes that turn `before` into `after`, where `caret` is the position in
 * `after` where the person who made the edit now stands. Leave it out when
 * nobody knows. In order, not overlapping, and none starts or ends inside a
 * surrogate pair.
 *
 * One insert or one removal at the caret is given as it was made, so that a
 * colleague's change among equal characters lands on the right side of it.
 * Anything else changes by whole words. A new word that shares letters with an
 * old one is a new word, and a list that is numbered anew keeps its items.
 */
export function diffTextAt(before: string, after: string, caret = Infinity): TextChange[] {
  if (before === after) return []
  const whole = trim(before, after, { from: 0, to: before.length, at: 0, end: after.length }, caret)
  let found = [whole]
  if (!isOne(before, whole)) {
    while (splitsWord(before, whole.from) || (whole.at !== caret && splitsWord(after, whole.at))) {
      whole.from--
      whole.at--
    }
    while (splitsWord(before, whole.to) || (whole.end !== caret && splitsWord(after, whole.end))) {
      whole.to++
      whole.end++
    }
    found = compareWithin(before, after, whole, caret)
  }
  // The insert or removal at the caret within a change, when that is all of it.
  const typedIn = (hunk: Hunk): Hunk | undefined => {
    const typed = trim(before, after, hunk, caret)
    return isOne(before, typed) && typed.end === caret ? typed : undefined
  }
  const hunks: Hunk[] = []
  for (const [index, hunk] of found.entries()) {
    const [lowest, highest] = [hunks.at(-1)?.to ?? 0, found[index + 1]?.from ?? before.length]
    let next = typedIn(hunk) ?? settle(before, after, hunk, caret, lowest, highest)
    for (let last = hunks.at(-1); last !== undefined && belongTogether(last, next); last = hunks.at(-1)) {
      hunks.pop()
      next = { from: last.from, to: next.to, at: last.at, end: next.end }
      next = typedIn(next) ?? next
    }
    hunks.push(next)
  }
  return hunks.map(({ from, to, at, end }) => ({ from, to, insert: after.slice(at, end) }))
}
