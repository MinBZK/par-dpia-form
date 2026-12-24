import { eq, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import { LAYOUT_VERSION } from '@overheid-assessment/sync'
import { assessmentDocuments } from '../db/schema.js'
import type { Transaction } from '../utils/versionClosing.js'
import { emptied, syncState, type SyncOutcome } from './documentCodec.js'

interface DocumentWrite {
  assessmentId: string
  /** The state that is being saved. */
  state: unknown
  /** The revision the assessment is on, read under the lock. */
  lockedRevision: number
  /** The revision the assessment is on after this save. */
  revision: number
  log: Pick<FastifyBaseLogger, 'info' | 'warn'>
}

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
  { assessmentId, state, lockedRevision, revision, log }: DocumentWrite,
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

  if (stored !== undefined && stored.revision !== lockedRevision) {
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
        .set({ ...empty, revision: Math.min(stored.revision, revision - 1), updatedAt: sql`now()` })
        .where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))
    }
    return outcome
  }
  if (outcome.kind === 'rebuilt') {
    log.warn({ assessmentId, reason: outcome.reason, generation: outcome.generation }, 'Document: rebuilt')
  }

  const row = { generation: outcome.generation, layout: LAYOUT_VERSION, revision, state: outcome.state }
  if (stored === undefined) {
    await tx.insert(assessmentDocuments).values({ assessmentInstanceId: assessmentId, ...row })
  } else if (outcome.kind !== 'unchanged' || stored.revision !== revision) {
    await tx
      .update(assessmentDocuments)
      .set({ ...(outcome.kind === 'unchanged' ? { revision } : row), updatedAt: sql`now()` })
      .where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))
  }
  return outcome
}
