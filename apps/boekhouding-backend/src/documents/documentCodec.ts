import * as Y from 'yjs'
import {
  applyStateToDoc,
  changesOf,
  checkDoc,
  InvalidStateError,
  LAYOUT_VERSION,
  MalformedDocError,
  stateFromDoc,
  type AssessmentState,
  type DocChanges,
} from '@overheid-assessment/sync'
import { validateState } from '../utils/validateState.js'
import { stateUrn } from '../utils/versionHash.js'
import { applyUpdate, MAX_DOCUMENT_MS } from './applyUpdate.js'
import { inFirstRows } from './firstRows.js'
import { rowNumbersOf } from './rows.js'
import { isTextFor } from './textTasks.js'

// The server writes under the generation of a document as its Yjs client id.
// One id for every save keeps the document small. A new one for every rebuild
// keeps two generations from sharing the ids of their characters. Higher ids
// are for browsers.
export const MAX_GENERATION = 65_535

// A state with more open-text answers than this gets no document. An empty one
// counts too: the document has a text for each of them.
export const MAX_OPEN_TEXTS = 2_000

// A document that keeps more than this of rows and answers that are gone is
// built anew, unless it leads.
export const MAX_REMOVED = 4_000

// A document that somebody opens is built anew when it holds more client ids
// than this, or more pieces next to those of its content. Every visit to a page
// that writes in it has a client id of its own.
export const MAX_CLIENT_IDS = 10_000
export const MAX_PIECES = 100_000

// A page that is in it already goes on up to this many times those limits.
export const WRITE_ROOM = 2

export interface StoredDocument {
  generation: number
  layout: number
  state: Uint8Array
}

/**
 * Why a stored document could not take a state: its bytes cannot be read in
 * time, it waits for a part that never came, it has another layout version, it
 * is for another questionnaire, it holds something the layout does not allow,
 * or it holds more than one of the limits above allows.
 */
export type RebuildReason = 'undecodable' | 'pending' | 'layout' | 'urn' | 'malformed' | 'outgrown'

export type SyncOutcome =
  | { kind: 'created'; generation: number; state: Uint8Array }
  | { kind: 'updated' | 'unchanged'; generation: number; state: Uint8Array; changes: DocChanges }
  | { kind: 'rebuilt'; generation: number; state: Uint8Array; reason: RebuildReason }
  // The name of the error and not its message, which can repeat a key of the state.
  | { kind: 'skipped'; error: string }

// A document on its way from the stored bytes to the next ones.
interface OpenDocument {
  generation: number
  /** Undefined when there is none to go on with: none is stored, or its bytes are of no use. */
  doc?: Y.Doc
  /** Why this is not the stored document. */
  reason?: RebuildReason
  /** The stored bytes, for as long as they hold what the document holds. */
  bytes?: Uint8Array
}

type LaidDocument = OpenDocument & { doc: Y.Doc; changes?: DocChanges }

// Makes the document hold the state. Throws when the document cannot take it,
// or holds anything outside the layout then.
function write(doc: Y.Doc, state: unknown): { writes: number; transaction: Y.Transaction } {
  const written = doc.transact(transaction => ({
    writes: applyStateToDoc(doc, state as AssessmentState, { isText: isTextFor(stateUrn(state)) }),
    transaction,
  }))
  const problems = checkDoc(doc)
  if (problems.length > 0) throw new MalformedDocError(problems)
  return written
}

function open(stored: StoredDocument | undefined): OpenDocument {
  if (stored === undefined) return { generation: 0 }
  const { generation, state } = stored
  if (generation > MAX_GENERATION) return { generation }
  const doc = load(stored)
  return typeof doc === 'string' ? { generation, reason: doc } : { generation, doc, bytes: state }
}

function load(stored: StoredDocument): Y.Doc | RebuildReason {
  return stored.layout === LAYOUT_VERSION ? decode(stored) : 'layout'
}

