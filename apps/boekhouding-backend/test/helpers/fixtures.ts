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
  assessmentEdits,
  assessmentEditAuthors,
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

// Lets seconds pass for the whole history of each of these assessments.
export async function letTimePass(passed: Array<[assessmentId: string, seconds: number]>) {
  const ages = sql`(values ${sql.join(passed.map(([id, seconds]) => sql`(${id}::uuid, make_interval(secs => ${seconds}))`), sql`, `)}) as age(assessment, passed)`
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      update ${assessmentEditAuthors} as part set joined_at = joined_at - age.passed
      from ${assessmentEdits} edit, ${assessmentVersions} version, ${ages}
      where part.assessment_edit_id = edit.id and edit.assessment_version_id = version.id and version.assessment_instance_id = age.assessment`)
    await tx.execute(sql`
      update ${assessmentEdits} as edit set edited_at = edited_at - age.passed, continued_at = continued_at - age.passed
      from ${assessmentVersions} version, ${ages}
      where edit.assessment_version_id = version.id and version.assessment_instance_id = age.assessment`)
    await tx.execute(sql`
      update ${assessmentVersions} as version set created_at = created_at - age.passed, updated_at = updated_at - age.passed
      from ${ages}
      where version.assessment_instance_id = age.assessment`)
  })
}
