// The history names an answer of a row by its task id and the number of the
// row. "2.1.1[01]" and "2.1.1[1]" would be two answers with one such name, so
// a state that spells an index another way than the editor does is refused.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, type SeededUser } from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })
const makeState = (answers: Record<string, unknown>) => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN },
  answers,
})

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

async function create(user: SeededUser, projectId: string, answers: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/assessments`,
    headers: await headersFor(user),
    payload: { assessmentType: 'dpia', state: makeState(answers) },
  })
}

async function save(user: SeededUser, assessmentId: string, answers: Record<string, unknown>) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state: makeState(answers), expectedVersion: 1 },
  })
}

const BEFORE = {
  '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': answer('In de rij') }],
}
// The row goes and its answer stays under a loose key with another value,
// while a second key with the same field id changes as well.
const TWO_SPELLINGS = {
  '2.1': [{ _index: 0 }],
  '2.1.1[1]': answer('Ongezien gewijzigd'),
  '2.1.1[01]': answer('Andere sleutel'),
}

beforeAll(async () => {
  app = await buildApp({ logger: false })
  await app.ready()
})

afterAll(async () => {
  await app.close()
  await jwks.close()
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
})

describe('an index spelled another way than the editor spells it', () => {
  it('is refused in a save, which stores nothing and records no edit', async () => {
    const sam = await createUser({ displayName: 'Sam van der Berg' })
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const created = await create(sam, project.id, BEFORE)
    expect(created.statusCode).toBe(201)
    const assessmentId = created.json().id as string

    const res = await save(sam, assessmentId, TWO_SPELLINGS)

    expect(res.statusCode).toBe(400)
    expect(res.headers['content-type']).toContain('application/problem+json')
    const [row] = await db.select().from(assessmentInstances).where(eq(assessmentInstances.id, assessmentId))
    expect(row.currentVersion).toBe(1)
    expect((row.cachedState as any).answers).toEqual(BEFORE)
    const edits = await db
      .select({ editType: assessmentEdits.editType })
      .from(assessmentEdits)
      .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    expect(edits).toEqual([{ editType: 'initial_state' }])
  })

  it('is refused in the state a new assessment starts with', async () => {
    const sam = await createUser({ displayName: 'Sam van der Berg' })
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')

    const res = await create(sam, project.id, TWO_SPELLINGS)

    expect(res.statusCode).toBe(400)
    expect(await db.select().from(assessmentInstances)).toEqual([])
  })
})
