import type { FastifyInstance } from 'fastify'
import { db } from '../db/connection.js'
import { assessmentInstances, assessmentVersions, assessmentEdits, users } from '../db/schema.js'
import { eq, and, desc, asc, count, sql } from 'drizzle-orm'
import { requireAuth } from '../middleware/auth.js'
import { requireAssessmentAccess } from '../middleware/assessmentAccess.js'
import type { ProjectRole } from '../middleware/projectAccess.js'
import { writeDocument } from '../documents/documentService.js'
import { diffStates } from '../utils/diffStates.js'
import { rebuildState, replaySave, ReplayTooLong } from '../utils/rebuildState.js'
import { RebuildAbandoned, RebuildQueueFull, RebuildsBusy } from '../utils/rebuildTurns.js'
import { stateUrn, versionContent, versionHash } from '../utils/versionHash.js'
import { canonicalJson } from '../utils/canonicalJson.js'
import { hasOnlyAllowedImages } from '../utils/imageValidator.js'
import { validateState } from '../utils/validateState.js'
import { stateLimitError } from '../utils/stateLimits.js'
import { stripUnknownStateKeys } from '../utils/sanitizeState.js'
import { dropRepeatedAnswers, REPEATED_PLACES_LOGGED } from '../utils/answersById.js'
import { parsePagination, pageQuerySchema, type PageQuery } from '../utils/pagination.js'
import { assessmentParams, assessmentVersionParams, dutchSchemaErrorFormatter, STATE_BODY_LIMIT, VERSION_CLOSING_DOC, VERSION_COUNTERS_DOC } from '../utils/routeSchemas.js'
import { assessmentColumns } from '../utils/assessmentColumns.js'
import { joinsRunningVersion, sessionColumns } from '../utils/versionSession.js'
import { recordClosing } from '../utils/versionClosing.js'
import { versionAuthorNames } from '../utils/versionAuthors.js'
import { latestVersionNumber } from '../utils/latestVersion.js'
import { writeEdits } from '../utils/writeEdits.js'

// Generous page-size caps: normal histories fit in one page, but the result set
// can never grow unbounded. Edits are the largest (one row per changed field).
const VERSIONS_PAGE = { defaultSize: 100, maxSize: 500 }
const EDITS_PAGE = { defaultSize: 500, maxSize: 2000 }

// What a caller is told to wait when a rebuild did not get its turn: as long
// as the rebuild itself waited.
const REBUILD_RETRY_AFTER_SECONDS = 10

// What the check of a save against its edits may cost: it replays the save and
// takes two hashes. Within these sizes that took at most about 25 ms when it
// was measured, and 4 ms for an assessment as people fill it in. A larger save
// is not checked.
const REPLAY_CHECK_MAX_STEPS = 10_000
const REPLAY_CHECK_MAX_BYTES = 4 * 1024 * 1024

// Sentinel to trigger transaction rollback when a concurrent write wins the
// optimistic-lock race (conditional UPDATE affected 0 rows).
class OptimisticLockError extends Error {
  constructor() {
    super('Optimistic lock conflict')
    this.name = 'OptimisticLockError'
  }
}

// Closing the running version is what an export needs to name its version,
// and every member who may read may export. With 'editor' here the export of a
// reader goes out without a version number.
const MAY_CLOSE_VERSION: ProjectRole = 'viewer'

