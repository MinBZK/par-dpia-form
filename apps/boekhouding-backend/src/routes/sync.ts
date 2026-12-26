import type { FastifyInstance } from 'fastify'
import { db } from '../db/connection.js'
import { assessmentInstances, assessmentVersions, comments, projectMembers } from '../db/schema.js'
import { eq, and, count, desc, sql } from 'drizzle-orm'
import { requireAuth } from '../middleware/auth.js'
import { assessmentParams, dutchSchemaErrorFormatter } from '../utils/routeSchemas.js'
import { latestVersionNumber } from '../utils/latestVersion.js'

/**
 * Sync endpoint — exposes collaboration signals for polling clients. Separate from /comments to keep concerns isolated.
 *
 * Returns only the minimum data needed for clients to decide whether to refresh: the revision counter, the latest
 * version number, the last update timestamp, and whether the last content change was made by the requesting user.
 *
 * Does NOT expose user UUIDs (AVG dataminimalisatie).
 *
 * Performance: one join query combines the auth check (project_members) with the sync data (assessment_instances +
 * assessment_versions), and runs in parallel with the comment count. One round-trip per poll instead of three.
 */
export async function syncRoutes(app: FastifyInstance) {
  app.setSchemaErrorFormatter(dutchSchemaErrorFormatter)

  app.addHook('preHandler', requireAuth)

  // GET /assessments/:assessmentId/sync — lightweight sync signal for polling
  app.get<{
    Params: { assessmentId: string }
  }>('/:assessmentId/sync', {
    schema: {
      tags: ['sync'],
      params: assessmentParams,
      // Nothing reads `live`. The request log carries the URL of every poll,
      // and that is where the polls of tabs without a live connection are
      // counted. It has no type, so that no value of it can refuse a poll.
      querystring: {
        type: 'object',
        properties: {
          live: {
            description: 'Set by the frontend while live collaboration is switched on: `connected` by a tab that has its live connection, `wanted` by a tab that polls without one. The answer is the same with or without it.',
          },
        },
      },
      description: 'Lightweight collaboration sync signal. Returns the revision counter of the assessment, the number of its latest version, the last update timestamp, and whether the last content change was made by the requesting user. Used by clients to decide whether to fetch updated state.',
      response: {
        200: {
          type: 'object',
          properties: {
            version: {
              type: 'integer',
              description: 'Revision counter for optimistic locking, the `currentVersion` of the assessment. It goes up with every save that changes content or forces a new version, so it is not a version number.',
            },
            latestVersion: {
              type: ['integer', 'null'],
              description: 'Number of the latest version in the version history, or null while the assessment has no version.',
            },
            updatedAt: { type: 'string', format: 'date-time' },
            lastModifiedBySelf: {
              type: 'boolean',
              description: 'Whether the requesting user made the last save that changed content. Several members can write into one version, so this is not who opened the latest version.',
            },
            commentCount: { type: 'integer' },
          },
          required: ['version', 'latestVersion', 'updatedAt', 'lastModifiedBySelf', 'commentCount'],
        },
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const userId = request.user!.id

    // Two independent queries, run in parallel so a poll costs one round-trip.
    // - row: assessment lookup + project membership + last modifier.
    //   LEFT JOIN project_members yields a null role when the user has no access
    //   → the 403/404 decision below.
    // - count: see commentCount below.
    // The count therefore runs before access is decided. It returns nothing to a
    // non-member (both guards below still gate the response) and only ever costs
    // one indexed COUNT, bounded by the global rate limit.
    const [rows, counts] = await Promise.all([
      db
        .select({
          currentVersion: assessmentInstances.currentVersion,
          updatedAt: assessmentInstances.updatedAt,
          projectId: assessmentInstances.projectId,
          memberRole: projectMembers.role,
          latestVersion: latestVersionNumber,
          // last_modified_by is null until the first save since the column
          // exists. Whoever opened the newest version stands in until then.
          // COALESCE only runs that lookup when it is needed.
          lastModifiedBy: sql<string | null>`coalesce(${assessmentInstances.lastModifiedBy}, ${db
            .select({ createdBy: assessmentVersions.createdBy })
            .from(assessmentVersions)
            .where(eq(assessmentVersions.assessmentInstanceId, assessmentInstances.id))
            .orderBy(desc(assessmentVersions.version))
            .limit(1)})`,
        })
        .from(assessmentInstances)
        .leftJoin(
          projectMembers,
          and(
            eq(projectMembers.projectId, assessmentInstances.projectId),
            eq(projectMembers.userId, userId),
          ),
        )
        .where(eq(assessmentInstances.id, assessmentId))
        .limit(1),
      // Comment count lets clients detect deletions — when a comment is removed, the
      // /comments?since=... poll returns nothing about it (there's no row left to match).
      // A mismatch between server count and local thread+reply count triggers a full refresh.
      db
        .select({ total: count() })
        .from(comments)
        .where(eq(comments.assessmentInstanceId, assessmentId)),
    ])

    const [row] = rows

    if (!row) {
      return reply.status(404).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/404',
        title: 'Niet gevonden',
        status: 404,
        detail: 'Assessment niet gevonden',
        instance: request.url,
      })
    }

    if (!row.memberRole) {
      return reply.status(403).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/403',
        title: 'Geen toegang',
        status: 403,
        detail: 'Je hebt geen toegang tot deze assessment',
        instance: request.url,
      })
    }

    const [{ total }] = counts

    return {
      version: row.currentVersion,
      latestVersion: row.latestVersion,
      updatedAt: row.updatedAt.toISOString(),
      lastModifiedBySelf: row.lastModifiedBy === userId,
      commentCount: total,
    }
  })
}
