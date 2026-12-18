/**
 * Word-level diff between two strings, for showing a user what a reformulation
 * changed before they accept or discard it. Dependency-free: a classic
 * longest-common-subsequence (LCS) over whitespace-separated tokens.
 *
 * Tokens keep their trailing whitespace so the rendered diff reproduces the
 * original spacing (and newlines) exactly. The result is a flat list of
 * segments the UI can style: unchanged text, removed text (old only), and
 * added text (new only).
 */

export type DiffType = 'equal' | 'added' | 'removed'

export interface DiffSegment {
  type: DiffType
  value: string
}

/**
 * Split into tokens that each carry their trailing whitespace, so joining the
 * tokens back together reproduces the input verbatim. A run of non-whitespace
 * takes its trailing whitespace with it; a leading/standalone run of
 * whitespace becomes its own token.
 */
function tokenize(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? []
}

/** The comparable core of a token: its non-whitespace content. */
function key(token: string): string {
  return token.trim()
}

export function diffWords(oldText: string, newText: string): DiffSegment[] {
  const a = tokenize(oldText)
  const b = tokenize(newText)

  // LCS length table. For a single answer field the token counts stay small,
  // so an O(n*m) table is fine. lcs[i][j] = length of the longest common
  // subsequence of a[i:] and b[j:].
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  )
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = key(a[i]) === key(b[j]) && key(a[i]) !== ''
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  const segments: DiffSegment[] = []
  const push = (type: DiffType, value: string) => {
    const last = segments[segments.length - 1]
    if (last && last.type === type) last.value += value
    else segments.push({ type, value })
  }

  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (key(a[i]) === key(b[j]) && key(a[i]) !== '') {
      push('equal', b[j])
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push('removed', a[i])
      i++
    } else {
      push('added', b[j])
      j++
    }
  }
  while (i < a.length) push('removed', a[i++])
  while (j < b.length) push('added', b[j++])

  return segments
}

/** True when the diff contains any added or removed text. */
export function hasChanges(segments: DiffSegment[]): boolean {
  return segments.some((segment) => segment.type !== 'equal')
}