export async function assessmentRoutes(app: FastifyInstance, { documentsEnabled }: { documentsEnabled: boolean }) {
  app.setSchemaErrorFormatter(dutchSchemaErrorFormatter)

  app.addHook('preHandler', requireAuth)

  // Get an assessment instance
  app.get<{
    Params: { assessmentId: string }
  }>('/:assessmentId', {
    schema: {
      tags: ['assessments'],
      description: `Eén assessment met de opgeslagen antwoorden. ${VERSION_COUNTERS_DOC}`,
      params: assessmentParams,
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'viewer', request.url, reply, { includeState: true })
    if (!result) return

    return { ...result.assessment, role: result.role, state: result.assessment.cachedState || null }
  })

  // Update assessment (save state)
  app.put<{
    Params: { assessmentId: string }
    Body: { state?: unknown; changeDescription?: string; name?: string; expectedVersion?: number; newVersion?: boolean }
  }>('/:assessmentId', {
    bodyLimit: STATE_BODY_LIMIT,
    schema: {
      tags: ['assessments'],
      description: `Slaat de antwoorden op of hernoemt het assessment. Opslaan vereist \`expectedVersion\`. Is het assessment intussen door een ander gewijzigd, dan volgt een 409 met de actuele \`currentVersion\`. ${VERSION_COUNTERS_DOC}`,
      params: assessmentParams,
      body: {
        type: 'object',
        properties: {
          state: { type: 'object' },
          changeDescription: { type: 'string', maxLength: 2000 },
          name: { type: 'string', minLength: 1, maxLength: 200 },
          expectedVersion: {
            type: 'integer',
            minimum: 1,
            description: 'De `currentVersion` (revisieteller) die de client het laatst van de server kreeg. Dit is geen versienummer.',
          },
          newVersion: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const { state, changeDescription, name, expectedVersion, newVersion: forceNewVersion } = request.body
    const userId = request.user!.id

    // newVersion mints a version row on demand, including an empty one when the
    // diff is empty. That is unbounded, so the flag is owner-gated on its own
    // and not only in combination with changeDescription (a restore).
    const minimumRole = forceNewVersion ? 'owner' as const : 'editor' as const
    const result = await requireAssessmentAccess(assessmentId, userId, minimumRole, request.url, reply, { includeState: true })
    if (!result) return
    const { assessment } = result

    // Name-only update (no version needed)
    if (name && !state) {
      const [updated] = await db
        .update(assessmentInstances)
        .set({ name, updatedAt: new Date() })
        .where(eq(assessmentInstances.id, assessmentId))
        .returning(assessmentColumns)
      return { ...updated, latestVersion: assessment.latestVersion }
    }

    if (!state) {
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: 'Gegevens of naam is verplicht',
        instance: request.url,
      })
    }

    if (!hasOnlyAllowedImages(state)) {
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: 'Ongeldig afbeeldingsformaat. Toegestaan zijn PNG, JPEG, WebP en GIF.',
        instance: request.url,
      })
    }

    // Strip before validating, never reject: a legacy row can still carry keys
    // the v2 schema dropped, and its owner must stay able to save.
    const { state: strippedState, dropped } = stripUnknownStateKeys(state)
    if (dropped.length > 0) {
      request.log.warn({ dropped }, 'Assessment state carried keys the schema does not define')
    }

    const stateValidation = validateState(strippedState)
    if (!stateValidation.valid) {
      request.log.warn({ errors: stateValidation.errors }, 'Assessment state rejected: schema validation failed')
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: 'Assessmentgegevens voldoen niet aan het verwachte formaat.',
        instance: request.url,
      })
    }

    const limitError = stateLimitError(strippedState)
    if (limitError !== undefined) {
      request.log.warn({ errors: limitError }, 'Assessment state rejected: over a limit')
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: limitError,
        instance: request.url,
      })
    }

    // The URN names the questionnaire the answers are of. A save does not
    // bring in the URN of another type of assessment. A stored state that
    // names one already keeps it until a save names its own: a restore sends
    // the stored URN back.
    const urn = stateUrn(strippedState)
    if (urn !== stateUrn(assessment.cachedState) && !urn?.startsWith(`urn:nl:${assessment.assessmentType}:`)) {
      request.log.warn({ assessmentId, urn, assessmentType: assessment.assessmentType }, 'Assessment state rejected: URN of another type of assessment')
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: 'Deze gegevens horen bij een ander soort assessment.',
        instance: request.url,
      })
    }

    const { state: cleanState, dropped: repeated } = dropRepeatedAnswers(strippedState)
    if (repeated.length > 0) {
      request.log.warn(
        { assessmentId, repeated: repeated.length, places: repeated.slice(0, REPEATED_PLACES_LOGGED) },
        'Assessment state held an answer more than once',
      )
    }

    // Optimistic locking — expectedVersion is required for state saves.
    // This check MUST run before anything else to prevent stale saves.
    if (expectedVersion === undefined) {
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: 'expectedVersion is verplicht bij het opslaan van gegevens',
        instance: request.url,
      })
    }
    // Fast-fail for obviously stale clients. The authoritative check below
    // runs under the row lock of the transaction to prevent simultaneous races
    // (two concurrent writes with the same expectedVersion).
    if (assessment.currentVersion !== expectedVersion) {
      return reply.status(409).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/409',
        title: 'Conflict',
        status: 409,
        detail: 'Assessment is gewijzigd door een andere gebruiker',
        instance: request.url,
        currentVersion: assessment.currentVersion,
      })
    }

    // Diff against cachedState (no extra query needed)
    const previousState = assessment.cachedState
    const edits = previousState
      ? diffStates(previousState, cleanState, userId)
      : []

    // Without an edit the content is the same only when the hash says so too.
    // The list of edits does not compare the URN, and the hash is what goes
    // out with the revision: content that changes has to raise it. Such a save
    // takes the path of a save with edits and leaves a line in the log.
    // A stored state that names no URN gets its first one here: that is no
    // change of content, and no version comes of it.
    const sameContent = Boolean(previousState) && edits.length === 0
      && versionHash(previousState, stateUrn(previousState) ?? stateUrn(cleanState)) === versionHash(cleanState)
    if (previousState && edits.length === 0 && !sameContent) {
      // The URN and which rows count as empty can change without an edit. An
      // answer or a completed section cannot: the edits are how a change gets
      // into the history, so one they do not hold would be stored without a
      // trace. That save is refused.
      const recorded = (state: unknown) => {
        const { answers, completedTasks, parentRows = {} } = versionContent(state)
        return canonicalJson({ answers, completedTasks, parentRows })
      }
      if (recorded(previousState) !== recorded(cleanState)) {
        request.log.error({ assessmentId }, 'Save changes an answer without an edit to record: nothing is stored')
        return reply.status(500).type('application/problem+json').send({
          type: 'https://httpproblems.com/http-status/500',
          title: 'Interne serverfout',
          status: 500,
          detail: 'De wijziging kon niet in de versiegeschiedenis worden vastgelegd en is daarom niet opgeslagen.',
          instance: request.url,
        })
      }
      request.log.warn(
        { assessmentId, urnChanged: stateUrn(previousState) !== stateUrn(cleanState) },
        'Save changes the content without an edit to record',
      )
    }

    // A version is rebuilt from its edits. A save whose edits do not lead from
    // the stored state to the new one is still saved: the line in the log is
    // what tells that this history has gone apart from the stored state. The
    // save does not depend on the check, which is left out above a size and
    // may fail on a stored state from before the format was validated.
    if (edits.length > 0) {
      // A body in chunks has no length: its size is not known here.
      const size = { edits: edits.length, bytes: Number(request.headers['content-length']) }
      try {
        const replayed = size.bytes <= REPLAY_CHECK_MAX_BYTES
          ? replaySave(previousState, edits, REPLAY_CHECK_MAX_STEPS)
          : null
        if (replayed === null) {
          request.log.info({ assessmentId, ...size }, 'Save is too large to check against its edits')
        } else if (versionHash(replayed, stateUrn(cleanState)) !== versionHash(cleanState)) {
          request.log.warn({ assessmentId }, 'Save has edits that do not rebuild its content')
        }
      } catch (error) {
        request.log.warn({ assessmentId, ...size, error: (error as Error).name }, 'Save could not be checked against its edits')
      }
    }

    try {
      // No content changes: update cachedState only (saves UI-state like
      // navigation position without creating a new version). No version bump.
      // The revision is still checked in the UPDATE: this state was compared
      // with a read from before the row lock, and a save that landed since
      // must not be replaced by it.
      // Gated on !forceNewVersion (not !changeDescription): a changeDescription
      // alone must NOT mint an empty version row. That is unbounded, so an
      // explicit empty checkpoint must go through forceNewVersion, which is
      // owner-gated above.
      if (sameContent && !forceNewVersion) {
        const replaceState = async (executor: Pick<typeof db, 'update'>) => {
          const unchanged = await executor
            .update(assessmentInstances)
            .set({ cachedState: cleanState, updatedAt: new Date() })
            .where(and(
              eq(assessmentInstances.id, assessmentId),
              eq(assessmentInstances.currentVersion, expectedVersion),
            ))
            .returning({ id: assessmentInstances.id })
          if (unchanged.length === 0) throw new OptimisticLockError()
        }
        if (documentsEnabled) {
          // The document holds more than the content of a version, such as the
          // pre-scan answers. The UPDATE takes the row lock it is written under.
          await db.transaction(async (tx) => {
            await replaceState(tx)
            await writeDocument(tx, {
              assessmentId, state: cleanState, edits, lockedRevision: expectedVersion, revision: expectedVersion, log: request.log,
            })
          })
        } else {
          await replaceState(db)
        }
        return assessment
      }

      // Single transaction that starts by taking the row lock of the assessment
      // and checking the revision under it: this both closes the simultaneous-save
      // race and prevents orphan version/edit rows.
      const updated = await db.transaction(async (tx) => {
        // Every writer of this assessment takes this lock first, so its latest
        // version, its revision and its stored state stay as they are read
        // here until this transaction ends.
        const [locked] = await tx
          .select({ currentVersion: assessmentInstances.currentVersion })
          .from(assessmentInstances)
          .where(eq(assessmentInstances.id, assessmentId))
          .for('update')

        if (locked?.currentVersion !== expectedVersion) {
          // Signal 409 to outer handler via a sentinel throw that triggers rollback.
          throw new OptimisticLockError()
        }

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
        // and before this save replaces it. The read before the transaction
        // can be older: a save without content changes replaces the state
        // without raising the revision.
        if (!joins && lastVersion && !lastVersion.closed) {
          const [{ cachedState }] = await tx
            .select({ cachedState: assessmentInstances.cachedState })
            .from(assessmentInstances)
            .where(eq(assessmentInstances.id, assessmentId))
          await recordClosing(tx, lastVersion.id, cachedState)
        }

        if (documentsEnabled) {
          await writeDocument(tx, {
            assessmentId, state: cleanState, edits, lockedRevision: expectedVersion, revision: expectedVersion + 1, log: request.log,
          })
        }

        const updateData: Record<string, unknown> = {
          currentVersion: expectedVersion + 1,
          cachedState: cleanState,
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

        if (edits.length > 0) {
          await tx.insert(assessmentEdits).values(
            edits.map(edit => ({ ...edit, assessmentVersionId: versionRow.id })),
          )
        }

        return { ...saved, latestVersion: versionRow.version }
      })

      app.live.assessmentChanged(assessmentId, updated.currentVersion)
      return updated
    } catch (err) {
      if (err instanceof OptimisticLockError) {
        // Read fresh version for the client response.
        const [fresh] = await db
          .select({ currentVersion: assessmentInstances.currentVersion })
          .from(assessmentInstances)
          .where(eq(assessmentInstances.id, assessmentId))
          .limit(1)
        return reply.status(409).type('application/problem+json').send({
          type: 'https://httpproblems.com/http-status/409',
          title: 'Conflict',
          status: 409,
          detail: 'Assessment is gewijzigd door een andere gebruiker',
          instance: request.url,
          currentVersion: fresh?.currentVersion,
        })
      }
      throw err
    }
  })

  // Delete assessment
  app.delete<{
    Params: { assessmentId: string }
  }>('/:assessmentId', { schema: { tags: ['assessments'], params: assessmentParams } }, async (request, reply) => {
    const { assessmentId } = request.params
    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'owner', request.url, reply)
    if (!result) return

    await db.delete(assessmentInstances).where(eq(assessmentInstances.id, assessmentId))
    app.live.assessmentDeleted(assessmentId)
    return reply.status(204).send()
  })

  // Get version history
  app.get<{
    Params: { assessmentId: string }
    Querystring: PageQuery
  }>('/:assessmentId/versions', {
    schema: {
      tags: ['assessments'],
      description: `Versiegeschiedenis van een assessment (gepagineerd), nieuwste eerst. Het totale aantal versies staat in de X-Total-Count response-header. Een versienummer ligt vast vanaf het aanmaken van de versie: een nieuwe versie krijgt het hoogste bestaande nummer plus één. Oudere geschiedenis kan gaten in de nummering hebben. \`previousVersion\` noemt daarom per versie het nummer van de vorige bestaande versie, of null bij de oudste. Meerdere leden kunnen in dezelfde versie schrijven: \`authorNames\` noemt iedereen die dat deed, te beginnen met wie de versie opende (\`createdByName\`). \`running\` is true bij de versie waar een gewone opslag van dit moment nog in terecht zou komen, volgens de regel die het opslaan zelf gebruikt. Dat kan alleen de nieuwste versie zijn, en alleen als ze niet is afgesloten, geen beschrijving heeft, niet versie 1 is en nog binnen de tijdsgrenzen van een werksessie valt. Bij elke andere versie is het false, ook als haar \`closedAt\` nog null is: het afsluiten wordt dan vastgelegd bij de volgende opslag of export. ${VERSION_CLOSING_DOC}`,
      params: assessmentParams,
      querystring: pageQuerySchema(VERSIONS_PAGE),
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'viewer', request.url, reply)
    if (!result) return

    const { limit, offset } = parsePagination(request.query, VERSIONS_PAGE)
    const [{ total }] = await db
      .select({ total: count() })
      .from(assessmentVersions)
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    reply.header('X-Total-Count', total)

    const versions = await db
      .select({
        id: assessmentVersions.id,
        version: assessmentVersions.version,
        // Window functions run before LIMIT/OFFSET, so the predecessor is also
        // right for the last row of a page.
        previousVersion: sql<number | null>`lag(${assessmentVersions.version}) over (order by ${assessmentVersions.version})`,
        createdBy: assessmentVersions.createdBy,
        createdByName: users.displayName,
        authorNames: versionAuthorNames,
        createdAt: assessmentVersions.createdAt,
        updatedAt: assessmentVersions.updatedAt,
        changeDescription: assessmentVersions.changeDescription,
        closedAt: assessmentVersions.closedAt,
        contentHash: assessmentVersions.contentHash,
        ...sessionColumns,
      })
      .from(assessmentVersions)
      .innerJoin(users, eq(assessmentVersions.createdBy, users.id))
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
      .orderBy(desc(assessmentVersions.version))
      .limit(limit)
      .offset(offset)

    // A save only ever goes into the newest version, which is the first row of
    // the first page.
    return versions.map(({ closed, idleSeconds, ageSeconds, ...version }, index) => ({
      ...version,
      running: offset === 0 && index === 0 && joinsRunningVersion({ ...version, closed, idleSeconds, ageSeconds }, {}),
    }))
  })

  // Get specific version
  app.get<{
    Params: { assessmentId: string; version: number }
    Querystring: { includeState?: string; checkState?: string }
  }>('/:assessmentId/versions/:version', {
    // Above what the history page asks: one read for each version whose
    // details open, and one for a restore.
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: {
      tags: ['assessments'],
      description: `Eén versie. Met \`includeState=true\` komt de inhoud van de versie mee, herbouwd uit de vastgelegde wijzigingen, en \`stateMatchesHash\`: of de hash van die herbouwde inhoud gelijk is aan \`contentHash\`. Die is null bij een versie zonder hash. Is hij false, dan wijkt de herbouwde inhoud af van wat de versie bij het afsluiten bevatte. Met \`checkState=true\` komt alleen \`stateMatchesHash\` mee, zonder de inhoud. Is de geschiedenis van de versie te groot om op te bouwen, of duurt het opbouwen te lang, dan volgt een 422. Per pod worden maar een paar versies tegelijk opgebouwd: komt deze niet binnen tien seconden aan de beurt, dan volgt een 503 met \`Retry-After\`. Per gebruiker wordt één versie tegelijk opgebouwd en wachten er hooguit vier: een verzoek daarboven krijgt meteen een 429 met \`Retry-After\`. Voor deze aanroep geldt een eigen limiet van 60 verzoeken per minuut per gebruiker. ${VERSION_CLOSING_DOC}`,
      params: assessmentVersionParams,
    },
  }, async (request, reply) => {
    // Made here, before the first wait: a client that left before the signal
    // was made is never seen to leave.
    const { signal } = request
    const { assessmentId, version: versionNum } = request.params
    const includeState = request.query.includeState === 'true'
    const checkState = request.query.checkState === 'true'

    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'viewer', request.url, reply)
    if (!result) return

    const [found] = await db
      .select({
        id: assessmentVersions.id,
        version: assessmentVersions.version,
        createdBy: assessmentVersions.createdBy,
        createdAt: assessmentVersions.createdAt,
        updatedAt: assessmentVersions.updatedAt,
        changeDescription: assessmentVersions.changeDescription,
        closedAt: assessmentVersions.closedAt,
        contentHash: assessmentVersions.contentHash,
        contentUrn: assessmentVersions.contentUrn,
      })
      .from(assessmentVersions)
      .where(
        and(
          eq(assessmentVersions.assessmentInstanceId, assessmentId),
          eq(assessmentVersions.version, versionNum),
        ),
      )
      .limit(1)

    if (!found) {
      return reply.status(404).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/404',
        title: 'Niet gevonden',
        status: 404,
        detail: 'Versie niet gevonden',
        instance: request.url,
      })
    }

    const { contentUrn, ...versionData } = found
    if (!includeState && !checkState) return versionData
    if (!includeState && !versionData.contentHash) return { ...versionData, stateMatchesHash: null }

    // Saves are consolidated into the latest version only, so a version
    // below it is frozen and its rebuild cacheable. The revision counter
    // says nothing here: it runs ahead of the version numbers.
    const { latestVersion } = result.assessment
    const immutable = latestVersion !== null && versionNum < latestVersion
    let state: unknown
    try {
      state = await rebuildState(assessmentId, versionNum, { immutable, user: request.user!.id, signal })
    } catch (error) {
      // Nobody is left to answer.
      if (error instanceof RebuildAbandoned) return reply.status(499).send()
      if (error instanceof RebuildQueueFull) {
        return reply.status(429).header('Retry-After', REBUILD_RETRY_AFTER_SECONDS).type('application/problem+json').send({
          type: 'https://httpproblems.com/http-status/429',
          title: 'Te veel verzoeken',
          status: 429,
          detail: 'Je hebt al te veel versies tegelijk opgevraagd. Wacht tot die zijn opgebouwd.',
          instance: request.url,
        })
      }
      if (error instanceof RebuildsBusy) {
        return reply.status(503).header('Retry-After', REBUILD_RETRY_AFTER_SECONDS).type('application/problem+json').send({
          type: 'https://httpproblems.com/http-status/503',
          title: 'Tijdelijk niet beschikbaar',
          status: 503,
          detail: 'Er worden op dit moment te veel versies tegelijk opgebouwd. Probeer het over tien seconden opnieuw.',
          instance: request.url,
        })
      }
      if (!(error instanceof ReplayTooLong)) throw error
      request.log.warn({ assessmentId, version: versionNum, limit: error.message }, 'Version has too long a history to rebuild')
      return reply.status(422).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/422',
        title: 'Niet verwerkbaar',
        status: 422,
        // A rebuild that ran out of time can be in time on another try.
        detail: error.message === 'time'
          ? 'Het opbouwen van deze versie duurde te lang. Probeer het later opnieuw.'
          : 'De geschiedenis van deze versie is te groot om op te bouwen.',
        instance: request.url,
      })
    }

    // Null when the version has no hash to compare with. The hash was taken
    // under the URN the stored state named then, which the edits do not carry.
    // A difference is told to the caller and logged without content. The
    // stored hash stays.
    const stateMatchesHash = versionData.contentHash
      ? versionHash(state, contentUrn) === versionData.contentHash
      : null
    if (stateMatchesHash === false) {
      request.log.info({ assessmentId, version: versionNum }, 'Rebuilt version does not match its content hash')
    }
    return includeState ? { ...versionData, state, stateMatchesHash } : { ...versionData, stateMatchesHash }
  })

  // Get edits for a specific version
  app.get<{
    Params: { assessmentId: string; version: number }
    Querystring: PageQuery
  }>('/:assessmentId/versions/:version/edits', {
    schema: {
      tags: ['assessments'],
      description: 'Veldwijzigingen van één versie (gepagineerd). Het totale aantal staat in de X-Total-Count response-header. Elke wijziging noemt wie haar deed (`editedByName`). Wat iemand achter elkaar in één veld typt, is één wijziging: `oldValue` is de waarde van ervoor, `newValue` de laatste en `editedAt` het begin. Een antwoord leegmaken is altijd een eigen wijziging, met in `oldValue` wat er stond. Zolang de versie loopt, kan `newValue` daardoor nog veranderen.',
      params: assessmentVersionParams,
      querystring: pageQuerySchema(EDITS_PAGE),
    },
  }, async (request, reply) => {
    const { assessmentId, version: versionNum } = request.params

    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'viewer', request.url, reply)
    if (!result) return

    const [versionRow] = await db
      .select({ id: assessmentVersions.id })
      .from(assessmentVersions)
      .where(
        and(
          eq(assessmentVersions.assessmentInstanceId, assessmentId),
          eq(assessmentVersions.version, versionNum),
        ),
      )
      .limit(1)

    if (!versionRow) {
      return reply.status(404).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/404',
        title: 'Niet gevonden',
        status: 404,
        detail: 'Versie niet gevonden',
        instance: request.url,
      })
    }

    const { limit, offset } = parsePagination(request.query, EDITS_PAGE)
    const [{ total }] = await db
      .select({ total: count() })
      .from(assessmentEdits)
      .where(eq(assessmentEdits.assessmentVersionId, versionRow.id))
    reply.header('X-Total-Count', total)

    const edits = await db
      .select({
        id: assessmentEdits.id,
        fieldId: assessmentEdits.fieldId,
        editType: assessmentEdits.editType,
        oldValue: assessmentEdits.oldValue,
        newValue: assessmentEdits.newValue,
        editedBy: assessmentEdits.editedBy,
        editedByName: users.displayName,
        editedAt: assessmentEdits.editedAt,
      })
      .from(assessmentEdits)
      .innerJoin(users, eq(assessmentEdits.editedBy, users.id))
      .where(eq(assessmentEdits.assessmentVersionId, versionRow.id))
      .orderBy(asc(assessmentEdits.editedAt), asc(assessmentEdits.id))
      .limit(limit)
      .offset(offset)

    return edits.map(edit => ({ ...edit, version: versionNum }))
  })

  // Close the running version
  app.post<{
    Params: { assessmentId: string }
    Body?: { state?: unknown }
  }>('/:assessmentId/versions/_close', {
    bodyLimit: STATE_BODY_LIMIT,
    // An export asks at most three times.
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    schema: {
      tags: ['assessments'],
      description: `Legt het afsluiten van de lopende versie vast en geeft het nummer en de hash van de versie die de huidige inhoud bevat, samen met de \`currentVersion\` waarbij dat geldt. Een export vraagt dit op om te kunnen zeggen uit welke versie hij komt. Herhalen geeft hetzelfde antwoord en er ontstaat nooit een nieuwe versie. \`version\`, \`contentHash\`, \`closedAt\` en \`urn\` zijn null als geen versie de huidige inhoud bevat: het assessment heeft geen versies, of de opgeslagen inhoud heeft een andere hash dan de afgesloten versie. Met \`state\` in de body, de inhoud die de aanroeper gaat exporteren, zegt \`stateMatches\` of die inhoud gelijk is aan de opgeslagen inhoud. Is ze dat niet, dan sluit de aanroep niets af en noemt hij geen versie: \`urn\` is dan de URN van de opgeslagen inhoud. Noemt de opgeslagen inhoud geen URN, dan telt de URN van de meegestuurde inhoud niet mee in die vergelijking. Van de body wordt niets opgeslagen. Voor deze aanroep geldt een eigen limiet van 20 verzoeken per minuut per gebruiker. ${VERSION_CLOSING_DOC} ${VERSION_COUNTERS_DOC}`,
      params: assessmentParams,
      // Null stands for a request without a body, which is how Fastify hands a
      // missing body to the validator. The previous frontend sends none.
      body: {
        type: ['object', 'null'],
        description: 'Mag ontbreken, ook al staat hij hier als verplicht: de generator van deze specificatie kent geen optionele body.',
        properties: {
          state: { type: 'object', description: 'De inhoud die de aanroeper gaat exporteren, in het formaat van een opslag.' },
        },
        additionalProperties: false,
      },
      response: {
        200: {
          type: 'object',
          properties: {
            version: { type: ['integer', 'null'], description: 'Nummer van de versie die de huidige inhoud bevat.' },
            contentHash: { type: ['string', 'null'], description: 'SHA-256 van de inhoud van die versie, in hex.' },
            closedAt: { type: ['string', 'null'], format: 'date-time' },
            urn: { type: ['string', 'null'], description: 'URN van de definitie waarmee die inhoud is opgeslagen. Hoort bij de inhoud waarover de hash gaat. Null als de opgeslagen inhoud er geen noemt, of er nog geen noemde toen de versie werd afgesloten.' },
            currentVersion: { type: 'integer', description: 'Revisieteller van het assessment op het moment van afsluiten.' },
            stateMatches: { type: ['boolean', 'null'], description: 'Of de meegestuurde `state` dezelfde inhoud heeft als wat er is opgeslagen. Null als er geen `state` is meegestuurd.' },
          },
          required: ['version', 'contentHash', 'closedAt', 'urn', 'currentVersion', 'stateMatches'],
        },
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const sent = request.body?.state

    const result = await requireAssessmentAccess(assessmentId, request.user!.id, MAY_CLOSE_VERSION, request.url, reply)
    if (!result) return

    // Read as a save reads a state, and hashed before the row is locked, so
    // the lock is not held for this work. It does run on the one thread of
    // this process: every request of this pod waits while it lasts.
    let sentHash: string | null = null
    let sentUrn: string | null = null
    if (sent !== undefined) {
      const { state: stripped } = stripUnknownStateKeys(sent)
      const stateValidation = validateState(stripped)
      if (!stateValidation.valid) {
        request.log.warn({ errors: stateValidation.errors }, 'Assessment state rejected: schema validation failed')
        return reply.status(400).type('application/problem+json').send({
          type: 'https://httpproblems.com/http-status/400',
          title: 'Ongeldig verzoek',
          status: 400,
          detail: 'Assessmentgegevens voldoen niet aan het verwachte formaat.',
          instance: request.url,
        })
      }
      sentHash = versionHash(stripped)
      sentUrn = stateUrn(stripped)
    }

    const stamp = await db.transaction(async (tx) => {
      // The lock every save takes first: the revision, the stored state and
      // the latest version belong together until this transaction ends.
      const [locked] = await tx
        .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
        .from(assessmentInstances)
        .where(eq(assessmentInstances.id, assessmentId))
        .for('update')
      if (!locked) return null
      const { currentVersion, cachedState } = locked

      // In a statement of its own: one that waited for the lock would not see
      // a version that was added meanwhile.
      const [latest] = await tx
        .select({
          id: assessmentVersions.id,
          version: assessmentVersions.version,
          closedAt: assessmentVersions.closedAt,
          contentHash: assessmentVersions.contentHash,
        })
        .from(assessmentVersions)
        .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
        .orderBy(desc(assessmentVersions.version))
        .limit(1)

      const urn = stateUrn(cachedState)
      const storedHash = versionHash(cachedState)
      // A stored state names no URN when the assessment was made without a
      // state, before one began with the URN of its type, and never saved in
      // since. It has the content of a state with the same answers, whatever
      // URN that one names.
      const stateMatches = sentHash === null
        ? null
        : sentHash === storedHash || (urn === null && sentHash === versionHash(cachedState, sentUrn))
      const none = { version: null, contentHash: null, closedAt: null, urn: null, currentVersion, stateMatches }

      // A version that was closed earlier holds the current content only when
      // its hash is the hash of the stored state, or was that before a save
      // brought the first URN. It is not after a save by a pod of the previous
      // release, which writes into a closed version.
      const closedOnOtherHash = Boolean(latest?.closedAt) && latest.contentHash !== storedHash
      const closedWithoutUrn = closedOnOtherHash && latest.contentHash === versionHash(cachedState, null)
      const overwritten = closedOnOtherHash && !closedWithoutUrn
      if (overwritten) {
        request.log.warn({ assessmentId, version: latest.version }, 'Stored state does not match the hash of its closed version')
      }

      // The caller holds other content than is stored: its file will not name
      // a version, so nothing is closed for it. The definition goes along, by
      // which the caller can tell a form that was renewed.
      if (stateMatches === false) return { ...none, urn }
      if (!latest || overwritten) return none

      if (!latest.closedAt) {
        const closed = await recordClosing(tx, latest.id, cachedState, storedHash)
        return { version: closed.version, contentHash: closed.contentHash, closedAt: closed.closedAt, urn, currentVersion, stateMatches }
      }

      return {
        version: latest.version,
        contentHash: latest.contentHash,
        closedAt: latest.closedAt,
        urn: closedWithoutUrn ? null : urn,
        currentVersion,
        stateMatches,
      }
    })

    // Deleted between the access check and the lock.
    if (!stamp) {
      return reply.status(404).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/404',
        title: 'Niet gevonden',
        status: 404,
        detail: 'Assessment niet gevonden',
        instance: request.url,
      })
    }

    return stamp
  })

  // Update version description
  app.patch<{
    Params: { assessmentId: string; version: number }
    Body: { changeDescription?: string | null }
  }>('/:assessmentId/versions/:version', {
    schema: {
      tags: ['assessments'],
      description: `Zet of wist de beschrijving van een versie. Een beschrijving op de nieuwste versie legt het afsluiten van die versie vast, als dat nog niet was gebeurd. De beschrijving later weghalen opent de versie niet opnieuw. ${VERSION_CLOSING_DOC}`,
      params: assessmentVersionParams,
      body: {
        type: 'object',
        properties: {
          changeDescription: { type: ['string', 'null'], maxLength: 2000 },
        },
        additionalProperties: false,
      },
    },
  }, async (request, reply) => {
    const { assessmentId, version: versionNum } = request.params
    const { changeDescription } = request.body

    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'editor', request.url, reply)
    if (!result) return

    const updated = await db.transaction(async (tx) => {
      // The lock every save takes first: the latest version and the stored
      // state cannot change while the closing is recorded.
      await tx
        .select({ id: assessmentInstances.id })
        .from(assessmentInstances)
        .where(eq(assessmentInstances.id, assessmentId))
        .for('update')

      const [described] = await tx
        .update(assessmentVersions)
        .set({ changeDescription: changeDescription || null })
        .where(
          and(
            eq(assessmentVersions.assessmentInstanceId, assessmentId),
            eq(assessmentVersions.version, versionNum),
          ),
        )
        .returning()

      if (!described?.changeDescription || described.closedAt) return described

      // A description marks the running version as a milestone, which closes
      // it for good. Only the latest version can be closed here: the stored
      // state is its content, and of an older version the content at closing
      // is not known. Read in a statement of its own: one that waited for the
      // lock would not see a version that was added meanwhile.
      const [current] = await tx
        .select({ cachedState: assessmentInstances.cachedState, latestVersion: latestVersionNumber })
        .from(assessmentInstances)
        .where(eq(assessmentInstances.id, assessmentId))
      if (versionNum !== current.latestVersion) return described

      return recordClosing(tx, described.id, current.cachedState)
    })

    if (!updated) {
      return reply.status(404).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/404',
        title: 'Niet gevonden',
        status: 404,
        detail: 'Versie niet gevonden',
        instance: request.url,
      })
    }

    return updated
  })

  // Get edit audit log
  app.get<{
    Params: { assessmentId: string }
    Querystring: PageQuery
  }>('/:assessmentId/edits', {
    schema: {
      tags: ['assessments'],
      description: 'Volledig wijzigingslogboek van een assessment (gepagineerd). Het totale aantal staat in de X-Total-Count response-header. Wat iemand achter elkaar in één veld typt, is één wijziging: `oldValue` is de waarde van ervoor, `newValue` de laatste en `editedAt` het begin. Een antwoord leegmaken is altijd een eigen wijziging, met in `oldValue` wat er stond. Zolang de versie loopt, kan `newValue` daardoor nog veranderen.',
      params: assessmentParams,
      querystring: pageQuerySchema(EDITS_PAGE),
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'viewer', request.url, reply)
    if (!result) return

    const { limit, offset } = parsePagination(request.query, EDITS_PAGE)
    const [{ total }] = await db
      .select({ total: count() })
      .from(assessmentEdits)
      .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    reply.header('X-Total-Count', total)

    const edits = await db
      .select()
      .from(assessmentEdits)
      .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
      .orderBy(desc(assessmentEdits.editedAt))
      .limit(limit)
      .offset(offset)

    return edits
  })
}
