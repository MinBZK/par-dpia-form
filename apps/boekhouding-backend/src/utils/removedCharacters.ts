// The shortest text between two changes that counts as still there. Anything
// shorter, such as "van de ", is in any two texts.
const PIECE = 12

// Two texts without the start and the end that they share.
function different(before: string, after: string): [string, string] {
  const shortest = Math.min(before.length, after.length)
  let start = 0
  while (start < shortest && before[start] === after[start]) start++
  let end = 0
  while (end < shortest - start && before.at(-1 - end) === after.at(-1 - end)) end++
  return [before.slice(start, before.length - end), after.slice(start, after.length - end)]
}

// Where every piece of the text begins, or -1 when it is in there twice.
function placesOf(text: string, size: number): Map<string, number> {
  const places = new Map<string, number>()
  for (let at = 0; at + size <= text.length; at++) {
    const piece = text.slice(at, at + size)
    places.set(piece, places.has(piece) ? -1 : at)
  }
  return places
}

/**
 * How many characters of `before` are gone in `after`. What counts as still
 * there is in both texts in the same order. So the counts of changes that follow
 * each other add up: between the first text and the last, no more than their sum
 * is gone.
 *
 * The number can be too high and never too low. Text that moved counts, or
 * else what it moved past. So does what stays between two changes when it is
 * shorter than a PIECE or in the text more than once, and with `quick`
 * everything between the first and the last change.
 */
export function removedCharacters(before: string, after: string, quick = false): number {
  const [old, now] = different(before, after)
  if (quick || old === '') return old.length

  const size = Math.min(PIECE, old.length)
  const inNow = placesOf(now, size)
  let removed = 0
  let at = 0
  let place = 0
  // The two texts are cut where they have the same piece, one after another.
  for (const [piece, from] of placesOf(old, size)) {
    const to = inNow.get(piece) ?? -1
    if (from < 0 || to < place) continue
    removed += different(old.slice(at, from), now.slice(place, to))[0].length
    at = from
    place = to
  }
  return removed + different(old.slice(at), now.slice(place))[0].length
}
