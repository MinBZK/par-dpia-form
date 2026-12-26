import { InvalidStateError } from './errors.js'
import type { Json } from './types.js'

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** What a state holds for an answer: an object with a `value`, whatever else it carries. */
export function isAnswerObject(json: unknown): json is Record<string, unknown> {
  return isPlainObject(json) && Object.hasOwn(json, 'value')
}

// Yjs encodes a lone surrogate as U+FFFD, so the replica that wrote it would
// differ from every replica that received it.
export function toWellFormed(text: string): string {
  return text.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')
}

// How deep arrays and objects may nest in one value. A state goes to 4, for a
// row in the pre-scan answers. A value nested thousands deep would end the
// functions below with a RangeError instead of an answer.
export const MAX_JSON_DEPTH = 16

/** A deep copy that Yjs carries unchanged: plain objects and arrays, well-formed strings. */
export function docJson(value: unknown, room = MAX_JSON_DEPTH): Json {
  if (typeof value === 'string') return toWellFormed(value)
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new InvalidStateError('the state holds a number that is not finite')
    return value
  }
  if (!Array.isArray(value) && !isPlainObject(value)) {
    throw new InvalidStateError('the state holds a value that is not JSON')
  }
  if (room === 0) throw new InvalidStateError(`the state holds a value nested deeper than ${MAX_JSON_DEPTH} levels`)
  if (Array.isArray(value)) return value.map((item) => docJson(item, room - 1))
  const copy: { [key: string]: Json } = {}
  for (const [key, item] of Object.entries(value)) {
    if (item === undefined) continue
    // lib0 decodes an object by assignment, which turns this key into a prototype.
    if (key === '__proto__') throw new InvalidStateError('"__proto__" cannot be a key in the state')
    copy[toWellFormed(key)] = docJson(item, room - 1)
  }
  return copy
}

export function isJson(value: unknown, room = MAX_JSON_DEPTH): value is Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (room === 0) return false
  if (Array.isArray(value)) return value.every((item) => isJson(item, room - 1))
  return (
    isPlainObject(value) &&
    Object.entries(value).every(([key, item]) => key !== '__proto__' && isJson(item, room - 1))
  )
}

export function jsonEqual(a: Json, b: Json): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, at) => jsonEqual(item, b[at] as Json))
    )
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key] as Json, b[key] as Json))
  )
}

/** Order by UTF-16 code unit, the same on every replica. */
export function compare(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}
