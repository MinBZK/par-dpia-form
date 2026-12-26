import { readdirSync, readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { assessmentEditAuthors, assessmentEdits, assessmentVersions, projects } from '../src/db/schema.js'
import { createAssessment, createProject, createUser } from './helpers/fixtures.js'
import { truncateAll } from './helpers/testDb.js'

let projectId: string
let version: typeof assessmentVersions.$inferSelect
let edit: typeof assessmentEdits.$inferSelect
let colleague: string

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  const sam = await createUser()
  colleague = (await createUser()).id
  projectId = (await createProject(sam.id)).id
  const { id: assessmentInstanceId } = await createAssessment(projectId, sam.id);
  [version] = await db.insert(assessmentVersions).values({ assessmentInstanceId, version: 2, createdBy: sam.id }).returning();
  [edit] = await db.insert(assessmentEdits).values({ assessmentVersionId: version.id, fieldId: 'dpia.1.1', editedBy: sam.id }).returning()
})

const join = () => db.insert(assessmentEditAuthors).values({ assessmentEditId: edit.id, userId: colleague, joinedAt: sql`now()` })
const rows = () => db.select().from(assessmentEditAuthors)

describe('assessment_edit_authors', () => {
  it('names a colleague once for an edit', async () => {
    await join()
    expect(await rows()).toEqual([{ assessmentEditId: edit.id, userId: colleague, joinedAt: expect.any(Date) }])
    await expect(join()).rejects.toMatchObject({ cause: { code: '23505' } })
  })

  it.each([
    ['its edit', () => db.delete(assessmentEdits).where(eq(assessmentEdits.id, edit.id))],
    ['its version', () => db.delete(assessmentVersions).where(eq(assessmentVersions.id, version.id))],
    ['its project', () => db.delete(projects).where(eq(projects.id, projectId))],
  ])('goes with %s', async (_name, remove) => {
    await join()
    await remove()
    expect(await rows()).toEqual([])
  })

  it('comes from a migration that can run again on a database that has it', async () => {
    await join()
    const before = [await rows(), await db.select().from(assessmentEdits)]
    const folder = new URL('../drizzle/', import.meta.url)
    const migrations = readdirSync(folder)
      .filter(name => name.endsWith('.sql'))
      .map(name => readFileSync(new URL(name, folder), 'utf-8'))
      .filter(content => content.includes('"assessment_edit_authors"'))
    expect(migrations).toHaveLength(1)
    for (const statement of migrations[0].split('--> statement-breakpoint')) await db.execute(sql.raw(statement))
    expect([await rows(), await db.select().from(assessmentEdits)]).toEqual(before)
  })
})
