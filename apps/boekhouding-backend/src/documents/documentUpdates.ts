// What browsers write in the document itself. One transaction, in which the
// document, the stored state and the version history change together.
import { and, eq } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import * as Y from 'yjs'
import {
  answerAddress,
  MAX_INDEX_DIGITS,
  parseAnswerAddress,
  setText,
  setValue,
  stateFromDoc,
  type AssessmentState,
} from '@overheid-assessment/sync'
import { assessmentDocumentRows } from '../db/schema.js'
import { transactionUntil } from '../db/transactionUntil.js'
import { findEditors } from '../middleware/assessmentAccess.js'
import { compareContent, replaceState, storeContent } from '../utils/contentWrite.js'
import type { EditRecord } from '../utils/diffStates.js'
import { renewedUrn, withUrn } from '../utils/questionnaireVersion.js'
import type { Transaction } from '../utils/versionClosing.js'
import { stateUrn } from '../utils/versionHash.js'
import { MAX_CLIENT_ID, type InspectedUpdate } from './browserUpdate.js'
import { bindClient, ownersOf } from './documentClients.js'
import { catchUp, countOpenTexts, MAX_GENERATION, MAX_OPEN_TEXTS, WRITE_ROOM } from './documentCodec.js'
import { lockStored } from './documentExchange.js'
import { storeDocument, type Position } from './documentService.js'
import { highestIssued, issuedAmong } from './issuedRows.js'
import { questionnaireFor, type Questionnaire } from './questions.js'
import { DocumentRefusal, type RefusalReason } from './refusals.js'
import { highestOf } from './rows.js'
import { rowOf, WorkingDocument } from './workingDocument.js'

