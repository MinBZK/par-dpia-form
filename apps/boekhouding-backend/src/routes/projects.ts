import type { FastifyInstance } from 'fastify'
import { db } from '../db/connection.js'
import { projects, projectMembers, assessmentInstances, assessmentVersions, assessmentEdits } from '../db/schema.js'
import { eq, and, asc, desc, count, sql } from 'drizzle-orm'
import { createThroughDocument } from '../documents/documentService.js'
import { requireAuth } from '../middleware/auth.js'
import { requireProjectAccess } from '../middleware/projectAccess.js'
import { hasOnlyAllowedImages } from '../utils/imageValidator.js'
import { validateState } from '../utils/validateState.js'
import { stateLimitError } from '../utils/stateLimits.js'
import { normalizeCreateState } from '../utils/normalizeCreateState.js'
import { stripUnknownStateKeys } from '../utils/sanitizeState.js'
import { dropRepeatedAnswers, REPEATED_PLACES_LOGGED } from '../utils/answersById.js'
import { parsePagination, pageQuerySchema, type PageQuery } from '../utils/pagination.js'
import { projectParams, dutchSchemaErrorFormatter, STATE_BODY_LIMIT, VERSION_COUNTERS_DOC } from '../utils/routeSchemas.js'
import { urnToStore, withUrn } from '../utils/questionnaireVersion.js'
import { latestVersionNumber } from '../utils/latestVersion.js'
import { assessmentColumns } from '../utils/assessmentColumns.js'
import { stateUrn, versionHash } from '../utils/versionHash.js'

const LIST_PAGE = { defaultSize: 100, maxSize: 500 }

