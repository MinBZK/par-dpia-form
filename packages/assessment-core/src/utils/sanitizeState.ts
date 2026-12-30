import { isImageValue } from '../stores/answers'

// $defs/answerKey in schemas/assessment-output.v2.schema.json.
export const ANSWER_KEY = /^[0-9]+(\.[A-Za-z0-9-]+){0,31}(\[(0|[1-9][0-9]{0,8})\])?$/
export const ANSWER_KEY_MAX_LENGTH = 256

export function isValidAnswerKey(key: string): boolean {
  return key.length <= ANSWER_KEY_MAX_LENGTH && ANSWER_KEY.test(key)
}

// The items of metadata.completedTasks in the same schema.
export const TASK_ID = /^[0-9]+(\.[A-Za-z0-9-]+){0,31}$/

export function isValidTaskId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= ANSWER_KEY_MAX_LENGTH && TASK_ID.test(id)
}

export interface SanitizedAnswers {
  answers: Record<string, unknown>
  dropped: string[]
  invalidImages: string[]
}

// A value carrying a data: URI was meant to be an image, so one that
// isImageValue rejects is a broken answer rather than an unrecognised value.
function looksLikeImage(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const data = (value as Record<string, unknown>).data
  return typeof data === 'string' && data.startsWith('data:')
}

// An answer as stored and exported: { value, lastEditedAt }.
function isUnsupportedImageAnswer(answer: unknown): boolean {
  const value = (answer as { value?: unknown } | null)?.value
  return looksLikeImage(value) && !isImageValue(value)
}

/**
 * Copy answers into a fresh object, keeping only keys that are valid task ids.
 *
 * This is the guard against a crafted import: `JSON.parse` turns `"__proto__"`
 * into an own enumerable property, and copying that onto another object with
 * `Object.assign` (which assigns rather than defines) triggers the prototype
 * setter on the target. Every unanswered field would then resolve through the
 * prototype chain, so the form silently shows and saves attacker text while
 * `Object.keys` stays empty. A key that must match the task-id pattern can
 * never be `__proto__`, `constructor` or `prototype`, so the pattern check is
 * what makes the plain assignment below safe.
 */
export function sanitizeAnswers(answers: Record<string, unknown>): SanitizedAnswers {
  const out: Record<string, unknown> = {}
  const dropped: string[] = []
  const invalidImages: string[] = []

  for (const key of Object.keys(answers)) {
    if (!isValidAnswerKey(key)) {
      dropped.push(key)
      continue
    }

    const value = answers[key]
    if (!Array.isArray(value)) {
      if (looksLikeImage(value) && !isImageValue(value)) {
        invalidImages.push(key)
        continue
      }
      // Reported for the import, which refuses the file. Kept here, because
      // loading a stored form runs through this function too.
      if (isUnsupportedImageAnswer(value)) invalidImages.push(key)
      out[key] = value
      continue
    }

    // Repeatable group: keep `_index` plus child answers, drop anything else.
    const elements: Record<string, unknown>[] = []
    for (const element of value as unknown[]) {
      if (element === null || typeof element !== 'object' || Array.isArray(element)) {
        dropped.push(key)
        continue
      }
      const clean: Record<string, unknown> = {}
      for (const childKey of Object.keys(element)) {
        const childValue = (element as Record<string, unknown>)[childKey]
        if (childKey !== '_index' && !isValidAnswerKey(childKey)) {
          dropped.push(`${key}.${childKey}`)
        } else if (looksLikeImage(childValue) && !isImageValue(childValue)) {
          invalidImages.push(childKey)
        } else {
          if (isUnsupportedImageAnswer(childValue)) invalidImages.push(childKey)
          clean[childKey] = childValue
        }
      }
      elements.push(clean)
    }
    out[key] = elements
  }

  return { answers: out, dropped, invalidImages }
}