function decode(stored: StoredDocument): Y.Doc | RebuildReason {
  const doc = new Y.Doc()
  try {
    applyUpdate(doc, stored.state, MAX_DOCUMENT_MS)
  } catch {
    return 'undecodable'
  }
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return 'pending'
  // Only now: Yjs gives a document another client id when an update brings in
  // items under the id it has.
  doc.clientID = stored.generation
  return doc
}

/**
 * Every number that a row in the stored document has or had, also in another
 * layout, or none when its bytes cannot be read.
 */
export function rowNumbersIn(stored: StoredDocument): Set<number> {
  const doc = decode(stored)
  return typeof doc === 'string' ? new Set() : rowNumbersOf(doc)
}

// Yjs keeps every key that a map has had, and the name of every text that has
// held something. A document that was just built has none that are gone, so it
// is never built anew for the state it was built for.
function countRemoved(doc: Y.Doc): number {
  let count = 0
  for (const type of doc.share.values()) {
    if (type._start !== null && type._length === 0) count++
    for (const item of type._map.values()) {
      if (item.deleted) count++
    }
  }
  return count
}

// Next to the pieces of its content, which are one for each entry and one for
// each text. A document that was just built has none of these either.
function countPieces(doc: Y.Doc): number {
  let count = 0
  for (const pieces of doc.store.clients.values()) count += pieces.length
  for (const type of doc.share.values()) {
    if (type._length > 0) count--
    for (const item of type._map.values()) {
      if (!item.deleted) count--
    }
  }
  return count
}

/** Every answer to an open text question, also an empty one. */
export function countOpenTexts(state: unknown): number {
  const { answers } = (state ?? {}) as { answers?: Record<string, unknown> }
  const isText = isTextFor(stateUrn(state))
  let count = 0
  const add = (holder: unknown) => {
    for (const [key, answer] of Object.entries(holder ?? {})) {
      // A repeatable question without sub-questions has its row in the key: `7.1[3]`.
      if (typeof answer?.value === 'string' && isText(key.replace(/\[\d+\]$/, ''))) count++
    }
  }
  add(answers)
  for (const rows of Object.values(answers ?? {})) {
    if (Array.isArray(rows)) rows.forEach(add)
  }
  return count
}

type Outgrown = (doc: Y.Doc) => boolean

const keepsTooMuch: Outgrown = doc => countRemoved(doc) > MAX_REMOVED
const holdsMoreThan = (times: number): Outgrown => doc =>
  doc.store.clients.size > times * MAX_CLIENT_IDS || countPieces(doc) > times * MAX_PIECES
const never: Outgrown = () => false

// Makes the document hold the state, or a new one of the next generation when
// it cannot or is outgrown. An error means that no document can, and leaves
// this one as it was unless it was malformed already.
function lay(open: OpenDocument, state: unknown, isOutgrown: Outgrown): LaidDocument | { error: string } {
  if (countOpenTexts(state) > MAX_OPEN_TEXTS) return { error: 'OpenTextLimit' }
  let { generation, doc, reason, bytes } = open
  if (doc !== undefined) {
    try {
      const { writes, transaction } = write(doc, state)
      if (!isOutgrown(doc)) {
        return { generation, doc, reason, bytes: writes === 0 ? bytes : undefined, changes: changesOf(transaction) }
      }
      reason = 'outgrown'
    } catch (error) {
      reason = error instanceof InvalidStateError ? 'urn' : 'malformed'
    }
  }

  generation++
  if (generation > MAX_GENERATION) return { error: 'GenerationLimit' }
  doc = new Y.Doc()
  doc.clientID = generation
  try {
    write(doc, state)
  } catch (error) {
    return { error: (error as Error).name }
  }
  return { generation, doc, reason }
}

function outcomeOf(stored: StoredDocument | undefined, laid: LaidDocument | { error: string }): SyncOutcome {
  if ('error' in laid) return { kind: 'skipped', ...laid }
  const { generation, doc, reason, bytes, changes } = laid
  const state = bytes ?? Y.encodeStateAsUpdate(doc)
  if (stored === undefined) return { kind: 'created', generation, state }
  if (reason !== undefined) return { kind: 'rebuilt', generation, state, reason }
  return { kind: bytes ? 'unchanged' : 'updated', generation, state, changes: changes! }
}

