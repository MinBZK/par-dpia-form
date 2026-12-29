// The version list says which version is running: the one a plain save made
// now would still go into. The save route decides that with the same rule, so
// every case here also makes that save and looks where it went.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { config } from '../../src/config.js'
import { db } from '../../src/db/connection.js'
import { assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import {
  createUser, createProject, addMember, createAssessment, rewindVersion, type SeededUser,
} from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'
const { idleMinutes, maxMinutes } = config.versionSession

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

function makeState(answers: Record<string, unknown> = {}) {
  return {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN },
    answers,
  }
}

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

// Sam owns the project. The assessment is made through the API, so it has the
// version 1 the app writes.
async function ownAssessment() {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: makeState() },
  })
  expect(res.statusCode).toBe(201)
  return { sam, project, assessmentId: res.json().id as string }
}

// An assessment with the version rows given, written by hand: what a release
// from before the closing was recorded left behind.
async function assessmentWithVersions(numbers: number[]) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })
  await db.insert(assessmentVersions).values(numbers.map(version => ({
    assessmentInstanceId: assessment.id,
    version,
    createdBy: sam.id,
  })))
  await db.update(assessmentInstances).set({ currentVersion: Math.max(...numbers) }).where(eq(assessmentInstances.id, assessment.id))
  return { sam, assessmentId: assessment.id }
}

async function save(user: SeededUser, assessmentId: string, answers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const [{ currentVersion }] = await db
    .select({ currentVersion: assessmentInstances.currentVersion })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  const res = await app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state: makeState(answers), expectedVersion: currentVersion, ...extra },
  })
  expect(res.statusCode).toBe(200)
  return res.json()
}

async function list(user: SeededUser, assessmentId: string, query = '') {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}/versions${query}`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json() as Array<Record<string, unknown> & { version: number; running: boolean }>
}

// The version numbers of the list, newest first, with whether each one runs.
async function running(user: SeededUser, assessmentId: string, query = '') {
  return (await list(user, assessmentId, query)).map(item => [item.version, item.running])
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

describe('the running version in the version list', () => {
  it('is the version a save just went into', async () => {
    const { sam, assessmentId } = await ownAssessment()
    await save(sam, assessmentId, { '0.1': answer('een') })

    expect(await running(sam, assessmentId)).toEqual([[2, true], [1, false]])

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 2 })
  })

  it.each([
    ['just within both limits', { opened: maxMinutes - 1, lastSaved: idleMinutes - 1 }, true],
    ['silent for the idle limit', { opened: idleMinutes, lastSaved: idleMinutes }, false],
    ['open for the longest a version may run, however recent its last save', { opened: maxMinutes, lastSaved: 0 }, false],
  ])('says what the next save does for a version %s', async (_, minutesAgo, runs) => {
    const { sam, assessmentId } = await ownAssessment()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, minutesAgo)

    expect(await running(sam, assessmentId)).toEqual([[2, runs], [1, false]])

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: runs ? 2 : 3 })
  })

  it('is not version 1, which no save goes into', async () => {
    const { sam, assessmentId } = await ownAssessment()

    expect(await running(sam, assessmentId)).toEqual([[1, false]])

    expect(await save(sam, assessmentId, { '0.1': answer('een') })).toMatchObject({ latestVersion: 2 })
  })

  it('is not a version 1 from before the closing was recorded', async () => {
    const { sam, assessmentId } = await assessmentWithVersions([1])

    expect(await running(sam, assessmentId)).toEqual([[1, false]])

    expect(await save(sam, assessmentId, { '0.1': answer('een') })).toMatchObject({ latestVersion: 2 })
  })

  it('is not a version whose closing is recorded', async () => {
    const { sam, assessmentId } = await ownAssessment()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const closed = await app.inject({
      method: 'POST',
      url: `/api/v1/assessments/${assessmentId}/versions/_close`,
      headers: await headersFor(sam),
    })
    expect(closed.json()).toMatchObject({ version: 2 })

    expect(await running(sam, assessmentId)).toEqual([[2, false], [1, false]])

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 3 })
  })

  // A restore writes its version with a description and records no closing
  // for it. The description is what keeps the next save out.
  it('is not a version with a description, such as a restore', async () => {
    const { sam, assessmentId } = await ownAssessment()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await save(sam, assessmentId, makeState().answers, { newVersion: true, changeDescription: 'Hersteld naar versie 1' })

    const [restore] = await list(sam, assessmentId)
    expect(restore).toMatchObject({ version: 3, changeDescription: 'Hersteld naar versie 1', closedAt: null, running: false })

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 4 })
    expect(await running(sam, assessmentId)).toEqual([[4, true], [3, false], [2, false], [1, false]])
  })

  it('is the newest version only, also where older ones were never closed', async () => {
    const { sam, assessmentId } = await assessmentWithVersions([1, 41, 42, 67])

    expect(await running(sam, assessmentId)).toEqual([[67, true], [42, false], [41, false], [1, false]])

    expect(await save(sam, assessmentId, { '0.1': answer('een') })).toMatchObject({ latestVersion: 67 })
  })

  it('is on the first page only', async () => {
    const { sam, assessmentId } = await assessmentWithVersions([1, 41, 42, 67])

    expect(await running(sam, assessmentId, '?pageSize=2')).toEqual([[67, true], [42, false]])
    expect(await running(sam, assessmentId, '?pageSize=2&page=2')).toEqual([[41, false], [1, false]])
    expect(await running(sam, assessmentId, '?pageSize=1&page=2')).toEqual([[42, false]])
  })

  it('comes with the fields the list had, and with nothing of how it was worked out', async () => {
    const { sam, assessmentId } = await ownAssessment()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const [newest] = await list(sam, assessmentId)

    expect(Object.keys(newest).sort()).toEqual([
      'authorNames', 'changeDescription', 'closedAt', 'contentHash', 'createdAt', 'createdBy',
      'createdByName', 'id', 'previousVersion', 'running', 'updatedAt', 'version',
    ])
  })
})
