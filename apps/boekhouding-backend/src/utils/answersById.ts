import { buildInstanceId } from './fieldId.js'

type Answers = Record<string, unknown>
type Row = Record<string, unknown> & { _index: number }

// group: the key of the group whose row holds the answer, null for a loose key.
export type HeldAnswer = { value: unknown; group: string | null }

function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Number.isInteger((value as Row)._index)
}

// The longer key is the group nearest to the answer. At the same length the
// later key counts, which is the order jsonb hands the keys back in.
function outranks(group: string, other: string): boolean {
  return group.length > other.length || (group.length === other.length && group > other)
}

// Under the id of its parent task, a row of a nested group holds the _index of
// the parent row it belongs to. That is a property of the row, not an answer.
export function isParentLink(group: string, childKey: string, value: unknown): value is number {
  return typeof value === 'number' && group.startsWith(`${childKey}.`)
}

/**
 * Every answer of a state by the id the version history names it with
 * ("2.1.1[0]" for an answer of a row).
 *
 * A state can hold an answer of a row more than once: under a loose key and
 * inside its row, or in the rows of two groups. The row then counts before
 * the loose key and the nearest group before another, in whatever order the
 * keys come. Whatever reads a state on the server reads it through here, so
 * no two readers can disagree about an answer. flattenGroupedAnswers in
 * packages/assessment-core reads the same way for the browser:
 * test/answersByIdConformance.test.ts holds the two together.
 */
export function answersById(answers: Answers): Map<string, HeldAnswer> {
  const held = new Map<string, HeldAnswer>()

  for (const [key, entry] of Object.entries(answers)) {
    if (!Array.isArray(entry)) {
      if (!held.has(key)) held.set(key, { value: entry, group: null })
      continue
    }
    for (const row of entry) {
      if (!isRow(row)) continue
      for (const [childKey, value] of Object.entries(row)) {
        if (childKey === '_index' || isParentLink(key, childKey, value)) continue
        const id = buildInstanceId(childKey, row._index)
        const other = held.get(id)?.group
        if (typeof other === 'string' && other !== key && outranks(other, key)) continue
        held.set(id, { value, group: key })
      }
    }
  }

  return held
}

// A state can hold tens of thousands of copies: a line in the log names the
// first of them and says how many there were.
export const REPEATED_PLACES_LOGGED = 20

/**
 * The state with one copy of every answer: the one answersById counts. What
 * is stored then reads the same for a reader that picks differently, such as
 * a tab that was opened before this release.
 *
 * For a state that passed validateState. Returns the places it left a copy
 * out of, without the answers, so the caller can log them.
 */

export function dropRepeatedAnswers(state: unknown): { state: unknown; dropped: string[] } {
  const source = (state as { answers: Record<string, unknown | Row[]> }).answers
  const held = answersById(source)
  const dropped: string[] = []
  const answers: Answers = {}

  for (const [key, entry] of Object.entries(source)) {
    if (!Array.isArray(entry)) {
      if (held.get(key)!.group === null) answers[key] = entry
      else dropped.push(key)
      continue
    }
    answers[key] = entry.map((row: Row) => Object.fromEntries(
      Object.entries(row).filter(([childKey, value]) => {
        if (childKey === '_index' || isParentLink(key, childKey, value) || held.get(buildInstanceId(childKey, row._index))!.group === key) return true
        dropped.push(`${key}[${row._index}] ${childKey}`)
        return false
      }),
    ))
  }

  return dropped.length > 0 ? { state: { ...(state as object), answers }, dropped } : { state, dropped }
}
