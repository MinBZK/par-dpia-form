/** Where a caret belongs in a text that changed around it. */
export function caretAfterChange(before: string, after: string, caret: number): number {
  if (after.startsWith(before.slice(0, caret))) return caret
  if (after.endsWith(before.slice(caret))) return after.length - before.length + caret
  return Math.min(caret, after.length)
}
