import type { FastifyReply } from 'fastify'
import { db } from '../db/connection.js'
import { assessmentInstances, projectMembers } from '../db/schema.js'
import { eq, and, inArray } from 'drizzle-orm'
import type { ProjectRole } from './projectAccess.js'
import { latestVersionNumber } from '../utils/latestVersion.js'

const roleHierarchy: Record<ProjectRole, number> = { viewer: 0, commenter: 1, editor: 2, owner: 3 }
const roleLabels: Record<ProjectRole, string> = { viewer: 'kijker', commenter: 'commentator', editor: 'bewerker', owner: 'eigenaar' }

/** The roles that may change the answers of an assessment. */
export const EDITOR_ROLES: readonly ProjectRole[] = ['editor', 'owner']

// Lean projection for auth + small metadata. Excludes cachedState (JSONB, potentially large).
// The scalar metadata (assessmentType, name, createdAt) is returned verbatim by
// GET /assessments/:id, so it must stay in this projection — without assessmentType
// the editor can't tell a pre-scan from a DPIA.
type AssessmentAuthRow = {
  id: string
  projectId: string
  assessmentType: typeof assessmentInstances.$inferSelect.assessmentType
  name: string
  currentVersion: number
  latestVersion: number | null
  createdAt: Date
  updatedAt: Date
}

type AssessmentWithState = AssessmentAuthRow & { cachedState: unknown }

/**
 * Who may see an assessment is decided here and nowhere else: the REST routes
 * and the live websocket both ask this function. Returns nothing when the
 * assessment does not exist, and a null role when it does but the user is no
 * member of its project.
 */
export async function findAssessmentAccess(
  assessmentId: string,
  userId: string,
  options?: { includeState?: boolean },
): Promise<{ assessment: AssessmentAuthRow | AssessmentWithState; role: ProjectRole | null } | undefined> {
  const baseCols = {
    id: assessmentInstances.id,
    projectId: assessmentInstances.projectId,
    assessmentType: assessmentInstances.assessmentType,
    name: assessmentInstances.name,
    currentVersion: assessmentInstances.currentVersion,
    latestVersion: latestVersionNumber,
    createdAt: assessmentInstances.createdAt,
    updatedAt: assessmentInstances.updatedAt,
    memberRole: projectMembers.role,
  }
  const selection = options?.includeState
    ? { ...baseCols, cachedState: assessmentInstances.cachedState }
    : baseCols

  // Single query: INNER JOIN assessment existence with LEFT JOIN on membership so
  // we can distinguish 404 (no assessment) from 403 (assessment exists, no access).
  const [row] = await db
    .select(selection)
    .from(assessmentInstances)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, assessmentInstances.projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .where(eq(assessmentInstances.id, assessmentId))
    .limit(1)

  if (!row) return undefined

  const { memberRole, ...assessment } = row
  return { assessment, role: memberRole }
}

/**
 * Which of these users may change the answers of the assessment now. For a
 * write that waited for the row lock of the assessment: somebody can have lost
 * the role in the meantime.
 */
export async function findEditors(
  executor: Pick<typeof db, 'select'>,
  assessmentId: string,
  userIds: string[],
): Promise<Set<string>> {
  const rows = await executor
    .select({ userId: projectMembers.userId })
    .from(assessmentInstances)
    .innerJoin(projectMembers, eq(projectMembers.projectId, assessmentInstances.projectId))
    .where(and(
      eq(assessmentInstances.id, assessmentId),
      inArray(projectMembers.userId, userIds),
      inArray(projectMembers.role, [...EDITOR_ROLES]),
    ))
  return new Set(rows.map(({ userId }) => userId))
}

/** The role of each of these users in the project of the assessment now. Without one a user is left out. */
export async function findRoles(
  executor: Pick<typeof db, 'select'>,
  assessmentId: string,
  userIds: string[],
): Promise<Map<string, ProjectRole>> {
  const rows = await executor
    .select({ userId: projectMembers.userId, role: projectMembers.role })
    .from(assessmentInstances)
    .innerJoin(projectMembers, eq(projectMembers.projectId, assessmentInstances.projectId))
    .where(and(eq(assessmentInstances.id, assessmentId), inArray(projectMembers.userId, userIds)))
  return new Map(rows.map(({ userId, role }) => [userId, role]))
}

export async function requireAssessmentAccess(
  assessmentId: string,
  userId: string,
  minimumRole: ProjectRole,
  requestUrl: string,
  reply: FastifyReply,
): Promise<{ assessment: AssessmentAuthRow; role: ProjectRole } | null>
export async function requireAssessmentAccess(
  assessmentId: string,
  userId: string,
  minimumRole: ProjectRole,
  requestUrl: string,
  reply: FastifyReply,
  options: { includeState: true },
): Promise<{ assessment: AssessmentWithState; role: ProjectRole } | null>
export async function requireAssessmentAccess(
  assessmentId: string,
  userId: string,
  minimumRole: ProjectRole,
  requestUrl: string,
  reply: FastifyReply,
  options?: { includeState?: boolean },
): Promise<{ assessment: AssessmentAuthRow | AssessmentWithState; role: ProjectRole } | null> {
  const access = await findAssessmentAccess(assessmentId, userId, options)

  if (!access) {
    reply.status(404).type('application/problem+json').send({
      type: 'https://httpproblems.com/http-status/404',
      title: 'Niet gevonden',
      status: 404,
      detail: 'Assessment niet gevonden',
      instance: requestUrl,
    })
    return null
  }

  if (!access.role || roleHierarchy[access.role] < roleHierarchy[minimumRole]) {
    reply.status(403).type('application/problem+json').send({
      type: 'https://httpproblems.com/http-status/403',
      title: 'Geen toegang',
      status: 403,
      detail: !access.role ? 'Geen lid van dit project' : `De rol ${roleLabels[minimumRole]} is vereist`,
      instance: requestUrl,
    })
    return null
  }

  return { assessment: access.assessment, role: access.role }
}
