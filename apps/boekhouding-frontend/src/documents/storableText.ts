import type { AnswerValue } from '@overheid-assessment/core'

/**
 * Leave out a NUL and half a surrogate pair. They have no visible form, and an
 * answer that holds one cannot be saved.
 */
export function withoutUnstorableCharacters(text: string): string {
  return text.replace(/[\0\p{Surrogate}]/gu, '')
}

/** The same for every text in an answer. */
export function storableValue(value: AnswerValue): AnswerValue {
  if (typeof value === 'string') return withoutUnstorableCharacters(value)
  if (Array.isArray(value)) return value.map(withoutUnstorableCharacters)
  if (value === null) return null
  const texts = Object.entries(value).filter(([, text]) => typeof text === 'string')
  return { ...value, ...Object.fromEntries(texts.map(([name, text]) => [name, withoutUnstorableCharacters(text)])) }
}
