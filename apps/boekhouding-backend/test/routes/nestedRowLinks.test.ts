// A nested row names its parent row. That link must survive a save from a tab that
// does not know it, which sends it as a loose answer, and a restored version.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances } from '../../src/db/schema.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, createAssessment } from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const makeState = (answers: Record<string, unknown>) => ({
  $schema: 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json',
  metadata: { createdAt: '2026-01-01T00:00:00Z', urn: 'urn:nl:dpia:3.0' },
  answers,
})
const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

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

describe('PUT /assessments/:id from a tab without row links', () => {
  it('saves the answer and keeps the link, without a trace of it in the history', async () => {
    const user = await createUser()
    const project = await createProject(user.id)
    await addMember(project.id, user.id, 'owner')
    const party = { _index: 2, '6.1.1.1': answer('Partij twee') }
    const { id } = await createAssessment(project.id, user.id, {
      cachedState: makeState({ '6.1.1': [{ _index: 0 }, { ...party, '6.1': 0 }] }),
    })

    const response = await app.inject({
      method: 'PUT',
      url: `/api/v1/assessments/${id}`,
      headers: { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email })}` },
      payload: {
        state: makeState({ '1.1': answer('Nieuw'), '6.1.1': [{ _index: 0 }, party], '6.1[2]': 0 }),
        expectedVersion: 1,
      },
    })
    expect(response.statusCode).toBe(200)

    const [stored] = await db.select().from(assessmentInstances).where(eq(assessmentInstances.id, id))
    expect((stored.cachedState as { answers: unknown }).answers).toEqual({
      '1.1': answer('Nieuw'),
      '6.1.1': [{ _index: 0 }, { ...party, '6.1': 0 }],
    })
    const edits = await db.select().from(assessmentEdits)
    expect(edits.map(edit => edit.fieldId).filter(fieldId => fieldId.includes('6.1'))).toEqual([])
  })
})

describe('restoring a version with a nested row under another parent row', () => {
  it('brings the row back under its own parent row', async () => {
    const user = await createUser()
    const project = await createProject(user.id)
    await addMember(project.id, user.id, 'owner')
    const headers = { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email })}` }
    const first = makeState({ '6.1.1': [{ _index: 0, '6.1.1.1': answer('Partij een') }] })
    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/assessments`,
      headers,
      payload: { name: 'DPIA', assessmentType: 'dpia', state: first },
    })
    const { id } = created.json()
    const save = async (state: unknown, expectedVersion: number) => {
      const response = await app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${id}`,
        headers,
        payload: { state, expectedVersion, newVersion: true },
      })
      expect(response.statusCode, response.body).toBe(200)
    }

    const second = makeState({
      '6.1.1': [
        { _index: 0, '6.1.1.1': answer('Partij een') },
        { _index: 1, '6.1': 0, '6.1.1.1': answer('Partij twee') },
        { _index: 2, '6.1': 1 },
      ],
    })
    await save(second, 1)
    await save(first, 2)
    const version = await app.inject({ method: 'GET', url: `/api/v1/assessments/${id}/versions/2?includeState=true`, headers })
    await save(version.json().state, 3)

    const [stored] = await db.select().from(assessmentInstances).where(eq(assessmentInstances.id, id))
    expect((stored.cachedState as { answers: Record<string, unknown> }).answers['6.1.1']).toEqual(second.answers['6.1.1'])
  })
})
