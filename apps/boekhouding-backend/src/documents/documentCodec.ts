import * as Y from 'yjs'
import {
  applyStateToDoc,
  changesOf,
  checkDoc,
  InvalidStateError,
  LAYOUT_VERSION,
  MalformedDocError,
  type AssessmentState,
  type DocChanges,
} from '@overheid-assessment/sync'
import { stateUrn } from '../utils/versionHash.js'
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
// built anew.
export const MAX_REMOVED = 4_000

export interface StoredDocument {
  generation: number
  layout: number
  state: Uint8Array
}

/**
 * Why a stored document could not take a state: its bytes cannot be read, it
 * waits for a part that never came, it has another layout version, it is for
 * another questionnaire, it holds something the layout does not allow, or it
 * keeps more than MAX_REMOVED of what is gone.
 */
export type RebuildReason = 'undecodable' | 'pending' | 'layout' | 'urn' | 'malformed' | 'outgrown'

export type SyncOutcome =
  | { kind: 'created'; generation: number; state: Uint8Array }
  | { kind: 'updated' | 'unchanged'; generation: number; state: Uint8Array; changes: DocChanges }
  | { kind: 'rebuilt'; generation: number; state: Uint8Array; reason: RebuildReason }
  // The name of the error and not its message, which can repeat a key of the state.
  | { kind: 'skipped'; error: string }

type Built = { generation: number; state: Uint8Array } | { error: string }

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

function load(stored: StoredDocument): Y.Doc | RebuildReason {
  if (stored.layout !== LAYOUT_VERSION) return 'layout'
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, stored.state)
  } catch {
    return 'undecodable'
  }
  if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return 'pending'
  // Only now: Yjs gives a document another client id when an update brings in
  // items under the id it has.
  doc.clientID = stored.generation
  return doc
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

function build(state: unknown, generation: number): Built {
  if (generation > MAX_GENERATION) return { error: 'GenerationLimit' }
  const doc = new Y.Doc()
  doc.clientID = generation
  try {
    write(doc, state)
  } catch (error) {
    return { error: (error as Error).name }
  }
  return { generation, state: Y.encodeStateAsUpdate(doc) }
}

function countOpenTexts(state: unknown): number {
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

/**
 * The document that holds this state: the stored one with the difference
 * written into it, or a new one when there is none or it cannot take the
 * state. Never throws. A state that a new document refuses too, or that holds
 * more than MAX_OPEN_TEXTS, is skipped.
 */
export function syncState(stored: StoredDocument | undefined, next: unknown): SyncOutcome {
  if (countOpenTexts(next) > MAX_OPEN_TEXTS) return { kind: 'skipped', error: 'OpenTextLimit' }
  if (stored === undefined) {
    const built = build(next, 1)
    return 'error' in built ? { kind: 'skipped', ...built } : { kind: 'created', ...built }
  }
  if (stored.generation > MAX_GENERATION) return { kind: 'skipped', error: 'GenerationLimit' }

  let reason: RebuildReason
  const doc = load(stored)
  if (typeof doc === 'string') {
    reason = doc
  } else {
    try {
      const { generation } = stored
      const { writes, transaction } = write(doc, next)
      if (countRemoved(doc) <= MAX_REMOVED) {
        const changes = changesOf(transaction)
        return writes === 0
          ? { kind: 'unchanged', generation, state: stored.state, changes }
          : { kind: 'updated', generation, state: Y.encodeStateAsUpdate(doc), changes }
      }
      reason = 'outgrown'
    } catch (error) {
      reason = error instanceof InvalidStateError ? 'urn' : 'malformed'
    }
  }

  const built = build(next, stored.generation + 1)
  return 'error' in built ? { kind: 'skipped', ...built } : { kind: 'rebuilt', reason, ...built }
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
