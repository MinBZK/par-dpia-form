import { InvalidAddressError } from './errors.js'

// Both patterns are the ones in schemas/assessment-output.v2.schema.json.
// test/conformance.test.ts fails when they drift apart.
export const TASK_ID_PATTERN = /^[0-9]+(\.[A-Za-z0-9-]+){0,31}$/
export const ANSWER_KEY_PATTERN = /^[0-9]+(\.[A-Za-z0-9-]+){0,31}(\[(0|[1-9][0-9]{0,8})\])?$/

// The longest task id in sources/ has 30 characters. Without a limit a key of
// a megabyte is a valid address, and a document keeps every key it ever held.
export const MAX_KEY_LENGTH = 128
/** Six digits: a row index goes up to 999999. */
export const MAX_INDEX_DIGITS = 6

const INDEXED = /^(.+)\[(0|[1-9][0-9]*)\]$/

export function isAnswerKey(key: string): boolean {
  return key.length <= MAX_KEY_LENGTH && ANSWER_KEY_PATTERN.test(key)
}

export function isTaskId(id: string): boolean {
  return id.length <= MAX_KEY_LENGTH && TASK_ID_PATTERN.test(id)
}

export interface Row {
  group: string
  index: number
}

export type ParsedAnswerAddress =
  { key: string; group?: undefined; index?: undefined } | { key: string; group: string; index: number }

/** The address of a row: `2.1` and `3` give `2.1[3]`. */
export function instanceAddress(group: string, index: number): string {
  if (!isAnswerKey(group)) throw new InvalidAddressError(`"${group}" is not a group key`)
  if (!Number.isInteger(index) || index < 0 || index >= 10 ** MAX_INDEX_DIGITS) {
    throw new InvalidAddressError(`${String(index)} is not a row index`)
  }
  return `${group}[${index}]`
}

export function parseInstanceAddress(address: string): Row | null {
  const match = INDEXED.exec(address)
  if (match === null) return null
  const group = match[1] as string
  const digits = match[2] as string
  return digits.length <= MAX_INDEX_DIGITS && isAnswerKey(group) ? { group, index: Number(digits) } : null
}

/** The address of an answer: `0.1`, or `2.1[3]/2.1.2` for a child of a row. */
export function answerAddress(key: string, row?: Row): string {
  if (!isAnswerKey(key)) throw new InvalidAddressError(`"${key}" is not an answer key`)
  return row === undefined ? key : `${instanceAddress(row.group, row.index)}/${key}`
}

export function parseAnswerAddress(address: string): ParsedAnswerAddress | null {
  const slash = address.indexOf('/')
  if (slash === -1) return isAnswerKey(address) ? { key: address } : null
  const row = parseInstanceAddress(address.slice(0, slash))
  const key = address.slice(slash + 1)
  return row !== null && isAnswerKey(key) ? { key, group: row.group, index: row.index } : null
}

export function assertAnswerAddress(address: string): ParsedAnswerAddress {
  const parsed = parseAnswerAddress(address)
  if (parsed === null) throw new InvalidAddressError(`"${address}" is not an answer address`)
  return parsed
}

/**
 * The key diffStates writes to assessment_edits for this answer, to pass to
 * buildFieldUrn: `2.1[3]/2.1.2` gives `2.1.2[3]`.
 */
export function editFieldKey(address: string): string {
  const { key, index } = assertAnswerAddress(address)
  return index === undefined ? key : `${key}[${index}]`
}

/** The task an answer belongs to: `2.1[3]/2.1.2` gives `2.1.2`, `1.a.tekst[0]` gives `1.a.tekst`. */
export function taskIdOf(address: string): string {
  return assertAnswerAddress(address).key.replace(/\[[0-9]+\]$/, '')
}
