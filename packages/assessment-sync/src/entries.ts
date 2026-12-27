import type * as Y from 'yjs'
import { instanceAddress, parseAnswerAddress, parseInstanceAddress } from './address.js'
import { diffTextAt } from './diff.js'
import { jsonEqual } from './json.js'
import { heldAddresses, parseEntry, rawText, readEntry, rootsOf } from './layout.js'
import type { AnswerRead, Json } from './types.js'
import { editText, putRaw, removeAnswer, setText, setValue } from './write.js'

/** What an answer holds. Null when there is no answer. */
export type Held = AnswerRead | null
/** What a row holds, by address. */
export type RowContent = Record<string, AnswerRead>

/**
 * Something a person changed that the server has not acknowledged. `base` is
 * what stood there before. It is missing when it was too large to keep, or when
 * the host put the entry on the list.
 * `since` is when the oldest of these changes was made.
 */
export type KeptEntry =
  | { kind: 'answer'; address: string; since: number; base?: Held; mine: Held }
  /**
   * `mine` says whether the row should be there. `lost` is what this person had
   * filled in there and was not stored when they removed it, by address. Null
   * stands for what was too large to keep.
   */
  | {
      kind: 'row'
      address: string
      since: number
      base?: RowContent | null
      mine: boolean
      lost?: Record<string, Held>
    }
  /** The address is a task id. */
  | { kind: 'completed'; address: string; since: number; mine: boolean }
  /** An answer that was too large to keep. Only the storage makes these. */
  | { kind: 'left'; address: string; since: number }

/** Characters that one client id wrote in an answer: from a clock up to another. */
export interface Stretch {
  address: string
  client: number
  from: number
  to: number
}

/** What stands at the place of an entry. For a completed task whether it is. */
export type Standing = Held | RowContent | boolean

export function heldAt(doc: Y.Doc, address: string): Held {
  return readEntry(doc, address, parseEntry(address, rootsOf(doc).answers.get(address))) ?? null
}

/** The Yjs client id that wrote a value. Null when there is none. A text has many writers. */
export function writerOf(doc: Y.Doc, address: string): number | null {
  const item = rootsOf(doc).answers._map.get(address)
  return item === undefined || item.deleted ? null : item.id.client
}

/** An empty text, an empty value and no answer are the same to the person who fills in the form. */
function contentOf(held: Held): Json {
  if (held === null) return null
  if (held.kind === 'raw') return { raw: held.raw }
  return held.value === '' ? null : held.value
}

export function sameHeld(a: Held, b: Held): boolean {
  return jsonEqual(contentOf(a), contentOf(b))
}

/** The text an answer holds, or null when it holds something that is not text. */
export function textIn(held: Held): string | null {
  const content = contentOf(held) ?? ''
  return typeof content === 'string' ? content : null
}

/** Gives back whether something of a text that stood there had to go for it. */
export function writeHeld(doc: Y.Doc, address: string, held: Held): boolean {
  if (held === null) removeAnswer(doc, address)
  else if (held.kind === 'value') setValue(doc, address, held.value)
  else if (held.kind === 'raw') putRaw(doc, address, held.raw)
  else {
    // `setText` also writes again what stands between two changes. When two
    // people do that at the same time it stands there twice.
    const changes = diffTextAt(rawText(doc, address), held.value)
    if (changes.length > 0) editText(doc, address, changes)
    else setText(doc, address, held.value)
    return changes.some(({ from, to }) => to > from)
  }
  return false
}

/** Whether an answer belongs to a row: it is under it, or it is the row's own. */
export function isInRow(address: string, row: string): boolean {
  return address === row || address.startsWith(`${row}/`)
}

export function rowContent(doc: Y.Doc, row: string): RowContent | null {
  if (!rootsOf(doc).instances.has(row)) return null
  const content: RowContent = {}
  for (const address of heldAddresses(doc)) {
    const held = isInRow(address, row) ? heldAt(doc, address) : null
    if (held !== null) content[address] = held
  }
  return content
}

export function standingAt(doc: Y.Doc, { kind, address }: { kind: string; address: string }): Standing {
  if (kind === 'completed') return rootsOf(doc).completed.has(address)
  return kind === 'row' ? rowContent(doc, address) : heldAt(doc, address)
}

export function sameRow(a: RowContent | null, b: RowContent | null): boolean {
  if (a === null || b === null) return a === b
  return Object.keys({ ...a, ...b }).every((address) => sameHeld(a[address] ?? null, b[address] ?? null))
}

/** What of an entry did not get into the document, one by one. What went with a removed row is on its own. */
export function partsOf(entry: KeptEntry, doc: Y.Doc): KeptEntry[] {
  if (entry.kind !== 'row' || entry.lost === undefined) return [entry]
  const { lost, ...row } = entry
  const { base, since } = row
  const answers = Object.entries(lost).map(([address, mine]): KeptEntry => {
    if (mine === null) return { kind: 'left', address, since }
    return { kind: 'answer', address, since, ...(base !== undefined && { base: base?.[address] ?? null }), mine }
  })
  return [row, ...answers.filter((part) => part.kind !== 'answer' || !sameHeld(part.mine, heldAt(doc, part.address)))]
}

/** Whether the row of an answer is there: `orphansOf` for one address. True for an answer outside a row. */
export function hasRow(doc: Y.Doc, address: string): boolean {
  const where = parseAnswerAddress(address)
  const row = where?.group === undefined ? parseInstanceAddress(address) : where
  if (row === null) return true
  const { instances } = rootsOf(doc)
  if (instances.has(instanceAddress(row.group, row.index))) return true
  if (where?.group !== undefined || row.index > 0) return false
  return ![...instances.keys()].some((marker) => parseInstanceAddress(marker)?.group === row.group)
}
