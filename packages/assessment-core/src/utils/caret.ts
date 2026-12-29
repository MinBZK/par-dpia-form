/**
 * Where a position in `before` ends up in `after`: text that changed ahead of
 * it moves it along, text that changed behind it does not.
 */
export function mapPosition(position: number, before: string, after: string): number {
  const shortest = Math.min(before.length, after.length)
  let start = 0
  while (start < shortest && before[start] === after[start]) start++
  let end = 0
  while (end < shortest - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++

  if (position <= start) return position
  if (position >= before.length - end) return position + after.length - before.length
  return after.length - end
}
