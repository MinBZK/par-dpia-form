// A save without edits replaces the stored state on the promise that no answer
// changed. The route holds the comparison of edits to that promise: these tests
// make the comparison miss a change, which no state is known to do.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { diffStates } from '../../src/utils/diffStates.js'
import { serverHas } from '../helpers/questionnaires.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, type SeededUser } from '../helpers/fixtures.js'

vi.mock('../../src/utils/diffStates.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/diffStates.js')>()
  return { ...actual, diffStates: vi.fn(actual.diffStates) }
})

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'
const UNRECORDED = 'Save changes an answer without an edit to record: nothing is stored'

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

function makeState(answers: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}) {
  return {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN, ...metadata },
    answers,
  }
}

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

async function newAssessment(state: unknown) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state },
  })
  expect(res.statusCode).toBe(201)
  return { sam, assessmentId: res.json().id as string }
}

async function put(user: SeededUser, assessmentId: string, state: unknown) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state, expectedVersion: 1 },
  })
}

async function stored(assessmentId: string) {
  const [row] = await db
    .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  const versions = await db
    .select({ id: assessmentVersions.id })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  const edits = await db
    .select({ editType: assessmentEdits.editType })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  return { ...row, versions: versions.length, edits: edits.filter(edit => edit.editType !== 'initial_state').length }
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
  vi.restoreAllMocks()
  vi.mocked(diffStates).mockReset()
})

describe('a save whose change the comparison of edits does not hold', () => {
  it.each([
    ['an answer', makeState({ '0.1': answer('ander vertrouwelijk antwoord') })],
    ['an answer that goes', makeState()],
    ['an answer in a row', makeState({ '0.1': answer('vertrouwelijk antwoord'), '2.1': [{ _index: 0, '2.1.1': answer('nieuw') }] })],
    ['a completed section', makeState({ '0.1': answer('vertrouwelijk antwoord') }, { completedTasks: ['0'] })],
  ])('is refused when it changes %s, and nothing is stored', async (_, changed) => {
    const before = makeState({ '0.1': answer('vertrouwelijk antwoord') })
    const { sam, assessmentId } = await newAssessment(before)
    const asStored = await stored(assessmentId)
    const error = vi.spyOn(app.log, 'error')
    const warn = vi.spyOn(app.log, 'warn')
    vi.mocked(diffStates).mockReturnValueOnce([])

    const res = await put(sam, assessmentId, changed)

    expect(res.statusCode).toBe(500)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toEqual({
      type: 'https://httpproblems.com/http-status/500',
      title: 'Interne serverfout',
      status: 500,
      detail: 'De wijziging kon niet in de versiegeschiedenis worden vastgelegd en is daarom niet opgeslagen.',
      instance: `/api/v1/assessments/${assessmentId}`,
    })
    expect(await stored(assessmentId)).toEqual(asStored)
    expect(error.mock.calls).toEqual([[{ assessmentId }, UNRECORDED]])
    expect(warn).not.toHaveBeenCalled()
  })

  it('is saved again once the comparison holds the change', async () => {
    const { sam, assessmentId } = await newAssessment(makeState({ '0.1': answer('een') }))
    const changed = makeState({ '0.1': answer('twee') })
    vi.mocked(diffStates).mockReturnValueOnce([])
    expect((await put(sam, assessmentId, changed)).statusCode).toBe(500)

    const res = await put(sam, assessmentId, changed)

    expect(res.statusCode).toBe(200)
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 2, cachedState: changed, edits: 1 })
  })
})

describe('a save without edits that leaves every answer as it was', () => {
  it('is stored when the comparison is silent and nothing but the time of a save differs', async () => {
    const { sam, assessmentId } = await newAssessment(makeState({ '0.1': answer('een') }))
    const error = vi.spyOn(app.log, 'error')
    const later = makeState({ '0.1': answer('een') }, { createdAt: '2026-02-02T00:00:00Z' })
    vi.mocked(diffStates).mockReturnValueOnce([])

    const res = await put(sam, assessmentId, later)

    expect(res.statusCode).toBe(200)
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 1, cachedState: later, versions: 1 })
    expect(error).not.toHaveBeenCalled()
  })

  // The hash reads these pairs as the same content, so the route does too.
  it.each([
    ['the first row of a group, without answers, where the key was absent', makeState(), makeState({ '2.1': [{ _index: 0 }] })],
    ['an absent key where the first row of a group was, without answers', makeState({ '2.1': [{ _index: 0 }] }), makeState()],
    ['an empty value where no answer was', makeState(), makeState({ '0.1': answer('') })],
    ['the first URN and no answers over a stored empty object', {}, makeState()],
  ])('is stored without a new revision when it brings %s', async (_, before, after) => {
    const { sam, assessmentId } = await newAssessment(makeState())
    await db.update(assessmentInstances).set({ cachedState: before }).where(eq(assessmentInstances.id, assessmentId))
    const error = vi.spyOn(app.log, 'error')
    const warn = vi.spyOn(app.log, 'warn')
    vi.mocked(diffStates).mockReturnValueOnce([])

    const res = await put(sam, assessmentId, after)

    expect(res.statusCode).toBe(200)
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 1, cachedState: after, versions: 1, edits: 0 })
    expect(error).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('raises the revision when only the URN differs, as a save the form sends after it was renewed', async () => {
    const { sam, assessmentId } = await newAssessment(makeState({ '0.1': answer('een') }))
    const error = vi.spyOn(app.log, 'error')
    serverHas('urn:nl:dpia:3.1')
    const renewed = makeState({ '0.1': answer('een') }, { urn: 'urn:nl:dpia:3.1' })

    const res = await put(sam, assessmentId, renewed)

    expect(res.statusCode).toBe(200)
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 2, cachedState: renewed, edits: 1 })
    expect(error).not.toHaveBeenCalled()
  })
})
