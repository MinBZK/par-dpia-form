import type { GroupedAnswerValue } from '../models/assessmentState'
import { flattenGroupedAnswers } from './groupedAnswers'
import { sanitizeAnswers } from './sanitizeState'

/** Flatten stored answers and split off the ones the form cannot read. */
export function readStoredAnswers(answers: Record<string, GroupedAnswerValue>): {
  answers: Record<string, unknown>
  unreadable: string[]
} {
  const flat: Record<string, unknown> = Object.values(answers).some(v => Array.isArray(v))
    ? flattenGroupedAnswers(answers)
    : answers

  // Sanitize here as well as on import: every state passes through this
  // (import, server load, browser storage).
  const { answers: safe } = sanitizeAnswers(flat)
  return { answers: safe, unreadable: Object.keys(flat).filter(key => !Object.hasOwn(safe, key)) }
}
