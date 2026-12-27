// What browsers write in the document itself. One transaction, in which the
// document, the stored state and the version history change together.
import type { FastifyBaseLogger } from 'fastify'
import * as Y from 'yjs'
import { stateFromDoc, type AssessmentState } from '@overheid-assessment/sync'
import { db } from '../db/connection.js'
import { findEditors } from '../middleware/assessmentAccess.js'
import { compareContent, replaceState, storeContent } from '../utils/contentWrite.js'
import type { EditRecord } from '../utils/diffStates.js'
import type { Transaction } from '../utils/versionClosing.js'
import { stateUrn } from '../utils/versionHash.js'
import { MAX_CLIENT_ID, type InspectedUpdate } from './browserUpdate.js'
import { bindClient, ownersOf } from './documentClients.js'
import { catchUp, countOpenTexts, MAX_GENERATION, MAX_OPEN_TEXTS, WRITE_ROOM } from './documentCodec.js'
import { lockStored } from './documentExchange.js'
import { storeDocument, type Position } from './documentService.js'
import { questionnaireFor } from './questions.js'
import { DocumentRefusal, type RefusalReason } from './refusals.js'
import { WorkingDocument } from './workingDocument.js'

export interface WrittenDocument<Result> extends Position {
  /** The revision of the assessment that this is the content of. */
  revision: number
  /** The document after the write. What a browser lacks is Y.encodeStateAsUpdate of it, against what that browser has. */
  doc: Y.Doc
  /** Whether the write changed the document, which raises `seq`. The content of the assessment can be the same after it. */
  hasMoved: boolean
  /** Whether the write is stored and no document can hold what the assessment holds now. */
  isUnavailable: boolean
  result: Result
}

interface Write {
  tx: Transaction
  document: WorkingDocument
  /** Stores what changed in the document since the last call as the work of this user. */
  record: (userId: string) => Promise<void>
}

/**
 * Lets `work` change the document under the row lock of the assessment, and
 * stores it. The document holds the stored state before that. Throws a
 * DocumentRefusal when there is no document to go on with, and then nothing is
 * stored.
 */
async function writeInDocument<Result>(
  assessmentId: string,
  lineage: string,
  log: FastifyBaseLogger,
  work: (write: Write) => Promise<Result>,
): Promise<WrittenDocument<Result>> {
  return db.transaction(async (tx) => {
    const locked = await lockStored(tx, assessmentId)
    if (locked?.stored?.lineage !== lineage) throw new DocumentRefusal('lineage')
    const { current, revision: lockedRevision, stored } = locked
    const caughtUp = catchUp(stored, current, WRITE_ROOM)
    const questions = questionnaireFor(stateUrn(current))
    if (!('doc' in caughtUp) || questions === undefined) throw new DocumentRefusal('document-unavailable')
    const { outcome } = caughtUp
    if (outcome.kind !== 'updated' && outcome.kind !== 'unchanged') throw new DocumentRefusal('lineage')

    const lastEditedAt = new Date().toISOString()
    const edits: EditRecord[] = []
    let state: AssessmentState = caughtUp.held
    const readState = (doc: Y.Doc) => stateFromDoc(doc, { previous: state, stamp: () => ({ lastEditedAt }) })
    const document = new WorkingDocument(caughtUp.doc, outcome.state, questions, state, readState)
    let revision = lockedRevision
    let recorded = 0

    const record = async (userId: string) => {
      if (document.steps.length === recorded) return
      recorded = document.steps.length
      const next = readState(document.doc)
      const write = { assessmentId, userId, revision }
      const change = compareContent(state, next, { assessmentId, userId, bytes: outcome.state.length, log })
      if (change.sameContent) {
        await replaceState(tx, write, next)
      } else {
        await storeContent(tx, write, change)
        edits.push(...change.edits)
        revision++
      }
      state = next
    }

    const result = await work({ tx, document, record })

    const { doc, changes } = document
    const isUnavailable = countOpenTexts(state) > MAX_OPEN_TEXTS
    const { movedTo } = await storeDocument(tx, {
      stored,
      outcome: isUnavailable
        ? { kind: 'skipped', error: 'OpenTextLimit' }
        : {
            kind: document.steps.length > 0 ? 'updated' : outcome.kind,
            generation: outcome.generation,
            state: document.encode(),
            changes,
          },
      isBehind: outcome.kind === 'updated' || stored.revision !== lockedRevision,
      changes,
    }, { assessmentId, state, edits, lockedRevision, revision, log })
    return { lineage, seq: movedTo ?? stored.seq, revision, doc, hasMoved: movedTo !== undefined, isUnavailable, result }
  })
}

