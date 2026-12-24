// The URN of a state names the questionnaire its answers are of. A save that
// names the questionnaire of another type of assessment is refused: its
// answers would be stored under ids of a form this assessment does not have.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { ASSESSMENT_TYPE_URNS, type AssessmentType } from '../../src/utils/normalizeCreateState.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, type SeededUser } from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'
const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })
const makeState = (urn: string, answers: Record<string, unknown> = {}) =>
  ({ $schema: OUTPUT_SCHEMA_URL, metadata: { createdAt: '2026-01-01T00:00:00Z', urn }, answers })

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

async function newAssessment(assessmentType: AssessmentType, state?: unknown) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType, ...(state ? { state } : {}) },
  })
  expect(res.statusCode).toBe(201)
  return { sam, assessmentId: res.json().id as string }
}

async function stored(assessmentId: string) {
  const [row] = await db.select().from(assessmentInstances).where(eq(assessmentInstances.id, assessmentId))
  const versions = await db.select().from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  const edits = await db.select({ editType: assessmentEdits.editType }).from(assessmentEdits)
  return {
    revision: row.currentVersion,
    urn: (row.cachedState as any)?.metadata?.urn,
    answers: (row.cachedState as any)?.answers,
    versions: versions.length,
    edits: edits.filter(edit => edit.editType !== 'initial_state').length,
  }
}

async function save(user: SeededUser, assessmentId: string, state: unknown) {
  const { revision } = await stored(assessmentId)
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state, expectedVersion: revision },
  })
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

describe('a save that names the questionnaire of another type of assessment', () => {
  it('is refused with a 400 and stores nothing, with answers or without', async () => {
    const { sam, assessmentId } = await newAssessment('dpia')
    await save(sam, assessmentId, makeState('urn:nl:dpia:3.0', { '0.1': answer('een') }))
    const before = await stored(assessmentId)

    for (const answers of [{ '0.1': answer('een') }, { '0.1': answer('twee') }, {}]) {
      const res = await save(sam, assessmentId, makeState('urn:nl:iama:2.0', answers))

      expect(res.statusCode).toBe(400)
      expect(res.headers['content-type']).toContain('application/problem+json')
      expect(res.json().detail).toBe('Deze gegevens horen bij een ander soort assessment.')
    }
    expect(await stored(assessmentId)).toEqual(before)
  })

  // An assessment that was made before the format asked for a URN and was not
  // saved in since.
  it('is refused as well when the stored state names no URN yet', async () => {
    const { sam, assessmentId } = await newAssessment('dpia')
    const withoutUrn = { metadata: { createdAt: '2025-01-01T00:00:00Z' }, answers: { '0.1': answer('oud') } }
    await db.update(assessmentInstances).set({ cachedState: withoutUrn }).where(eq(assessmentInstances.id, assessmentId))

    expect((await save(sam, assessmentId, makeState('urn:nl:iama:2.0', { '0.1': answer('oud') }))).statusCode).toBe(400)
    expect((await stored(assessmentId)).urn).toBeUndefined()

    expect((await save(sam, assessmentId, makeState('urn:nl:dpia:3.0', { '0.1': answer('oud') }))).statusCode).toBe(200)
    expect((await stored(assessmentId)).urn).toBe('urn:nl:dpia:3.0')
  })

  it.each(Object.keys(ASSESSMENT_TYPE_URNS) as AssessmentType[])('is taken for the questionnaire of its own type, in any version: %s', async (assessmentType) => {
    const { sam, assessmentId } = await newAssessment(assessmentType)

    expect(ASSESSMENT_TYPE_URNS[assessmentType].startsWith(`urn:nl:${assessmentType}:`)).toBe(true)
    expect((await save(sam, assessmentId, makeState(ASSESSMENT_TYPE_URNS[assessmentType], { '0.1': answer('een') }))).statusCode).toBe(200)
    expect((await save(sam, assessmentId, makeState(`urn:nl:${assessmentType}:9.9`, { '0.1': answer('een') }))).statusCode).toBe(200)

    for (const other of Object.keys(ASSESSMENT_TYPE_URNS).filter(type => type !== assessmentType)) {
      expect((await save(sam, assessmentId, makeState(`urn:nl:${other}:2.0`, { '0.1': answer('een') }))).statusCode).toBe(400)
    }
    // A type whose name starts with the name of this one is another type.
    expect((await save(sam, assessmentId, makeState(`urn:nl:${assessmentType}x:2.0`, { '0.1': answer('een') }))).statusCode).toBe(400)
  })
})

// A state that came in with the assessment can name the questionnaire of
// another type: a file that was imported. A restore of a version sends the
// stored URN back, so that one URN stays allowed until a save names its own.
describe('a stored state that names the questionnaire of another type', () => {
  it('can be saved over with the URN it names, and with no other URN of another type', async () => {
    const { sam, assessmentId } = await newAssessment('dpia', makeState('urn:nl:iama:2.0', { '0.1': answer('uit een bestand') }))
    expect((await stored(assessmentId)).urn).toBe('urn:nl:iama:2.0')

    expect((await save(sam, assessmentId, makeState('urn:nl:iama:2.0', { '0.1': answer('hersteld') }))).statusCode).toBe(200)
    expect((await save(sam, assessmentId, makeState('urn:nl:prescan:2.0', { '0.1': answer('hersteld') }))).statusCode).toBe(400)
    expect((await save(sam, assessmentId, makeState('urn:nl:iama:2.1', { '0.1': answer('hersteld') }))).statusCode).toBe(400)

    expect((await save(sam, assessmentId, makeState('urn:nl:dpia:3.0', { '0.1': answer('verder') }))).statusCode).toBe(200)
    expect((await save(sam, assessmentId, makeState('urn:nl:iama:2.0', { '0.1': answer('verder') }))).statusCode).toBe(400)
    expect(await stored(assessmentId)).toMatchObject({ urn: 'urn:nl:dpia:3.0', answers: { '0.1': answer('verder') } })
  })
})