export interface WrittenDocument<Result> extends Position {
  /** The revision of the assessment that this is the content of. */
  revision: number
  /** Where the document was before the write, unless it was behind the stored state then. */
  previousSeq?: number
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
  questions: Questionnaire
  /**
   * Stores what changed in the document since the last call as the work of this
   * user. Gives back whether the document went to another version of its
   * questionnaire along with it.
   */
  record: (userId: string) => Promise<boolean>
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
  until?: number,
): Promise<WrittenDocument<Result>> {
  return transactionUntil(until, async (tx) => {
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
      if (document.steps.length === recorded) return false
      const before = state
      const urn = stateUrn(before)!
      const isRenewed = renewedUrn(urn) !== urn
      if (isRenewed) {
        // First, for the document is read against this state when it is measured.
        state = withUrn(before, renewedUrn(urn))
        document.renew(renewedUrn(urn))
      }
      recorded = document.steps.length
      const next = readState(document.doc)
      const write = { assessmentId, userId, revision }
      const change = compareContent(before, next, { assessmentId, userId, bytes: outcome.state.length, log })
      if (change.sameContent) {
        await replaceState(tx, write, next)
      } else {
        await storeContent(tx, write, change)
        edits.push(...change.edits)
        revision++
      }
      state = next
      return isRenewed
    }

    const result = await work({ tx, document, questions, record })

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
    return {
      lineage,
      seq: movedTo ?? stored.seq,
      // What came along in the same change, nobody has seen yet.
      previousSeq: outcome.kind === 'unchanged' ? stored.seq : undefined,
      revision,
      doc,
      hasMoved: movedTo !== undefined,
      isUnavailable,
      result,
    }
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
      /** Nothing of it was new to the document. */
      isKnown?: true
      /** The server changed something of its own along with it, which nobody was sent. */
      hasMore?: true
    }
  | { stored: false; reason: RefusalReason }

/** The client ids under which the sender has something that is not stored. */
function idsAhead(doc: Y.Doc, vector: Uint8Array | undefined): number[] {
  if (vector === undefined) return []
  return [...Y.decodeStateVector(vector)]
    .filter(([clientId, clock]) => clientId <= MAX_CLIENT_ID && clock > Y.getState(doc.store, clientId))
    .map(([clientId]) => clientId)
}

async function requireEditor(tx: Transaction, assessmentId: string, userId: string): Promise<void> {
  if (!(await findEditors(tx, assessmentId, [userId])).has(userId)) throw new DocumentRefusal('forbidden')
}

/**
 * Stores updates of browsers in the order they are given, each as the work of
 * its own author, in one transaction. Gives back for each whether it is
 * stored. A refused one changes nothing, and one after it that builds on it is
 * refused as well, like one of an author who may not write any more. Of an
 * author the document had to be built again for, the rest is not looked at and
 * gets "ahead": whatever one author sends, the others wait for one such refusal
 * at most. In the version history neighbours of one author are one change.
 * Throws a DocumentRefusal for all of them together when the document is not of
 * this lineage any more, or is gone. Stores nothing after `until`, see
 * transactionUntil.
 */
export async function storeUpdates(
  assessmentId: string,
  lineage: string,
  updates: SentUpdate[],
  log: FastifyBaseLogger,
  until?: number,
): Promise<WrittenDocument<UpdateResult[]>> {
  return writeInDocument(assessmentId, lineage, log, async ({ tx, document, record }) => {
    const editors = await findEditors(tx, assessmentId, updates.map(({ userId }) => userId))
    const owners = await ownersOf(tx, assessmentId, updates.flatMap(({ update: { clientId }, vector }) =>
      [...(clientId === undefined ? [] : [clientId]), ...idsAhead(document.doc, vector)]))
    const issued = await issuedAmong(tx, assessmentId, updates
      .flatMap(({ update: { rowNumbers } }) => [...rowNumbers])
      .filter(number => !document.rowNumbers.has(number)))

    const take = async ({ userId, update, vector }: SentUpdate): Promise<string[]> => {
      if (!editors.has(userId)) throw new DocumentRefusal('forbidden')
      const { clientId } = update
      // One that is in the document without an owner was that of somebody who is gone.
      const isOthers = (id: number) => (owners.has(id) ? owners.get(id) !== userId : Y.getState(document.doc.store, id) > 0)
      if (clientId !== undefined && isOthers(clientId)) throw new DocumentRefusal('client-id')
      // Of its own work a page can have more than it sent.
      if (idsAhead(document.doc, vector).some(id => id <= MAX_GENERATION || isOthers(id))) throw new DocumentRefusal('ahead')
      const dropped = document.take(update, issued)
      if (clientId !== undefined && !owners.has(clientId)) {
        await bindClient(tx, { assessmentId, userId, clientId })
        owners.set(clientId, userId)
      }
      return dropped
    }

    const setAside = new Set<string>()
    const tryToTake = async (sent: SentUpdate): Promise<UpdateResult> => {
      const mark = document.mark()
      try {
        const count = document.steps.length
        const dropped = await take(sent)
        const steps = document.steps.length - count
        return { stored: true, dropped, ...(steps === 0 && { isKnown: true }), ...(steps > 1 && { hasMore: true }) }
      } catch (error) {
        if (!(error instanceof DocumentRefusal)) throw error
        const { reason, check } = error
        log.warn({ assessmentId, reason, check }, 'Document: update refused')
        if (document.restore(mark)) setAside.add(sent.userId)
        return { stored: false, reason }
      }
    }

    const results: UpdateResult[] = []
    for (const [n, sent] of updates.entries()) {
      results.push(setAside.has(sent.userId) ? { stored: false, reason: 'ahead' } : await tryToTake(sent))
      if (updates[n + 1]?.userId === sent.userId) continue
      const isRenewed = await record(sent.userId)
      const last = results.findLast(result => result.stored)
      if (isRenewed && last !== undefined) last.hasMore = true
    }
    return results
  }, until)
}

/** Looks no further than one past the size of the two together. */
function lowestFree(...taken: ReadonlySet<number>[]): number {
  let number = 1
  while (taken.some(numbers => numbers.has(number))) number++
  return number
}

export interface RowRequest {
  /** Of the browser's own making. The same one gives the same row. */
  requestId: string
  group: string
  /** The number of the row that this one goes in, for a group in another group. */
  parent?: number
}

export interface AddedRow {
  /** Undefined when the row is not there: the one it goes in is gone, or for a repeated request the row itself. */
  index?: number
  /** The answer that had the place of the first row of the group, and is no longer there. */
  dropped: string[]
}

/**
 * Adds a row for a browser and gives back its number, which no other row in the
 * document or from the server has or had. That is the next one, or a free one
 * below it when there are none after the highest. The first row of a group,
 * which the form shows by itself, stays. Throws a DocumentRefusal.
 */
export async function addRow(
  assessmentId: string,
  lineage: string,
  { userId, requestId, group, parent }: RowRequest & { userId: string },
  log: FastifyBaseLogger,
): Promise<WrittenDocument<AddedRow>> {
  return writeInDocument(assessmentId, lineage, log, async ({ tx, document, questions, record }) => {
    await requireEditor(tx, assessmentId, userId)
    const around = questions.groups.get(group)
    if (around === undefined || around.follows !== undefined) throw new DocumentRefusal('update-refused', 'row')
    if ((around.parent === undefined) !== (parent === undefined)) throw new DocumentRefusal('update-refused', 'parent')

    const [earlier] = await tx
      .select({ index: assessmentDocumentRows.rowIndex })
      .from(assessmentDocumentRows)
      .where(and(eq(assessmentDocumentRows.assessmentInstanceId, assessmentId), eq(assessmentDocumentRows.requestId, requestId)))
    if (earlier !== undefined) return { ...(document.rows.exists(group, earlier.index) && earlier), dropped: [] }
    if (around.parent !== undefined && !document.rows.exists(around.parent, parent!)) return { dropped: [] }

    const highest = Math.max(highestOf(document.rowNumbers), await highestIssued(tx, assessmentId))
    const rowIndex = highest + 1 < 10 ** MAX_INDEX_DIGITS
      ? highest + 1
      : lowestFree(document.rowNumbers, await issuedAmong(tx, assessmentId))
    const dropped = document.change((doc, rows) => {
      // Without its marker the row that the form shows already would go once there is another.
      const first = parent ?? 0
      if (rows.isUnusedFirst(group, first)) rows.add(group, first)
      if (around.parent !== undefined) doc.getMap('answers').set(answerAddress(around.parent, { group, index: rowIndex }), { r: parent })
      rows.add(group, rowIndex)
    })
    await tx.insert(assessmentDocumentRows).values({ assessmentInstanceId: assessmentId, requestId, rowIndex })
    await record(userId)
    return { index: rowIndex, dropped }
  })
}

export interface FillRequest {
  /** The address of an answer in the document. */
  address: string
  value: string
}

export interface FilledAnswer {
  /** Whether the answer is this value now. That is so for a repeated request too, and not when the row is gone. */
  filled: boolean
  /** The answer that had the place of the row of this one, and is no longer there. */
  dropped: string[]
}

/**
 * Answers a question that never had an answer. One that somebody emptied has
 * one, and stays empty. Throws a DocumentRefusal.
 */
export async function fillAnswer(
  assessmentId: string,
  lineage: string,
  { userId, address, value }: FillRequest & { userId: string },
  log: FastifyBaseLogger,
): Promise<WrittenDocument<FilledAnswer>> {
  return writeInDocument(assessmentId, lineage, log, async ({ tx, document, questions, record }) => {
    await requireEditor(tx, assessmentId, userId)
    const kind = parseAnswerAddress(address) === null ? undefined : questions.kindAt(address)
    if (kind === undefined) throw new DocumentRefusal('update-refused', 'question')
    document.checkValue(value)

    const held = document.answerAt(address)
    if (held !== undefined) return { filled: 'value' in held && held.value === value, dropped: [] }
    const row = rowOf(address)
    const isGone = row !== null && (!document.rows.takesAnswers(row.group, row.index) || document.rows.isLeftBehind(address))
    if (isGone) return { filled: false, dropped: [] }

    // Both bring the marker of the row along when it has none.
    const dropped = document.change((doc) => {
      if (kind === 'text') setText(doc, address, value)
      else setValue(doc, address, value)
    })
    await record(userId)
    return { filled: true, dropped }
  })
}
