// A tab holds the fields of a value in the order they were filled in, and the
// database gives them back in an order of its own. A save that sends the same
// value again changes nothing: it records no edit and leaves the revision.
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
const AT = '2026-01-01T00:00:00Z'

// The order of a tab: the picture first, then the fields below it.
const picture = { data: `data:image/png;base64,${'A'.repeat(2000)}`, title: 'Schema', description: 'Uitleg', source: 'Eigen werk' }

function makeState(answers: Record<string, unknown>) {
  return { $schema: OUTPUT_SCHEMA_URL, metadata: { createdAt: AT, urn: URN }, answers }
}

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

async function newAssessment() {
  const sam = await createUser()
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: makeState({}) },
  })
  expect(res.statusCode).toBe(201)
  return { sam, assessmentId: res.json().id as string }
}

async function editsOf(assessmentId: string, taskId: string) {
  const rows = await db
    .select({ fieldId: assessmentEdits.fieldId })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  return rows.filter(row => row.fieldId.includes(`task_id=${taskId}`)).length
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

describe('a tab that sends a picture again with every save', () => {
  it.each([
    ['in the first row of a group', (text: string) => ({ '0.1': { value: text, lastEditedAt: AT }, '1.2': [{ _index: 0, '1.2.1': { value: picture, lastEditedAt: AT } }] }), '1.2.1'],
    ['under a plain key', (text: string) => ({ '0.1': { value: text, lastEditedAt: AT }, '1.3': { value: picture, lastEditedAt: AT } }), '1.3'],
  ])('records the picture once %s, and leaves the revision when nothing changed', async (_where, tab, taskId) => {
    const { sam, assessmentId } = await newAssessment()
    const headers = await headersFor(sam)
    let revision = 1
    const pictureEdits: number[] = []
    const revisions: number[] = []

    // Six saves that each change the text beside the picture, then six that change nothing.
    for (let save = 0; save < 12; save++) {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers,
        payload: { state: makeState(tab(`tekst ${Math.min(save, 5)}`)), expectedVersion: revision },
      })
      expect(res.statusCode).toBe(200)
      revision = res.json().currentVersion
      revisions.push(revision)
      pictureEdits.push(await editsOf(assessmentId, taskId))
    }

    expect(pictureEdits).toEqual(Array(12).fill(1))
    expect(revisions).toEqual([2, 3, 4, 5, 6, 7, 7, 7, 7, 7, 7, 7])

    // The database holds the fields in its own order, which is what this is about.
    const [{ cachedState }] = await db
      .select({ cachedState: assessmentInstances.cachedState })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.id, assessmentId))
    expect(JSON.stringify(cachedState)).toContain('"source":"Eigen werk","description":"Uitleg"')
  })
})
