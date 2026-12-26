// A key of more than 128 characters and a row number above 999999 pass the
// output schema, but a shared document cannot hold them among its answers.
// Both routes that take a state refuse them anywhere in the state.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentInstances } from '../../src/db/schema.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, createAssessment } from '../helpers/fixtures.js'
import { storedForm } from '../helpers/storedForm.js'

const SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'
const EDITED_AT = '2026-01-01T00:00:00.000Z'
const KEY_DETAIL = 'Assessmentgegevens bevatten een sleutel van meer dan 128 tekens.'
const INDEX_DETAIL = 'Assessmentgegevens bevatten een rijnummer hoger dan 999999.'

const answer = { value: 'x', lastEditedAt: EDITED_AT }
const keyOf = (length: number) => `1.${'k'.repeat(length - 2)}`

interface StateParts {
  answers?: Record<string, unknown>
  completedTasks?: string[]
  _prescanAnswers?: Record<string, unknown>
}

function stateWith({ answers = {}, completedTasks = [], _prescanAnswers = {} }: StateParts) {
  return {
    $schema: SCHEMA_URL,
    metadata: { urn: 'urn:nl:dpia:3.0', createdAt: EDITED_AT, completedTasks },
    answers,
    _prescanAnswers,
  }
}

const keyPlaces: [string, (key: string) => StateParts][] = [
  ['an answer', key => ({ answers: { [key]: answer } })],
  ['a group', key => ({ answers: { [key]: [{ _index: 0 }] } })],
  ['an answer in a row', key => ({ answers: { '2.1': [{ _index: 0, [key]: answer }] } })],
  ['a completed task', key => ({ completedTasks: [key] })],
  ['a pre-scan answer', key => ({ _prescanAnswers: { [key]: answer } })],
]

const indexPlaces: [string, (index: number) => StateParts][] = [
  ['a row', index => ({ answers: { '2.1': [{ _index: 0 }, { _index: index, '2.1.1': answer }] } })],
  ['a pre-scan row', index => ({ _prescanAnswers: { '2.1': [{ _index: index }] } })],
]

let app: FastifyInstance
let headers: { authorization: string }
let projectId: string
let assessmentId: string
const jwks = getJwks()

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
  const owner = await createUser()
  headers = { authorization: `Bearer ${await jwks.signToken({ sub: owner.oidcSub, email: owner.email })}` }
  projectId = (await createProject(owner.id)).id
  await addMember(projectId, owner.id, 'owner')
  assessmentId = (await createAssessment(projectId, owner.id)).id
})

const routes = [
  {
    route: 'PUT /assessments/:assessmentId',
    accepted: 200,
    send: (state: object) => app.inject({
      method: 'PUT',
      url: `/api/v1/assessments/${assessmentId}`,
      headers,
      payload: { state, expectedVersion: 1 },
    }),
  },
  {
    route: 'POST /projects/:projectId/assessments',
    accepted: 201,
    send: (state: object) => app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/assessments`,
      headers,
      payload: { assessmentType: 'dpia', state },
    }),
  },
]

async function storedStates() {
  const rows = await db.select().from(assessmentInstances).where(eq(assessmentInstances.projectId, projectId))
  return rows.map(row => row.cachedState)
}

describe.each(routes)('$route', ({ send, accepted }) => {
  function expectRefusal(res: Awaited<ReturnType<typeof send>>, detail: string) {
    expect(res.statusCode).toBe(400)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toEqual({
      type: 'https://httpproblems.com/http-status/400',
      title: 'Ongeldig verzoek',
      status: 400,
      detail,
      instance: expect.stringMatching(/^\/api\/v1\//),
    })
  }

  it.each(keyPlaces)('takes a key of 128 characters for %s and refuses 129', async (_place, parts) => {
    const refused = await send(stateWith(parts(keyOf(129))))
    expectRefusal(refused, KEY_DETAIL)
    expect(refused.body).not.toContain('kkk')
    expect(await storedStates()).toEqual([{}])

    const fits = stateWith(parts(keyOf(128)))
    expect((await send(fits)).statusCode).toBe(accepted)
    expect(await storedStates()).toContainEqual(storedForm(fits))
  })

  it.each(indexPlaces)('takes number 999999 for %s and refuses 1000000', async (_place, parts) => {
    const refused = await send(stateWith(parts(1_000_000)))
    expectRefusal(refused, INDEX_DETAIL)
    expect(refused.body).not.toContain('1000000')
    expect(await storedStates()).toEqual([{}])

    const fits = stateWith(parts(999_999))
    expect((await send(fits)).statusCode).toBe(accepted)
    expect(await storedStates()).toContainEqual(storedForm(fits))
  })

  it('takes a state without completed tasks and without pre-scan answers', async () => {
    const { $schema, metadata: { urn, createdAt }, answers } = stateWith({ answers: { '0.1': answer } })
    expect((await send({ $schema, metadata: { urn, createdAt }, answers })).statusCode).toBe(accepted)
  })
})
