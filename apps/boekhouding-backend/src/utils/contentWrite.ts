// What every write of content to an assessment does, however the new state came
// about: it is compared with the state it replaces, and what changed goes into
// the version history under the next revision.
import { and, desc, eq, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import type { db } from '../db/connection.js'
import { assessmentInstances, assessmentVersions } from '../db/schema.js'
import { assessmentColumns } from './assessmentColumns.js'
import { canonicalJson } from './canonicalJson.js'
import { diffStates, type EditRecord } from './diffStates.js'
import { replaySave } from './rebuildState.js'
import { isSameQuestionnaire } from './questionnaireVersion.js'
import { recordClosing, type Transaction } from './versionClosing.js'
import { stateUrn, versionContent, versionHash } from './versionHash.js'
import { joinsRunningVersion, sessionColumns } from './versionSession.js'
import { writeEdits } from './writeEdits.js'

// What the check of a save against its edits may cost: it replays the save and
// takes two hashes. Within these sizes that took at most about 25 ms when it
// was measured, and 4 ms for an assessment as people fill it in. A larger save
// is not checked.
const REPLAY_CHECK_MAX_STEPS = 10_000
const REPLAY_CHECK_MAX_BYTES = 4 * 1024 * 1024

/** The assessment is not on the revision the write goes on from. */
export class OptimisticLockError extends Error {
  constructor() {
    super('Optimistic lock conflict')
    this.name = 'OptimisticLockError'
  }
}

/** The write changes an answer that its edits do not name. */
export class UnrecordedChangeError extends Error {
  constructor() {
    super('Change without an edit to record')
    this.name = 'UnrecordedChangeError'
  }
}

export interface ContentWrite {
  assessmentId: string
  userId: string
  /** The revision the write goes on from. */
  revision: number
  name?: string
  changeDescription?: string
  forceNewVersion?: boolean
}

export interface ContentChange {
  state: unknown
  edits: EditRecord[]
  /** Whether the content is that of the state before it. No version and no revision come of it then. */
  sameContent: boolean
}

export const RENEWED = 'questionnaire_renewed'

// The step to another version of the questionnaire. Nobody makes it: it comes
// along with the first change after a release that has that version.
function renewalOf(previousState: unknown, state: unknown): EditRecord[] {
  const [from, to] = [stateUrn(previousState), stateUrn(state)]
  if (from === null || to === null || from === to || !isSameQuestionnaire(from, to)) return []
  return [{ fieldId: to, editType: RENEWED, editedBy: null, oldValue: from, newValue: to }]
}

/**
 * What a new state changes in the one it replaces. Throws
 * UnrecordedChangeError for a change that would be stored without a trace.
 */
export function compareContent(
  previousState: unknown,
  state: unknown,
  // bytes: the size of the request that brought the state, NaN when it is not known.
  { assessmentId, userId, bytes, log }: { assessmentId: string; userId: string; bytes: number; log: FastifyBaseLogger },
): ContentChange {
  const changes = previousState
    ? diffStates(previousState, state, userId)
    : []
  const renewal = renewalOf(previousState, state)
  const edits = [...renewal, ...changes]

  // Without an edit the content is the same only when the hash says so too.
  // The list of edits does not compare the URN, and the hash is what goes
  // out with the revision: content that changes has to raise it. Such a save
  // takes the path of a save with edits and leaves a line in the log.
  // A stored state that names no URN gets its first one here: that is no
  // change of content, and no version comes of it.
  const sameContent = Boolean(previousState) && changes.length === 0
    && versionHash(previousState, stateUrn(previousState) ?? stateUrn(state)) === versionHash(state)
  if (previousState && changes.length === 0 && !sameContent) {
    // The URN and which rows count as empty can change without an edit. An
    // answer or a completed section cannot: the edits are how a change gets
    // into the history, so one they do not hold would be stored without a
    // trace. That save is refused.
    const recorded = (of: unknown) => {
      const { answers, completedTasks, parentRows = {} } = versionContent(of)
      return canonicalJson({ answers, completedTasks, parentRows })
    }
    if (recorded(previousState) !== recorded(state)) {
      log.error({ assessmentId }, 'Save changes an answer without an edit to record: nothing is stored')
      throw new UnrecordedChangeError()
    }
    if (renewal.length === 0) {
      log.warn(
        { assessmentId, urnChanged: stateUrn(previousState) !== stateUrn(state) },
        'Save changes the content without an edit to record',
      )
    }
  }

  // A version is rebuilt from its edits. A save whose edits do not lead from
  // the stored state to the new one is still saved: the line in the log is
  // what tells that this history has gone apart from the stored state. The
  // save does not depend on the check, which is left out above a size and
  // may fail on a stored state from before the format was validated.
  if (edits.length > 0) {
    // A body in chunks has no length: its size is not known here.
    const size = { edits: edits.length, bytes }
    try {
      const replayed = bytes <= REPLAY_CHECK_MAX_BYTES
        ? replaySave(previousState, edits, REPLAY_CHECK_MAX_STEPS)
        : null
      if (replayed === null) {
        log.info({ assessmentId, ...size }, 'Save is too large to check against its edits')
      } else if (versionHash(replayed, stateUrn(state)) !== versionHash(state)) {
        log.warn({ assessmentId }, 'Save has edits that do not rebuild its content')
      }
    } catch (error) {
      log.warn({ assessmentId, ...size, error: (error as Error).name }, 'Save could not be checked against its edits')
    }
  }

  return { state, edits, sameContent }
}

/**
 * Takes the row lock of the assessment, and checks the revision under it. This
 * both closes the race of two saves at once and prevents orphan version and
 * edit rows.
 *
 * Every writer of an assessment takes this lock first, so its latest version,
 * its revision and its stored state stay as they are read after this until the
 * transaction ends.
 */
export async function lockRevision(tx: Transaction, { assessmentId, revision }: ContentWrite): Promise<void> {
  const [locked] = await tx
    .select({ currentVersion: assessmentInstances.currentVersion })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
    .for('update')
  if (locked?.currentVersion !== revision) throw new OptimisticLockError()
}

/**
 * Stores a state with the content that is stored already, which can hold other
 * times and names. No version and no revision come of it. The revision is
 * checked in the UPDATE itself, so this needs no lock.
 */
export async function replaceState(
  executor: Pick<typeof db, 'update'>,
  { assessmentId, revision }: ContentWrite,
  state: unknown,
): Promise<void> {
  const unchanged = await executor
    .update(assessmentInstances)
    .set({ cachedState: state, updatedAt: new Date() })
    .where(and(
      eq(assessmentInstances.id, assessmentId),
      eq(assessmentInstances.currentVersion, revision),
    ))
    .returning({ id: assessmentInstances.id })
  if (unchanged.length === 0) throw new OptimisticLockError()
}

/**
 * Stores a state with other content under the next revision, and its edits in
 * the running version or a new one. The caller has the lock of lockRevision.
 */
export async function storeContent(
  tx: Transaction,
  { assessmentId, userId, revision, name, changeDescription, forceNewVersion }: ContentWrite,
  { state, edits }: ContentChange,
) {
  const [lastVersion] = await tx
    .select({
      id: assessmentVersions.id,
      version: assessmentVersions.version,
      changeDescription: assessmentVersions.changeDescription,
      ...sessionColumns,
    })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(desc(assessmentVersions.version))
    .limit(1)

  const joins = joinsRunningVersion(lastVersion, { forceNewVersion, changeDescription })

  // A new version closes the one before it. The content of that version
  // is the state as it is stored now, so it is read here, under the lock
  // and before this save replaces it. A read from before the transaction
  // can be older: a save without content changes replaces the state
  // without raising the revision.
  if (!joins && lastVersion && !lastVersion.closed) {
    const [{ cachedState }] = await tx
      .select({ cachedState: assessmentInstances.cachedState })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.id, assessmentId))
    await recordClosing(tx, lastVersion.id, cachedState)
  }

  const updateData: Record<string, unknown> = {
    currentVersion: revision + 1,
    cachedState: state,
    lastModifiedBy: userId,
    updatedAt: new Date(),
  }
  if (name) updateData.name = name

  const [saved] = await tx
    .update(assessmentInstances)
    .set(updateData)
    .where(eq(assessmentInstances.id, assessmentId))
    .returning(assessmentColumns)

  if (joins) {
    // Add the edits to the running version, which keeps its number.
    await writeEdits(tx, lastVersion.id, edits)

    // Database time, like created_at: the idle limit is measured from it.
    await tx
      .update(assessmentVersions)
      .set({ updatedAt: sql`now()` })
      .where(eq(assessmentVersions.id, lastVersion.id))

    return { ...saved, latestVersion: lastVersion.version }
  }

  // Number 1 belongs to the initial version that creating the assessment
  // writes, so an assessment without version rows starts at 2 here.
  const [versionRow] = await tx.insert(assessmentVersions).values({
    assessmentInstanceId: assessmentId,
    version: (lastVersion?.version ?? 1) + 1,
    createdBy: userId,
    changeDescription,
  }).returning()

  await writeEdits(tx, versionRow.id, edits)

  return { ...saved, latestVersion: versionRow.version }
}
