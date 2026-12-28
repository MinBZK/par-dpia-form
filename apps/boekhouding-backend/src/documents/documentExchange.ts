// What a browser that works in the document itself asks of the server.
import { and, eq, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import * as Y from 'yjs'
import { LAYOUT_VERSION } from '@overheid-assessment/sync'
import { db } from '../db/connection.js'
import { assessmentDocuments, assessmentInstances } from '../db/schema.js'
import type { Transaction } from '../utils/versionClosing.js'
import { catchUp } from './documentCodec.js'
import { LINEAGE, readStored, storeDocument, type Position } from './documentService.js'
import { DocumentRefusal } from './refusals.js'

export interface OpenedDocument extends Position {
  /** The revision of the assessment that this is the content of. */
  revision: number
  layout: number
  state: Uint8Array
}

/** What is stored for an assessment, under its row lock. Undefined when it is gone. */
export async function lockStored(tx: Transaction, assessmentId: string) {
  await tx
    .select({ id: assessmentInstances.id })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
    .for('update')
  return readStored(tx, assessmentId)
}

/** The lineage of the stored document, or undefined when there is none. */
export async function lineageOf(assessmentId: string): Promise<string | undefined> {
  const [stored] = await db
    .select({ lineage: LINEAGE })
    .from(assessmentDocuments)
    .where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))
  return stored?.lineage
}

// The stored document when it holds the stored state as it is.
async function readUpToDate(assessmentId: string): Promise<OpenedDocument | undefined> {
  const held = await readStored(db, assessmentId)
  if (held?.stored === undefined || held.stored.revision !== held.revision) return undefined
  const { current, revision, stored: { lineage, seq, state, ...stored } } = held
  if (catchUp({ ...stored, state }, current).outcome.kind !== 'unchanged') return undefined
  return { lineage, seq, revision, layout: LAYOUT_VERSION, state }
}

/**
 * The document of an assessment as the server holds it. Makes it hold the
 * stored state first, which can take a new document, and takes the lock of the
 * assessment only for that. The state and the revision of the assessment stay
 * as they are. When the document changed, `moved` hears its revision and its
 * new `seq` after the transaction, also when no document can hold the state.
 */
export async function openDocument(
  assessmentId: string,
  log: FastifyBaseLogger,
  moved: (revision: number, seq: number) => void,
): Promise<OpenedDocument> {
  const upToDate = await readUpToDate(assessmentId)
  if (upToDate) return upToDate
  const { opened, revision, movedTo } = await db.transaction(async (tx) => {
    const held = await lockStored(tx, assessmentId)
    if (held === undefined) return {}
    const { current, revision, stored } = held
    const { outcome } = catchUp(stored, current)
    const isBehind = stored?.revision !== revision || outcome.kind !== 'unchanged'
    const { position, movedTo } = await storeDocument(tx, { stored, outcome, isBehind }, {
      assessmentId, state: current, edits: [], lockedRevision: revision, revision, log,
    })
    const opened = position && outcome.kind !== 'skipped' ? { ...position, revision, layout: LAYOUT_VERSION, state: outcome.state } : undefined
    return { opened, revision, movedTo }
  })
  if (movedTo !== undefined) moved(revision, movedTo)
  // After the transaction, which may have emptied the stored document.
  if (opened === undefined) throw new DocumentRefusal('document-unavailable')
  return opened
}

export interface PullRequest extends Position {
  /** Y.encodeStateVector of what the browser holds. */
  vector: Uint8Array
}

export interface PulledDocument extends Position {
  revision: number
  /** What the browser lacks. */
  update: Uint8Array
}

function diffUpdate(state: Uint8Array, vector: Uint8Array): Uint8Array {
  try {
    return Y.diffUpdate(state, vector)
  } catch {
    // The bytes cannot be read. Opening the document builds it anew.
    throw new DocumentRefusal('lineage')
  }
}

/**
 * What a browser lacks of the stored document, or null when it has the latest.
 * Takes no lock and builds nothing: a state that a server without documents
 * stored comes along after the next open or save.
 */
export async function pullDocument(
  assessmentId: string,
  { lineage, seq, vector }: PullRequest,
): Promise<PulledDocument | null> {
  const [stored] = await db
    .select({
      seq: assessmentDocuments.seq,
      revision: assessmentDocuments.revision,
      state: sql<Uint8Array | null>`case when ${assessmentDocuments.seq} > ${seq} then ${assessmentDocuments.state} end`,
    })
    .from(assessmentDocuments)
    .where(and(
      eq(assessmentDocuments.assessmentInstanceId, assessmentId),
      eq(LINEAGE, lineage),
      eq(assessmentDocuments.layout, LAYOUT_VERSION),
      // A lower one means that the stored document went back in time.
      sql`${assessmentDocuments.seq} >= ${seq}`,
    ))
  if (stored === undefined) throw new DocumentRefusal('lineage')
  const { state, ...position } = stored
  if (state === null) return null
  return { lineage, ...position, update: diffUpdate(state, vector) }
}
