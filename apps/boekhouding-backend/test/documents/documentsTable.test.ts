import { readdirSync, readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentInstances, projects } from '../../src/db/schema.js'
import { createAssessment, createProject, createUser } from '../helpers/fixtures.js'
import { truncateAll } from '../helpers/testDb.js'

// Every byte there is, so a driver that takes the column for text shows here.
const state = Uint8Array.from({ length: 256 }, (_, byte) => byte)

let projectId: string
let assessmentInstanceId: string

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  const user = await createUser()
  projectId = (await createProject(user.id)).id
  assessmentInstanceId = (await createAssessment(projectId, user.id)).id
})

const insert = () => db.insert(assessmentDocuments).values({ assessmentInstanceId, layout: 1, revision: 2, state })
const rows = () => db.select().from(assessmentDocuments)

describe('assessment_documents', () => {
  it('gives the bytes back as they went in, on generation 1', async () => {
    await insert()
    const [row] = await rows()
    expect(row).toMatchObject({ assessmentInstanceId, generation: 1, layout: 1, revision: 2 })
    expect(row.state).toBeInstanceOf(Uint8Array)
    expect([...row.state]).toEqual([...state])
  })

  it('holds one document for an assessment', async () => {
    await insert()
    await expect(insert()).rejects.toMatchObject({ cause: { code: '23505' } })
  })

  it.each([
    ['its assessment', () => db.delete(assessmentInstances).where(eq(assessmentInstances.id, assessmentInstanceId))],
    ['its project', () => db.delete(projects).where(eq(projects.id, projectId))],
  ])('loses the document with %s', async (_name, remove) => {
    await insert()
    await remove()
    expect(await rows()).toEqual([])
  })
})

describe('the migrations', () => {
  const folder = new URL('../../drizzle/', import.meta.url)
  const files = readdirSync(folder).filter(name => name.endsWith('.sql'))

  it('that adds the table can run again on a database that has it', async () => {
    await insert()
    const before = await rows()
    const file = files.find(name => name.startsWith('0006_'))!
    for (const statement of readFileSync(new URL(file, folder), 'utf-8').split('--> statement-breakpoint')) {
      await db.execute(sql.raw(statement))
    }
    expect(await rows()).toEqual(before)
  })

  // The tables are found through the search path, which a prefix would bypass.
  it.each(files)('%s names no schema', (file) => {
    expect(readFileSync(new URL(file, folder), 'utf-8')).not.toContain('"public"')
  })
})
