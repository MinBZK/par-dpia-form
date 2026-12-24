// Small helpers for seeding users, projects, memberships and assessments.
// Uses the same db connection as the app, so tests operate on the same DB
// connection pool the routes use.
import { and, eq, sql } from 'drizzle-orm'
import { db } from '../../src/db/connection.js'
import {
  users,
  projects,
  projectMembers,
  assessmentInstances,
  assessmentVersions,
} from '../../src/db/schema.js'
import type { ProjectRole } from '../../src/middleware/projectAccess.js'
import { randomUUID } from 'node:crypto'

export interface SeededUser {
  id: string
  email: string
  displayName: string
  oidcSub: string
}

export async function createUser(overrides: Partial<SeededUser> = {}): Promise<SeededUser> {
  const token = randomUUID().slice(0, 8)
  const values = {
    email: overrides.email ?? `test-${token}@example.com`,
    displayName: overrides.displayName ?? `Test User ${token}`,
    oidcSub: overrides.oidcSub ?? `test-sub-${token}`,
  }
  const [row] = await db.insert(users).values(values).returning()
  return { id: row.id, email: row.email, displayName: row.displayName, oidcSub: row.oidcSub! }
}

export async function createProject(createdBy: string, name = 'Test project') {
  const [row] = await db.insert(projects).values({ name, createdBy }).returning()
  return row
}

export async function addMember(projectId: string, userId: string, role: ProjectRole) {
  await db.insert(projectMembers).values({ projectId, userId, role, acceptedAt: new Date() })
}

export async function createAssessment(
  projectId: string,
  createdBy: string,
  overrides: { name?: string; assessmentType?: 'dpia' | 'prescan'; cachedState?: unknown } = {},
) {
  const [row] = await db.insert(assessmentInstances).values({
    projectId,
    createdBy,
    name: overrides.name ?? 'Test assessment',
    assessmentType: overrides.assessmentType ?? 'dpia',
    cachedState: overrides.cachedState ?? {},
  }).returning()
  return row
}

// Lets time pass for one version without waiting: moves its stored timestamps
// back, measured on the database clock like the rule that reads them.
export async function rewindVersion(
  assessmentId: string,
  version: number,
  minutesAgo: { opened: number; lastSaved: number },
) {
  await db
    .update(assessmentVersions)
    .set({
      createdAt: sql`now() - make_interval(secs => ${minutesAgo.opened * 60})`,
      updatedAt: sql`now() - make_interval(secs => ${minutesAgo.lastSaved * 60})`,
    })
    .where(and(
      eq(assessmentVersions.assessmentInstanceId, assessmentId),
      eq(assessmentVersions.version, version),
    ))
}