export interface SentUpdate {
  userId: string
  update: InspectedUpdate
  /** What the sender had of the document (Y.encodeStateVector), when it said so. */
  vector?: Uint8Array
}

export type UpdateResult =
  | {
      stored: true
      /** Answers, also those of others, that are no longer there after this update because their row is not. */
      dropped: string[]
    }
  | { stored: false; reason: RefusalReason }

/** The client ids under which the sender has something that is not stored. */
function idsAhead(doc: Y.Doc, vector: Uint8Array | undefined): number[] {
  if (vector === undefined) return []
  return [...Y.decodeStateVector(vector)]
    .filter(([clientId, clock]) => clientId <= MAX_CLIENT_ID && clock > Y.getState(doc.store, clientId))
    .map(([clientId]) => clientId)
}

/**
 * Stores updates of browsers in the order they are given, each as the work of
 * its own author, in one transaction. Gives back for each whether it is
 * stored. A refused one changes nothing, and one after it that builds on it is
 * refused as well, like one of an author who may not write any more. In the
 * version history neighbours of one author are one change. Throws a
 * DocumentRefusal for all of them together when the document is not of this
 * lineage any more, or is gone.
 */
export async function storeUpdates(
  assessmentId: string,
  lineage: string,
  updates: SentUpdate[],
  log: FastifyBaseLogger,
): Promise<WrittenDocument<UpdateResult[]>> {
  return writeInDocument(assessmentId, lineage, log, async ({ tx, document, record }) => {
    const editors = await findEditors(tx, assessmentId, updates.map(({ userId }) => userId))
    const owners = await ownersOf(tx, assessmentId, updates.flatMap(({ update: { clientId }, vector }) =>
      [...(clientId === undefined ? [] : [clientId]), ...idsAhead(document.doc, vector)]))

    const take = async ({ userId, update, vector }: SentUpdate): Promise<string[]> => {
      if (!editors.has(userId)) throw new DocumentRefusal('forbidden')
      const { clientId } = update
      // One that is in the document without an owner was that of somebody who is gone.
      const isOthers = (id: number) => (owners.has(id) ? owners.get(id) !== userId : Y.getState(document.doc.store, id) > 0)
      if (clientId !== undefined && isOthers(clientId)) throw new DocumentRefusal('client-id')
      // Of its own work a page can have more than it sent.
      if (idsAhead(document.doc, vector).some(id => id <= MAX_GENERATION || isOthers(id))) throw new DocumentRefusal('ahead')
      const dropped = document.take(update)
      if (clientId !== undefined && !owners.has(clientId)) {
        await bindClient(tx, { assessmentId, userId, clientId })
        owners.set(clientId, userId)
      }
      return dropped
    }

    const results: UpdateResult[] = []
    for (const [n, sent] of updates.entries()) {
      const mark = document.mark()
      try {
        results.push({ stored: true, dropped: await take(sent) })
      } catch (error) {
        if (!(error instanceof DocumentRefusal)) throw error
        const { reason, check } = error
        log.warn({ assessmentId, reason, check }, 'Document: update refused')
        document.restore(mark)
        results.push({ stored: false, reason })
      }
      if (updates[n + 1]?.userId !== sent.userId) await record(sent.userId)
    }
    return results
  })
}