/**
 * The document that holds this state: the stored one with the difference
 * written into it, or a new one when there is none or it cannot take the
 * state. Never throws. A state that a new document refuses too, or that holds
 * more than MAX_OPEN_TEXTS, is skipped.
 */
export function syncState(stored: StoredDocument | undefined, next: unknown): SyncOutcome {
  return outcomeOf(stored, lay(open(stored), inFirstRows(next), keepsTooMuch))
}

export type CaughtUp =
  | { outcome: Extract<SyncOutcome, { kind: 'skipped' }> }
  | { outcome: Exclude<SyncOutcome, { kind: 'skipped' }>; doc: Y.Doc; held: AssessmentState }

/**
 * The document that holds the stored state, for a browser to go on from, and
 * that state as the document holds it. As syncState, but with MAX_CLIENT_IDS
 * and MAX_PIECES as limits, or this many times those, and it skips a state
 * that would not come back from the document in the format of a save.
 */
export function catchUp(stored: StoredDocument | undefined, current: unknown, room = 1): CaughtUp {
  const state = inFirstRows(current)
  const laid = lay(open(stored), state, holdsMoreThan(room))
  const outcome = outcomeOf(stored, laid)
  if (outcome.kind === 'skipped') return { outcome }
  const { doc } = laid as LaidDocument
  const held = stateFromDoc(doc, { previous: state as AssessmentState })
  return validateState(held).valid ? { outcome, doc, held } : { outcome: { kind: 'skipped', error: 'InvalidDerivedState' } }
}

/**
 * What a write through the document gives: the state that is stored now and the
 * one to store, both as the document holds them. For a state that is skipped
 * they are as they came.
 */
export interface LedState {
  outcome: SyncOutcome
  before: unknown
  after: unknown
  /** Whether the document held the stored state, or was made to. */
  heldCurrent: boolean
  /** Whether that took a change of the stored document. */
  wasBehind: boolean
}

/**
 * Lays the next state over the document and reads back what the document holds
 * then, which is the state to store. The stored state goes over it first: a
 * server that does not write the document can have stored that one. Never
 * throws, and skips a state as syncState does.
 */
export function leadState(stored: StoredDocument | undefined, current: unknown, next: unknown): LedState {
  const opened = open(stored)
  const [held, wanted] = [inFirstRows(current), inFirstRows(next)]
  const caughtUp = lay(opened, held, never)
  const heldCurrent = !('error' in caughtUp)
  const wasBehind = stored !== undefined && !(heldCurrent && caughtUp.bytes)
  // Read before the next state goes into the same document.
  const before = heldCurrent ? stateFromDoc(caughtUp.doc, { previous: held as AssessmentState }) : current

  const laid = lay(heldCurrent ? caughtUp : opened, wanted, never)
  const after = 'error' in laid ? next : stateFromDoc(laid.doc, { previous: wanted as AssessmentState })
  const outcome = outcomeOf(stored, 'error' in laid || validateState(after).valid ? laid : { error: 'InvalidDerivedState' })
  return outcome.kind === 'skipped'
    ? { outcome, before: current, after: next, heldCurrent, wasBehind }
    : { outcome, before, after, heldCurrent, wasBehind }
}

const EMPTY = Y.encodeStateAsUpdate(new Y.Doc())

/**
 * What stays of a stored document when a state is skipped: no content, and the
 * next generation for the state that fills it again. Past the last generation
 * none does. Undefined for a document that is empty already.
 */
export function emptied({ generation, state }: StoredDocument): StoredDocument | undefined {
  if (Buffer.compare(state, EMPTY) === 0) return undefined
  return { generation: generation + 1, layout: LAYOUT_VERSION, state: EMPTY }
}
