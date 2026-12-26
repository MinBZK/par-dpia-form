import type { TextChange } from './types.js'

export const isHigh = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff
export const isLow = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff

// Whether `at` falls between the two halves of a surrogate pair.
export const splitsPair = (text: string, at: number): boolean =>
  at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at))

/**
 * `text.indexOf(part)`, in one pass over each of the two. `borders` holds, for
 * every start of `part`, how much of it is also how it ends: that much still
 * fits when the unit after it does not.
 */
export function findPart(text: string, part: string): number {
  if (part === '') return 0
  if (part.length > text.length) return -1
  const borders = new Uint32Array(part.length)
  const extend = (fits: number, unit: number): number => {
    while (fits > 0 && part.charCodeAt(fits) !== unit) fits = borders[fits - 1] as number
    return part.charCodeAt(fits) === unit ? fits + 1 : 0
  }
  for (let at = 1; at < part.length; at++) {
    borders[at] = extend(borders[at - 1] as number, part.charCodeAt(at))
  }
  let fits = 0
  for (let at = 0; at < text.length; at++) {
    fits = extend(fits, text.charCodeAt(at))
    if (fits === part.length) return at + 1 - fits
  }
  return -1
}

/**
 * The changes that turn `before` into `after`, at most two, in order and not
 * overlapping. No change starts or ends inside a surrogate pair: Yjs replaces
 * both halves of a split pair with U+FFFD.
 */
export function diffText(before: string, after: string): TextChange[] {
  if (before === after) return []
  const shortest = Math.min(before.length, after.length)
  let from = 0
  while (from < shortest && before.charCodeAt(from) === after.charCodeAt(from)) from++
  if (from > 0 && isHigh(before.charCodeAt(from - 1))) from--
  let to = before.length
  let end = after.length
  while (to > from && end > from && before.charCodeAt(to - 1) === after.charCodeAt(end - 1)) {
    to--
    end--
  }
  if (to < before.length && isLow(before.charCodeAt(to))) {
    to++
    end++
  }
  const removed = before.slice(from, to)
  const inserted = after.slice(from, end)

  // Wrapping a selection (bold, a link) inserts on both sides of text that stays.
  const kept = findPart(inserted, removed)
  if (
    kept > 0 &&
    kept + removed.length < inserted.length &&
    !splitsPair(inserted, kept) &&
    !splitsPair(inserted, kept + removed.length)
  ) {
    return [
      { from, to: from, insert: inserted.slice(0, kept) },
      { from: to, to, insert: inserted.slice(kept + removed.length) },
    ]
  }
  const left = findPart(removed, inserted)
  if (
    left > 0 &&
    left + inserted.length < removed.length &&
    !splitsPair(removed, left) &&
    !splitsPair(removed, left + inserted.length)
  ) {
    return [
      { from, to: from + left, insert: '' },
      { from: from + left + inserted.length, to, insert: '' },
    ]
  }
  return [{ from, to, insert: inserted }]
}