export async function projectRoutes(app: FastifyInstance, { documentLeads }: { documentLeads: boolean }) {
  app.setSchemaErrorFormatter(dutchSchemaErrorFormatter)

  // All project routes require auth
  app.addHook('preHandler', requireAuth)

  // List projects for the current user
  app.get<{
    Querystring: PageQuery
  }>('/', {
    schema: {
      tags: ['projects'],
      description: 'Projecten van de huidige gebruiker (gepagineerd). Het totale aantal staat in de X-Total-Count response-header.',
      querystring: pageQuerySchema(LIST_PAGE),
    },
  }, async (request, reply) => {
    const userId = request.user!.id

    const { limit, offset } = parsePagination(request.query, LIST_PAGE)
    const [{ total }] = await db
      .select({ total: count() })
      .from(projectMembers)
      .where(eq(projectMembers.userId, userId))
    reply.header('X-Total-Count', total)

    const result = await db
      .select({
        id: projects.id,
        name: projects.name,
        description: projects.description,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt,
        role: projectMembers.role,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projectMembers.projectId, projects.id))
      .where(eq(projectMembers.userId, userId))
      .orderBy(desc(projects.updatedAt), asc(projects.id))
      .limit(limit)
      .offset(offset)

    return result
  })

  // Create project
  app.post<{
    Body: { name: string; description?: string }
  }>('/', {
    schema: {
      tags: ['projects'],
      body: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 2000 },
        },
        additionalProperties: false,
      },
    },
  }, async (request, reply) => {
    const { name, description } = request.body
    const userId = request.user!.id

    const [project] = await db
      .insert(projects)
      .values({ name, description: description || '', createdBy: userId })
      .returning()

    // Creator becomes owner
    await db
      .insert(projectMembers)
      .values({ projectId: project.id, userId, role: 'owner', acceptedAt: new Date() })

    return reply.status(201).send(project)
  })

  // Get project by ID
  app.get<{
    Params: { projectId: string }
  }>('/:projectId', {
    schema: { tags: ['projects'], params: projectParams },
    preHandler: [requireProjectAccess('viewer')],
  }, async (request) => {
    const { projectId } = request.params

    const [project] = await db
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)

    return { ...project, role: request.projectRole }
  })

  // Update project
  app.put<{
    Params: { projectId: string }
    Body: { name?: string; description?: string }
  }>('/:projectId', {
    schema: {
      tags: ['projects'],
      params: projectParams,
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 2000 },
        },
        additionalProperties: false,
      },
    },
    preHandler: [requireProjectAccess('owner')],
  }, async (request) => {
    const { projectId } = request.params
    const { name, description } = request.body

    const [updated] = await db
      .update(projects)
      .set({
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        updatedAt: new Date(),
      })
      .where(eq(projects.id, projectId))
      .returning()

    return updated
  })

  // Delete project
  app.delete<{
    Params: { projectId: string }
  }>('/:projectId', {
    schema: { tags: ['projects'], params: projectParams },
    preHandler: [requireProjectAccess('owner')],
  }, async (request, reply) => {
    const { projectId } = request.params

    await db.delete(projects).where(eq(projects.id, projectId))
    app.live.projectDeleted(projectId)

    return reply.status(204).send()
  })

  app.get<{
    Params: { projectId: string }
    Querystring: PageQuery
  }>('/:projectId/assessments', {
    schema: {
      tags: ['assessments'],
      description: `Assessments in een project (gepagineerd). Het totale aantal staat in de X-Total-Count response-header. ${VERSION_COUNTERS_DOC}`,
      params: projectParams,
      querystring: pageQuerySchema(LIST_PAGE),
    },
    preHandler: [requireProjectAccess('viewer')],
  }, async (request, reply) => {
    const { projectId } = request.params

    // The list needs only metadata; cachedState (all answers + embedded images)
    // is excluded here. Full state comes from GET /:assessmentId?includeState.
    const { limit, offset } = parsePagination(request.query, LIST_PAGE)
    const [{ total }] = await db
      .select({ total: count() })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.projectId, projectId))
    reply.header('X-Total-Count', total)

    const assessments = await db
      .select({
        id: assessmentInstances.id,
        projectId: assessmentInstances.projectId,
        assessmentType: assessmentInstances.assessmentType,
        name: assessmentInstances.name,
        createdBy: assessmentInstances.createdBy,
        currentVersion: assessmentInstances.currentVersion,
        latestVersion: latestVersionNumber,
        createdAt: assessmentInstances.createdAt,
        updatedAt: assessmentInstances.updatedAt,
      })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.projectId, projectId))
      .orderBy(desc(assessmentInstances.updatedAt), asc(assessmentInstances.id))
      .limit(limit)
      .offset(offset)

    return assessments
  })

  app.post<{
    Params: { projectId: string }
    Body: { name?: string; assessmentType: 'prescan' | 'dpia' | 'iama'; state?: unknown }
  }>('/:projectId/assessments', {
    bodyLimit: STATE_BODY_LIMIT,
    schema: {
      tags: ['assessments'],
      params: projectParams,
      body: {
        type: 'object',
        required: ['assessmentType'],
        properties: {
          assessmentType: { type: 'string', enum: ['prescan', 'dpia', 'iama'] },
          name: { type: 'string', minLength: 1, maxLength: 200 },
          state: { type: 'object' },
        },
        additionalProperties: false,
      },
    },
    preHandler: [requireProjectAccess('editor')],
  }, async (request, reply) => {
    const { projectId } = request.params
    const { name, assessmentType, state } = request.body
    const userId = request.user!.id

    // Also applies on create, otherwise an SVG bypasses the image check via create.
    if (!hasOnlyAllowedImages(state)) {
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: 'Ongeldig afbeeldingsformaat. Toegestaan zijn PNG, JPEG, WebP en GIF.',
        instance: request.url,
      })
    }

    // Lean create payloads (pre-scan conversion, imports) omit $schema/urn; fill
    // those in, then enforce the same output schema as save. A malformed initial
    // state must not be persisted and later replayed verbatim by rebuildState.
    // An assessment made without a state begins with the same fields: the hash
    // of version 1 covers the urn, as the hash of every later version does.
    let initialState = normalizeCreateState({}, assessmentType)
    if (state !== undefined) {
      const stripped = stripUnknownStateKeys(
        normalizeCreateState(state as Record<string, unknown>, assessmentType),
      )
      if (stripped.dropped.length > 0) {
        request.log.warn({ dropped: stripped.dropped }, 'Initial assessment state carried keys the schema does not define')
      }
      initialState = stripped.state as Record<string, unknown>
      const stateValidation = validateState(initialState)
      if (!stateValidation.valid) {
        request.log.warn({ errors: stateValidation.errors }, 'Initial assessment state rejected: schema validation failed')
        return reply.status(400).type('application/problem+json').send({
          type: 'https://httpproblems.com/http-status/400',
          title: 'Ongeldig verzoek',
          status: 400,
          detail: 'Assessmentgegevens voldoen niet aan het verwachte formaat.',
          instance: request.url,
        })
      }

      const limitError = stateLimitError(initialState)
      if (limitError !== undefined) {
        request.log.warn({ errors: limitError }, 'Initial assessment state rejected: over a limit')
        return reply.status(400).type('application/problem+json').send({
          type: 'https://httpproblems.com/http-status/400',
          title: 'Ongeldig verzoek',
          status: 400,
          detail: limitError,
          instance: request.url,
        })
      }

      const single = dropRepeatedAnswers(initialState)
      if (single.dropped.length > 0) {
        request.log.warn(
          { repeated: single.dropped.length, places: single.dropped.slice(0, REPEATED_PLACES_LOGGED) },
          'Initial assessment state held an answer more than once',
        )
      }
      const urn = stateUrn(single.state)!
      initialState = withUrn(single.state as Record<string, unknown>, urnToStore(urn, null))
    }

    let finalName = name
    if (!finalName) {
      // assessmentType is enum-validated by the route schema (400 otherwise),
      // so this is an explicit per-type label, not a fallback for unknown input.
      const baseLabel = { prescan: 'Pre-scan', dpia: 'DPIA', iama: 'IAMA' }[assessmentType]
      const existing = await db
        .select()
        .from(assessmentInstances)
        .where(
          and(
            eq(assessmentInstances.projectId, projectId),
            eq(assessmentInstances.assessmentType, assessmentType),
          ),
        )
      finalName = existing.length === 0 ? baseLabel : `${baseLabel} ${existing.length + 1}`
    }

    const create = async (executor: Pick<typeof db, 'insert'>, cachedState: unknown) => {
      const [assessment] = await executor
        .insert(assessmentInstances)
        .values({ projectId, name: finalName, assessmentType, createdBy: userId, cachedState })
        .returning(assessmentColumns)

      // Create initial version checkpoint. No save ever goes into version 1, so
      // it is closed from the start, with the hash of the state it begins with.
      const [initialVersion] = await executor.insert(assessmentVersions).values({
        assessmentInstanceId: assessment.id,
        version: 1,
        createdBy: userId,
        closedAt: sql`now()`,
        contentHash: versionHash(cachedState),
        contentUrn: stateUrn(cachedState),
      }).returning()

      // Record initial_state edit so state can be rebuilt from edits alone
      await executor.insert(assessmentEdits).values({
        assessmentVersionId: initialVersion.id,
        fieldId: '__initial__',
        editType: 'initial_state',
        oldValue: null,
        newValue: cachedState,
        editedBy: userId,
      })

      return { ...assessment, latestVersion: initialVersion.version }
    }

    const created = documentLeads
      ? await db.transaction(tx => createThroughDocument(tx, initialState, state => create(tx, state), request.log))
      : await create(db, initialState)
    return reply.status(201).send(created)
  })
}
