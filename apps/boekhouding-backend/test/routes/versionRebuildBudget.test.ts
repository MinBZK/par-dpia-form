// A version is rebuilt by replaying its edits. A history that takes more than
// a rebuild may take is refused as a whole.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { rebuildLimits } from '../../src/utils/rebuildState.js'
import { clearRebuildCache } from '../../src/utils/rebuildStateCache.js'
import { giveRebuildTurn, rebuildTurns, takeRebuildTurn } from '../../src/utils/rebuildTurns.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, type SeededUser } from '../helpers/fixtures.js'

// The turns are the real ones. The tests count who asked for one.
vi.mock('../../src/utils/rebuildTurns.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/rebuildTurns.js')>()
  return { ...real, takeRebuildTurn: vi.fn(real.takeRebuildTurn) }
})

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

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

async function ownedProject() {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  return { sam, project }
}

async function create(user: SeededUser, projectId: string, state: unknown) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/assessments`,
    headers: await headersFor(user),
    payload: { assessmentType: 'dpia', state },
  })
}

async function newAssessment(answers: Record<string, unknown>) {
  const { sam, project } = await ownedProject()
  const res = await create(sam, project.id, makeState(answers))
  expect(res.statusCode).toBe(201)
  return { sam, assessmentId: res.json().id as string }
}

async function put(user: SeededUser, assessmentId: string, state: unknown, expectedVersion: number) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state, expectedVersion },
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
  clearRebuildCache()
  vi.restoreAllMocks()
  vi.mocked(takeRebuildTurn).mockClear()
})

// Resolves when this many reads of a version have asked for their turn. A
// read passes the signal of its request along, a test that takes a turn none.
async function atTheirRebuild(reads: number) {
  await vi.waitFor(() => {
    expect(vi.mocked(takeRebuildTurn).mock.calls.filter(([, signal]) => signal)).toHaveLength(reads)
  }, { timeout: 10_000 })
}

describe('a version whose history is too long to replay', () => {
  async function longHistory() {
    const completed = Array.from({ length: 500 }, (_, index) => `${index}`)
    const { sam, project } = await ownedProject()
    const made = await create(sam, project.id, makeState({ '0.1': answer('vertrouwelijk antwoord') }, { completedTasks: completed }))
    expect(made.statusCode).toBe(201)
    const assessmentId = made.json().id as string
    expect((await put(sam, assessmentId, makeState({ '0.1': answer('twee') }, { completedTasks: completed }), 1)).statusCode).toBe(200)
    // Closed, so that it has a hash and a check of its state rebuilds it too.
    const closed = await app.inject({ method: 'POST', url: `/api/v1/assessments/${assessmentId}/versions/_close`, headers: await headersFor(sam) })
    expect(closed.json().version).toBe(2)
    const [version] = await db
      .select({ id: assessmentVersions.id })
      .from(assessmentVersions)
      .where(and(eq(assessmentVersions.assessmentInstanceId, assessmentId), eq(assessmentVersions.version, 2)))
    // Every one of these scans the 500 completed sections: more steps together
    // than this test gives a rebuild.
    vi.spyOn(rebuildLimits, 'steps', 'get').mockReturnValue(20_000)
    await db.insert(assessmentEdits).values(Array.from({ length: 40 }, (_, index) => ({
      assessmentVersionId: version.id,
      fieldId: `${URN}?=task_id=completed.900`,
      editType: 'section_complete',
      newValue: (index % 2 === 0) as never,
      editedBy: sam.id,
    })))
    return { sam, assessmentId }
  }

  it.each(['includeState', 'checkState'])('is refused with %s=true, in the format of a problem and without content', async (query) => {
    const { sam, assessmentId } = await longHistory()
    const warn = vi.spyOn(app.log, 'warn')

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/assessments/${assessmentId}/versions/2?${query}=true`,
      headers: await headersFor(sam),
    })

    expect(res.statusCode).toBe(422)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toEqual({
      type: 'https://httpproblems.com/http-status/422',
      title: 'Niet verwerkbaar',
      status: 422,
      detail: 'De geschiedenis van deze versie is te groot om op te bouwen.',
      instance: `/api/v1/assessments/${assessmentId}/versions/2?${query}=true`,
    })
    expect(warn).toHaveBeenCalledWith({ assessmentId, version: 2, limit: 'steps' }, 'Version has too long a history to rebuild')
  })

  it('still gives the version before it, and the version itself without its state', async () => {
    const { sam, assessmentId } = await longHistory()
    const headers = await headersFor(sam)

    const first = await app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions/1?includeState=true`, headers })
    const plain = await app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions/2`, headers })

    expect(first.statusCode).toBe(200)
    expect(first.json().state.answers).toEqual({ '0.1': answer('vertrouwelijk antwoord') })
    expect(plain.statusCode).toBe(200)
  })

  it('passes on another failure of the rebuild as it is', async () => {
    const { sam, project } = await ownedProject()
    const made = await create(sam, project.id, makeState({ '0.1': answer('een') }))
    const assessmentId = made.json().id as string
    const [version] = await db.select({ id: assessmentVersions.id }).from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    await db.update(assessmentEdits).set({ newValue: { metadata: 'geen metadata' } }).where(eq(assessmentEdits.assessmentVersionId, version.id))
    await db.insert(assessmentEdits).values({ assessmentVersionId: version.id, fieldId: 'completed.1', editType: 'section_complete', newValue: true as never, editedBy: sam.id })

    const res = await app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions/1?includeState=true`, headers: await headersFor(sam) })

    expect(res.statusCode).toBe(500)
  })
})

describe('a rebuild whose turn does not come in time', () => {
  beforeEach(() => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
    vi.spyOn(rebuildTurns, 'maxWaitMs', 'get').mockReturnValue(20)
  })

  // Version 1 has a hash from the start, so a check of its state rebuilds it.
  it.each(['includeState', 'checkState'])('is answered with %s=true by a 503 that says when to ask again', async (query) => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    const url = `/api/v1/assessments/${assessmentId}/versions/1?${query}=true`
    await takeRebuildTurn('somebody else')

    const res = await app.inject({ method: 'GET', url, headers: await headersFor(sam) }).finally(() => giveRebuildTurn('somebody else'))

    expect(res.statusCode).toBe(503)
    expect(res.headers['retry-after']).toBe('10')
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toEqual({
      type: 'https://httpproblems.com/http-status/503',
      title: 'Tijdelijk niet beschikbaar',
      status: 503,
      detail: 'Er worden op dit moment te veel versies tegelijk opgebouwd. Probeer het over tien seconden opnieuw.',
      instance: url,
    })
    expect((await app.inject({ method: 'GET', url, headers: await headersFor(sam) })).statusCode).toBe(200)
  })

  it('still gets a version that was rebuilt before, and a version without its state', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    expect((await put(sam, assessmentId, makeState({ '0.1': answer('twee') }), 1)).statusCode).toBe(200)
    const headers = await headersFor(sam)
    const earlier = `/api/v1/assessments/${assessmentId}/versions/1?includeState=true`
    expect((await app.inject({ method: 'GET', url: earlier, headers })).statusCode).toBe(200)
    await takeRebuildTurn('somebody else')

    const [kept, plain, latest] = await Promise.all([
      app.inject({ method: 'GET', url: earlier, headers }),
      app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions/2`, headers }),
      app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions/2?includeState=true`, headers }),
    ]).finally(() => giveRebuildTurn('somebody else'))

    expect(kept.statusCode).toBe(200)
    expect(kept.json().state.answers).toEqual({ '0.1': answer('een') })
    expect(plain.statusCode).toBe(200)
    expect(latest.statusCode).toBe(503)
  })
})

describe('a version whose rebuild takes too long', () => {
  it('is told that it took too long and to try later, not that its history is too large', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    const url = `/api/v1/assessments/${assessmentId}/versions/1?includeState=true`
    vi.spyOn(rebuildLimits, 'ms', 'get').mockReturnValue(0)
    const warn = vi.spyOn(app.log, 'warn')

    const res = await app.inject({ method: 'GET', url, headers: await headersFor(sam) })

    expect(res.statusCode).toBe(422)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toEqual({
      type: 'https://httpproblems.com/http-status/422',
      title: 'Niet verwerkbaar',
      status: 422,
      detail: 'Het opbouwen van deze versie duurde te lang. Probeer het later opnieuw.',
      instance: url,
    })
    expect(warn).toHaveBeenCalledWith({ assessmentId, version: 1, limit: 'time' }, 'Version has too long a history to rebuild')
  })
})

describe('the rebuilds that one user may have waiting', () => {
  beforeEach(() => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
  })

  it('are four: the next is refused at once with a 429 that says why, and the four get their turn', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    const url = `/api/v1/assessments/${assessmentId}/versions/1?includeState=true`
    const headers = await headersFor(sam)
    await takeRebuildTurn('somebody else')
    const four = [1, 2, 3, 4].map(() => app.inject({ method: 'GET', url, headers }))
    await atTheirRebuild(4)

    const refused = await app.inject({ method: 'GET', url, headers })
    giveRebuildTurn('somebody else')

    expect(refused.statusCode).toBe(429)
    expect(refused.headers['retry-after']).toBe('10')
    expect(refused.headers['content-type']).toContain('application/problem+json')
    expect(refused.json()).toEqual({
      type: 'https://httpproblems.com/http-status/429',
      title: 'Te veel verzoeken',
      status: 429,
      detail: 'Je hebt al te veel versies tegelijk opgevraagd. Wacht tot die zijn opgebouwd.',
      instance: url,
    })
    expect((await Promise.all(four)).map(res => res.statusCode)).toEqual([200, 200, 200, 200])
  })

  it('do not count for somebody else, who gets the turn that comes back first', async () => {
    const { sam, project } = await ownedProject()
    const noor = await createUser({ displayName: 'Noor de Vries' })
    await addMember(project.id, noor.id, 'viewer')
    const assessmentId = (await create(sam, project.id, makeState({ '0.1': answer('een') }))).json().id as string
    const url = `/api/v1/assessments/${assessmentId}/versions/1?includeState=true`
    const order: string[] = []
    await takeRebuildTurn(sam.id)
    const ofSam = [1, 2, 3, 4].map(async () => {
      await app.inject({ method: 'GET', url, headers: await headersFor(sam) })
      order.push('sam')
    })
    await atTheirRebuild(4)
    const ofNoor = app.inject({ method: 'GET', url, headers: await headersFor(noor) }).then((res) => {
      order.push('noor')
      return res
    })
    await atTheirRebuild(5)

    giveRebuildTurn(sam.id)

    expect((await ofNoor).statusCode).toBe(200)
    await Promise.all(ofSam)
    expect(order).toEqual(['noor', 'sam', 'sam', 'sam', 'sam'])
  })
})

describe('the reads of one version that a user may make in a minute', () => {
  it('are sixty: the next is refused, while other calls and other users go on', async () => {
    const { sam, project } = await ownedProject()
    const noor = await createUser({ displayName: 'Noor de Vries' })
    await addMember(project.id, noor.id, 'viewer')
    const assessmentId = (await create(sam, project.id, makeState({ '0.1': answer('een') }))).json().id as string
    const url = `/api/v1/assessments/${assessmentId}/versions/1?includeState=true`
    const headers = await headersFor(sam)

    const allowed = []
    for (let read = 0; read < 60; read++) allowed.push((await app.inject({ method: 'GET', url, headers })).statusCode)
    const refused = await app.inject({ method: 'GET', url, headers })

    expect(allowed).toEqual(Array(60).fill(200))
    expect(refused.statusCode).toBe(429)
    expect(refused.headers['content-type']).toContain('application/problem+json')
    // What is left of the minute, which depends on how long the reads took.
    const retryAfter = Number(refused.headers['retry-after'])
    expect(retryAfter).toBeGreaterThan(0)
    expect(retryAfter).toBeLessThanOrEqual(60)
    expect(refused.json()).toMatchObject({ status: 429, title: 'Te veel verzoeken', instance: url })
    expect((await app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions`, headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url, headers: await headersFor(noor) })).statusCode).toBe(200)
  })
})
