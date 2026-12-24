import { OUTPUT_SCHEMA_URL } from '../../src/translate.js'
import type { AssessmentState } from '../../src/types.js'

// Written without the package's own code, so that the properties compare the
// package against a second description of what it should do.

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const byNumber = (a: string, b: string): number => parseInt(a, 10) - parseInt(b, 10) || byCodeUnit(a, b)
const isObject = (item: unknown): item is Record<string, unknown> =>
  item !== null && typeof item === 'object' && !Array.isArray(item)
const isAnswer = (item: unknown): item is Record<string, unknown> => isObject(item) && 'value' in item

export interface Flat {
  /** Address to the JSON text of what the document should hold there. */
  answers: Map<string, string>
  instances: Set<string>
  completed: Set<string>
}

/** What a state asks of the document, by address. */
export function flat(state: AssessmentState): Flat {
  const result: Flat = {
    answers: new Map(),
    instances: new Set(),
    completed: new Set(state.metadata.completedTasks ?? []),
  }
  const hold = (address: string, item: unknown): void => {
    result.answers.set(address, JSON.stringify(isAnswer(item) ? { value: item.value } : { raw: item }))
  }
  for (const [key, item] of Object.entries(state.answers)) {
    if (!Array.isArray(item)) {
      hold(key, item)
      continue
    }
    for (const element of item) {
      result.instances.add(`${key}[${element._index}]`)
      for (const [child, entry] of Object.entries(element)) {
        if (child !== '_index') hold(`${key}[${element._index}]/${child}`, entry)
      }
    }
  }
  return result
}

/**
 * The state a round trip through the document gives back: every property and
 * every answer kept, in a fixed order. Rows that share an index become one
 * row, a group without rows disappears, and completed sections are a sorted
 * set.
 */
export function normalForm(state: AssessmentState): AssessmentState {
  const answers: Record<string, unknown> = {}
  for (const key of Object.keys(state.answers).sort(byCodeUnit)) {
    const item = state.answers[key]
    if (!Array.isArray(item)) {
      const { value, ...rest } = item as Record<string, unknown>
      answers[key] = { value, ...rest }
      continue
    }
    const rows = new Map<number, Record<string, unknown>>()
    for (const element of item) rows.set(element._index, { ...rows.get(element._index), ...element })
    if (rows.size === 0) continue
    answers[key] = [...rows.keys()]
      .sort((a, b) => a - b)
      .map((at) => {
        const fields = rows.get(at) as Record<string, unknown>
        const element: Record<string, unknown> = { _index: at }
        for (const child of Object.keys(fields).sort(byCodeUnit)) {
          if (child === '_index') continue
          const entry = fields[child]
          element[child] = isAnswer(entry) ? { value: entry.value, ...entry } : entry
        }
        return element
      })
  }

  const { $schema: _schema, metadata, answers: _answers, _prescanAnswers: prescan, ...unknown } = state
  const { completedTasks = [], ...kept } = metadata
  const normal: Record<string, unknown> = { $schema: OUTPUT_SCHEMA_URL, metadata: { ...kept }, answers }
  const completed = [...new Set(completedTasks)].sort(byNumber)
  if (completed.length > 0) (normal.metadata as Record<string, unknown>).completedTasks = completed
  if (prescan !== undefined && Object.keys(prescan).length > 0) {
    normal._prescanAnswers = Object.fromEntries(
      Object.keys(prescan)
        .sort(byCodeUnit)
        .map((key) => [key, prescan[key]]),
    )
  }
  return Object.assign(normal, unknown) as AssessmentState
}
