import { eq, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import { LAYOUT_VERSION } from '@overheid-assessment/sync'
import { assessmentDocuments } from '../db/schema.js'
import type { EditRecord } from '../utils/diffStates.js'
import type { Transaction } from '../utils/versionClosing.js'
import { stateUrn } from '../utils/versionHash.js'
import { emptied, syncState, type SyncOutcome } from './documentCodec.js'
import { countEditsOutside } from './touchedFields.js'

interface DocumentWrite {
  assessmentId: string
  /** The state that is being saved. */
  state: unknown
  /** The edits that go into the version history for this save. */
  edits: EditRecord[]
  /** The revision the assessment is on, read under the lock. */
  lockedRevision: number
  /** The revision the assessment is on after this save. */
  revision: number
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>
}

// For bytes that do not go on from the stored ones: a copy of those cannot take
// what comes after.
const NEW_LINEAGE = { lineage: sql`gen_random_uuid()` }
const NEXT_SEQ = { seq: sql`${assessmentDocuments.seq} + 1` }

/**
 * Makes the stored document of an assessment hold the state that is being
 * saved. The only code that writes a document.
 *
 * The caller holds the row lock of the assessment, and has taken it in an
 * earlier statement: a statement that waited for the lock still reads other
 * tables as they were before the wait. A state the document cannot take is
 * logged and does not stop the save. The stored document is emptied then, so
 * that it does not keep what the save removed. An error of the database does
 * stop the save.
 */
export async function writeDocument(
  tx: Transaction,
  { assessmentId, state, edits, lockedRevision, revision, log }: DocumentWrite,
): Promise<SyncOutcome> {
  const [stored] = await tx
    .select({
      generation: assessmentDocuments.generation,
      layout: assessmentDocuments.layout,
      revision: assessmentDocuments.revision,
      state: assessmentDocuments.state,
    })
    .from(assessmentDocuments)
    .where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))

  const isBehind = stored !== undefined && stored.revision !== lockedRevision
  if (isBehind) {
    log.info({ assessmentId, behind: lockedRevision - stored.revision }, 'Document: was behind the stored state')
  }

  const outcome = syncState(stored, state)
  if (outcome.kind === 'skipped') {
    log.warn({ assessmentId, error: outcome.error }, 'Document: not written')
    const empty = stored && emptied(stored)
    if (empty) {
      await tx
        .update(assessmentDocuments)
        // Behind, also when this save leaves the assessment on the revision it was on.
        .set({ ...empty, ...NEW_LINEAGE, ...NEXT_SEQ, revision: Math.min(stored.revision, revision - 1), updatedAt: sql`now()` })
        .where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))
    }
    return outcome
  }
  if (outcome.kind === 'rebuilt') {
    log.warn({ assessmentId, reason: outcome.reason, generation: outcome.generation }, 'Document: rebuilt')
  }
  // Only a change of a document that held the previous state can be compared.
  if ('changes' in outcome && !isBehind) {
    const count = countEditsOutside(stateUrn(state)!, outcome.changes, edits)
    if (count > 0) log.warn({ assessmentId, count }, 'Document: edits outside the reported changes')
  }

  const row = { generation: outcome.generation, layout: LAYOUT_VERSION, revision, state: outcome.state }
  if (stored === undefined) {
    await tx.insert(assessmentDocuments).values({ assessmentInstanceId: assessmentId, ...row })
  } else if (outcome.kind !== 'unchanged' || stored.revision !== revision) {
    await tx
      .update(assessmentDocuments)
      .set({
        ...(outcome.kind === 'unchanged' ? { revision } : { ...row, ...NEXT_SEQ }),
        ...(outcome.kind === 'rebuilt' && NEW_LINEAGE),
        updatedAt: sql`now()`,
      })
      .where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))
  }
  return outcome
}
