import * as Y from 'yjs'
import { assertAnswerAddress } from './address.js'
import { MalformedDocError } from './errors.js'
import { docJson, isAnswerObject, isJson, isPlainObject } from './json.js'
import type { AnswerRead, Json } from './types.js'

export const LAYOUT_VERSION = 1

export const ROOT = {
  meta: 'meta',
  answers: 'answers',
  instances: 'instances',
  completed: 'completed',
  prescan: 'prescan',
} as const

// An open-text answer is a root-level Y.Text of its own. A Y.Text stored as a
// map value is created by whoever writes first: when two replicas do that at
// the same time one object replaces the other and its typing is lost.
export const TEXT_PREFIX = 't:'

export interface Roots {
  meta: Y.Map<unknown>
  answers: Y.Map<unknown>
  instances: Y.Map<unknown>
  completed: Y.Map<unknown>
  prescan: Y.Map<unknown>
}

export function rootsOf(doc: Y.Doc): Roots {
  return {
    meta: doc.getMap(ROOT.meta),
    answers: doc.getMap(ROOT.answers),
    instances: doc.getMap(ROOT.instances),
    completed: doc.getMap(ROOT.completed),
    prescan: doc.getMap(ROOT.prescan),
  }
}

/** The Y.Text of an open-text answer, to listen to. It gives no event for an answer that is held as a value. */
export function answerText(doc: Y.Doc, address: string): Y.Text {
  assertAnswerAddress(address)
  return doc.getText(TEXT_PREFIX + address)
}

export function textLength(doc: Y.Doc, address: string): number {
  const name = TEXT_PREFIX + address
  return doc.share.has(name) ? doc.getText(name).length : 0
}

export type Entry = { kind: 'text' } | { kind: 'value'; value: Json } | { kind: 'raw'; raw: Json }

/**
 * An entry of the `answers` map: `{ v: json }`, `{ t: 1 }` or `{ r: json }`.
 *
 * `{ r }` is what a row holds under a key that is not an answer. It is read
 * only where a state gives one: under a row, and never an answer object, which
 * would come back as an answer with whatever its writer put next to the value,
 * past the stamp.
 */
export function parseEntry(address: string, stored: unknown): Entry | null {
  if (!isPlainObject(stored)) return null
  const keys = Object.keys(stored)
  if (keys.length !== 1) return null
  const tag = keys[0] as string
  const payload = stored[tag]
  if (tag === 't') return payload === 1 ? { kind: 'text' } : null
  if (!isJson(payload)) return null
  if (tag === 'v') return { kind: 'value', value: payload }
  const isUnderRow = address.includes('/')
  return tag === 'r' && isUnderRow && !isAnswerObject(payload) ? { kind: 'raw', raw: payload } : null
}

/** Every address that holds something: an entry, a non-empty text, or both. */
export function heldAddresses(doc: Y.Doc): Set<string> {
  const held = new Set(rootsOf(doc).answers.keys())
  for (const name of [...doc.share.keys()]) {
    if (name.startsWith(TEXT_PREFIX) && doc.getText(name).length > 0) held.add(name.slice(TEXT_PREFIX.length))
  }
  return held
}

// A non-empty text is the answer whatever the entry says, so that what an
// editor shows is what the state holds.
export function readEntry(doc: Y.Doc, address: string, entry: Entry | null): AnswerRead | undefined {
  if (textLength(doc, address) > 0) return { kind: 'text', value: doc.getText(TEXT_PREFIX + address).toString() }
  if (entry === null) return undefined
  if (entry.kind === 'text') return { kind: 'text', value: '' }
  return entry.kind === 'value'
    ? { kind: 'value', value: docJson(entry.value) }
    : { kind: 'raw', raw: docJson(entry.raw) }
}

/** The answer at an address, or undefined when there is none. */
export function readAnswer(doc: Y.Doc, address: string): AnswerRead | undefined {
  assertAnswerAddress(address)
  const stored = rootsOf(doc).answers.get(address)
  const entry = parseEntry(address, stored)
  if (stored !== undefined && entry === null)
    throw new MalformedDocError([{ kind: 'entry', where: `${ROOT.answers}#${address}` }])
  return readEntry(doc, address, entry)
}

/** The text of an answer as it is stored. Empty for an answer that is not text. */
export function rawText(doc: Y.Doc, address: string): string {
  assertAnswerAddress(address)
  const read = readEntry(doc, address, parseEntry(address, rootsOf(doc).answers.get(address)))
  return read !== undefined && read.kind !== 'raw' && typeof read.value === 'string' ? read.value : ''
}
