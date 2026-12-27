/** Items `from` up to `to` of the one list make way for `at` up to `end` of the other. */
export interface Hunk {
  from: number
  to: number
  at: number
  end: number
}

// `last` is the row before the one that holds `i`. The furthest route wins.
const comesByInsert = (last: Uint32Array, i: number): boolean =>
  i === 0 || (i < last.length && (last[i - 1] as number) < (last[i] as number))

/**
 * The shortest way from one list to the other, after E. Myers, "An O(ND)
 * Difference Algorithm and Its Variations" (1986). It takes a step for every
 * route it extends and for every equal pair it passes, and gives null when
 * `limit` steps are not enough.
 */
export function shortestEdit(
  before: readonly number[],
  after: readonly number[],
  limit: number,
): { hunks: Hunk[] | null; steps: number } {
  // rows[d][i] says how far into `before` d edits come on diagonal 2i - d. A
  // diagonal is the position in `before` minus the position in `after`.
  const rows: Uint32Array[] = []
  let steps = 0
  let end = -1
  for (let edits = 0; end < 0; edits++) {
    const last = rows[edits - 1]
    const row = new Uint32Array(edits + 1)
    for (let i = 0; i <= edits && end < 0; i++) {
      let x = 0
      if (last !== undefined) x = comesByInsert(last, i) ? (last[i] as number) : (last[i - 1] as number) + 1
      let y = x - (2 * i - edits)
      steps++
      while (x < before.length && y < after.length && before[x] === after[y] && steps < limit) {
        x++
        y++
        steps++
      }
      if (steps >= limit) return { hunks: null, steps }
      row[i] = x
      if (x >= before.length && y >= after.length) end = i
    }
    rows.push(row)
  }

  const hunks: Hunk[] = []
  for (let edits = rows.length - 1, i = end; edits > 0; edits--) {
    const last = rows[edits - 1] as Uint32Array
    const inserts = comesByInsert(last, i)
    if (!inserts) i--
    const from = last[i] as number
    const at = from - (2 * i - (edits - 1))
    const to = inserts ? from : from + 1
    const upTo = inserts ? at + 1 : at
    const next = hunks[hunks.length - 1]
    if (next !== undefined && next.from === to && next.at === upTo) {
      next.from = from
      next.at = at
    } else {
      hunks.push({ from, to, at, end: upTo })
    }
  }
  return { hunks: hunks.reverse(), steps }
}
