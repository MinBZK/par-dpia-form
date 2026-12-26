import { eq, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import { LAYOUT_VERSION, type DocChanges } from '@overheid-assessment/sync'
import { assessmentDocuments, assessmentInstances } from '../db/schema.js'
import { compareContent, lockRevision, replaceState, storeContent, type ContentWrite } from '../utils/contentWrite.js'
import type { EditRecord } from '../utils/diffStates.js'
import type { Transaction } from '../utils/versionClosing.js'
import { stateUrn } from '../utils/versionHash.js'
import { emptied, leadState, syncState, type StoredDocument, type SyncOutcome } from './documentCodec.js'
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

type StoredRow = StoredDocument & { revision: number }

const STORED_COLUMNS = {
  generation: assessmentDocuments.generation,
  layout: assessmentDocuments.layout,
  revision: assessmentDocuments.revision,
  state: assessmentDocuments.state,
}

// For bytes that do not go on from the stored ones: a copy of those cannot take
// what comes after.
const NEW_LINEAGE = { lineage: sql`gen_random_uuid()` }
const NEXT_SEQ = { seq: sql`${assessmentDocuments.seq} + 1` }

/**
 * Makes the stored document of an assessment hold the state that is being
 * saved.
 *
 * The caller holds the row lock of the assessment, and has taken it in an
 * earlier statement: a statement that waited for the lock still reads other
 * tables as they were before the wait. A state the document cannot take is
 * logged and does not stop the save. The stored document is emptied then, so
 * that it does not keep what the save removed. An error of the database does
 * stop the save.
 */
export async function writeDocument(tx: Transaction, write: DocumentWrite): Promise<SyncOutcome> {
  const [stored] = await tx
    .select(STORED_COLUMNS)
    .from(assessmentDocuments)
    .where(eq(assessmentDocuments.assessmentInstanceId, write.assessmentId))
  const isBehind = stored !== undefined && stored.revision !== write.lockedRevision
  const outcome = syncState(stored, write.state)
  // Only a change of a document that held the previous state can be compared.
  const changes = 'changes' in outcome && !isBehind ? outcome.changes : undefined
  await storeDocument(tx, { stored, outcome, isBehind, changes }, write)
  return outcome
}

/**
 * Saves a state through the document of the assessment. What is stored is what
 * the document holds then, and as it is when no document can take it. Null when
 * its content is that of the stored state, and the revision stays as it is.
 */
export async function saveThroughDocument(
  tx: Transaction,
  write: ContentWrite,
  state: unknown,
  // bytes: the size of the request, NaN when it is not known.
  { bytes, log }: { bytes: number; log: FastifyBaseLogger },
) {
  const { assessmentId, userId, revision: lockedRevision, forceNewVersion } = write
  await lockRevision(tx, write)
  // Not in the statement that takes the lock, see writeDocument.
  const [{ current, document }] = await tx
    .select({ current: assessmentInstances.cachedState, document: STORED_COLUMNS })
    .from(assessmentInstances)
    .leftJoin(assessmentDocuments, eq(assessmentDocuments.assessmentInstanceId, assessmentInstances.id))
    .where(eq(assessmentInstances.id, assessmentId))
  const stored = document ?? undefined

  const { outcome, before, after, heldCurrent, wasBehind } = leadState(stored, current, state)
  const change = compareContent(before, after, { assessmentId, userId, bytes, log })
  const keepsRevision = change.sameContent && !forceNewVersion
  await storeDocument(tx, {
    stored,
    outcome,
    isBehind: wasBehind || stored?.revision !== lockedRevision,
    changes: 'changes' in outcome && heldCurrent ? outcome.changes : undefined,
  }, {
    assessmentId, state: after, edits: change.edits, lockedRevision, revision: keepsRevision ? lockedRevision : lockedRevision + 1, log,
  })

  if (!keepsRevision) return storeContent(tx, write, change)
  await replaceState(tx, write, after)
  return null
}

/** Makes the document of a new assessment, and the assessment with what that document holds. */
export async function createThroughDocument<Created extends { id: string; currentVersion: number }>(
  tx: Transaction,
  state: unknown,
  create: (state: unknown) => Promise<Created>,
  log: DocumentWrite['log'],
): Promise<Created> {
  const { outcome, after } = leadState(undefined, null, state)
  const created = await create(after)
  const { id: assessmentId, currentVersion } = created
  await storeDocument(tx, { outcome, isBehind: false }, {
    assessmentId, state: after, edits: [], lockedRevision: currentVersion, revision: currentVersion, log,
  })
  return created
}

// The only code that writes a document.
async function storeDocument(
  tx: Transaction,
  { stored, outcome, isBehind, changes }: { stored?: StoredRow; outcome: SyncOutcome; isBehind: boolean; changes?: DocChanges },
  { assessmentId, state, edits, lockedRevision, revision, log }: DocumentWrite,
): Promise<void> {
  if (stored && isBehind) {
    log.info({ assessmentId, behind: lockedRevision - stored.revision }, 'Document: was behind the stored state')
  }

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
    return
  }
  if (outcome.kind === 'rebuilt') {
    log.warn({ assessmentId, reason: outcome.reason, generation: outcome.generation }, 'Document: rebuilt')
  }
  if (changes) {
    const count = countEditsOutside(stateUrn(state)!, changes, edits)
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
}
