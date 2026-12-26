import type { AssessmentState } from '../../src/types.js'

export const URN = 'urn:nl:dpia:3.0'
export const AT = '2026-01-01T00:00:00.000Z'
export const LATER = '2026-12-23T10:00:00.000Z'

export const answer = (value: unknown, extra: Record<string, unknown> = {}): { value: never; lastEditedAt: string } =>
  ({ value, lastEditedAt: AT, ...extra }) as never

export const stateOf = (answers: Record<string, unknown>, more: Record<string, unknown> = {}): AssessmentState =>
  ({ metadata: { urn: URN, createdAt: AT }, answers, ...more }) as AssessmentState

/** Open text in these tests: task ids that end in `.t` or `.tekst`, and `9.1`. */
export const isText = (taskId: string): boolean =>
  taskId.endsWith('.t') || taskId.endsWith('.tekst') || taskId === '9.1'
export const never = (): boolean => false

export const stamp = (): Record<string, unknown> => ({ lastEditedAt: LATER })

/** The answers of a state with only their values, to compare outcomes at a glance. */
export const valuesOf = (state: AssessmentState): unknown =>
  JSON.parse(JSON.stringify(state.answers), (_key, item) =>
    item !== null && typeof item === 'object' && !Array.isArray(item) && 'value' in item ? item.value : item,
  )
