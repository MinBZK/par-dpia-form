// An export names the version it comes from. It asks the server to record the
// closing of the running version and gets back the number and the hash of the
// version that holds the current content, with the revision that goes with it.
// The rule every test here ends in: no stamp that does not match the content.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import postgres from 'postgres'
import { asc, eq, sql } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { stateUrn, versionHash } from '../../src/utils/versionHash.js'
import { serverHas } from '../helpers/questionnaires.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import {
  createUser, createProject, addMember, createAssessment, type SeededUser,
} from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

function makeState(answers: Record<string, unknown> = {}, urn = URN) {
  return {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: '2026-01-01T00:00:00Z', urn },
    answers,
  }
}

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

// Sam owns the project, Noor edits, Kim comments and Vera only reads.
async function team(initialAnswers?: Record<string, unknown>) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const noor = await createUser({ displayName: 'Noor de Vries' })
  const kim = await createUser({ displayName: 'Kim Bakker' })
  const vera = await createUser({ displayName: 'Vera Smit' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  await addMember(project.id, noor.id, 'editor')
  await addMember(project.id, kim.id, 'commenter')
  await addMember(project.id, vera.id, 'viewer')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: makeState(initialAnswers) },
  })
  expect(res.statusCode).toBe(201)
  return { sam, noor, kim, vera, project, assessmentId: res.json().id as string }
}

async function instance(assessmentId: string) {
  const [row] = await db
    .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  return row
}

async function put(user: SeededUser, assessmentId: string, state: unknown, expectedVersion: number, extra: Record<string, unknown> = {}) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state, expectedVersion, ...extra },
  })
}

// Saves with the revision the server holds, so a test reads as a row of saves.
async function save(user: SeededUser, assessmentId: string, answers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const res = await put(user, assessmentId, makeState(answers), (await instance(assessmentId)).currentVersion, extra)
  expect(res.statusCode).toBe(200)
  return res.json()
}

async function closeRequest(user: SeededUser, assessmentId: string) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/assessments/${assessmentId}/versions/_close`,
    headers: await headersFor(user),
  })
}

type Stamp = { version: number | null; contentHash: string | null; closedAt: string | null; urn: string | null; currentVersion: number }

async function close(user: SeededUser, assessmentId: string) {
  const res = await closeRequest(user, assessmentId)
  expect(res.statusCode).toBe(200)
  return res.json() as Stamp
}

// The version rows as they are stored, oldest first.
async function versions(assessmentId: string) {
  return db
    .select({
      version: assessmentVersions.version,
      closedAt: assessmentVersions.closedAt,
      contentHash: assessmentVersions.contentHash,
      contentUrn: assessmentVersions.contentUrn,
    })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version))
}

// What every test ends in. A stamp belongs to the revision it names: while
// the assessment is at that revision, the stored content has the stamp's hash.
async function expectNoStampThatDoesNotMatchTheContent(assessmentId: string, stamp: Stamp) {
  if (stamp.version === null) return
  const { currentVersion, cachedState } = await instance(assessmentId)
  if (stamp.currentVersion === currentVersion) {
    expect(stamp.contentHash).toBe(versionHash(cachedState))
  }
  const row = (await versions(assessmentId)).find(v => v.version === stamp.version)
  expect(row).toMatchObject({ contentHash: stamp.contentHash })
}

// Holds the row lock of the assessment while `whileHeld` runs. The requests it
// starts wait for that lock, as they would behind a save that is running, so
// it hands them back unawaited, inside an object: a bare promise would be
// awaited before the commit that those requests are waiting for.
async function withRowLock<T extends object>(
  assessmentId: string,
  whileHeld: (lock: postgres.TransactionSql) => Promise<T>,
) {
  const holder = postgres(process.env.DATABASE_SERVER_FULL!, { max: 1 })
  try {
    return await holder.begin(async (lock) => {
      await lock`select 1 from assessment_instances where id = ${assessmentId} for update`
      return whileHeld(lock)
    }) as T
  } finally {
    await holder.end()
  }
}

async function waitingForTheRow(count: number) {
  await expect.poll(async () => {
    const [{ waiting }] = await db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    )
    return waiting
  }, { timeout: 10_000 }).toBe(count)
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
})

describe('closing the running version', () => {
  it('records the closing and returns number, hash and revision', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const res = await closeRequest(sam, assessmentId)

    expect(res.statusCode).toBe(200)
    expect(res.headers['api-version']).toBe('1.0.0')
    const stamp = res.json() as Stamp
    expect(stamp).toEqual({
      version: 2,
      contentHash: versionHash(makeState({ '0.1': answer('een') })),
      closedAt: expect.any(String),
      urn: URN,
      currentVersion: 2,
      stateMatches: null,
    })
    const [, second] = await versions(assessmentId)
    expect(second.closedAt?.toISOString()).toBe(stamp.closedAt)
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('gives the same answer when asked again', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const first = await close(sam, assessmentId)
    const second = await close(noor, assessmentId)

    expect(second).toEqual(first)
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, second)
  })

  it('names version 1 for an assessment nobody saved in', async () => {
    const { sam, assessmentId } = await team({ '0.1': answer('uit een bestand') })

    const stamp = await close(sam, assessmentId)

    expect(stamp).toMatchObject({
      version: 1,
      contentHash: versionHash(makeState({ '0.1': answer('uit een bestand') })),
      currentVersion: 1,
    })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('never makes a version, and leaves the edits alone', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const editsBefore = await db.select({ id: assessmentEdits.id }).from(assessmentEdits)

    await close(sam, assessmentId)
    await close(sam, assessmentId)

    expect((await versions(assessmentId)).map(v => v.version)).toEqual([1, 2])
    expect(await db.select({ id: assessmentEdits.id }).from(assessmentEdits)).toEqual(editsBefore)
    expect((await instance(assessmentId)).currentVersion).toBe(2)
  })

  it('makes the next save open a new version, by the same person within the minute', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const stamp = await close(sam, assessmentId)

    const saved = await save(sam, assessmentId, { '0.1': answer('twee') })

    expect(saved).toMatchObject({ currentVersion: 3, latestVersion: 3 })
    const [, second, third] = await versions(assessmentId)
    expect(second.contentHash).toBe(stamp.contentHash)
    expect(third).toMatchObject({ closedAt: null, contentHash: null })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('has no version to name for an assessment without versions', async () => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const legacy = await createAssessment(project.id, sam.id, { cachedState: makeState({ '0.1': answer('oud') }) })

    const stamp = await close(sam, legacy.id)

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: null, currentVersion: 1, stateMatches: null })
    expect(await versions(legacy.id)).toEqual([])
  })

  // An export names the definition its page runs. Only the stored state knows
  // which one the hash was taken with.
  it('names the definition the content was saved with', async () => {
    const { sam, assessmentId } = await team()
    const { currentVersion } = await instance(assessmentId)
    serverHas('urn:nl:dpia:3.1')
    const res = await put(sam, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'), currentVersion)
    expect(res.statusCode).toBe(200)

    const stamp = await close(sam, assessmentId)

    expect(stamp).toMatchObject({ version: 2, urn: 'urn:nl:dpia:3.1' })
    expect((await versions(assessmentId))[1]).toMatchObject({ contentHash: stamp.contentHash, contentUrn: 'urn:nl:dpia:3.1' })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('names no definition for a stored state without one', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const withoutUrn = { answers: { '0.1': answer('een') } }
    await db.update(assessmentInstances).set({ cachedState: withoutUrn }).where(eq(assessmentInstances.id, assessmentId))

    const stamp = await close(sam, assessmentId)

    expect(stamp).toMatchObject({ version: 2, contentHash: versionHash(withoutUrn), urn: null })
    expect((await versions(assessmentId))[1]).toMatchObject({ contentHash: stamp.contentHash, contentUrn: null })
  })

  // The data as it is at go-live: no version has a closing.
  it('gives the newest of the existing versions its hash and leaves the older ones without', async () => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const state = makeState({ '0.1': answer('van voor de hash') })
    const legacy = await createAssessment(project.id, sam.id, { cachedState: state })
    await db.update(assessmentInstances).set({ currentVersion: 67 }).where(eq(assessmentInstances.id, legacy.id))
    await db.insert(assessmentVersions).values([1, 41, 42, 67].map(version => ({
      assessmentInstanceId: legacy.id, version, createdBy: sam.id,
    })))

    const stamp = await close(sam, legacy.id)

    expect(stamp).toMatchObject({ version: 67, contentHash: versionHash(state), currentVersion: 67 })
    expect((await versions(legacy.id)).map(v => [v.version, v.contentHash])).toEqual([
      [1, null], [41, null], [42, null], [67, versionHash(state)],
    ])
    await expectNoStampThatDoesNotMatchTheContent(legacy.id, stamp)
  })

  // A row nobody saved since the v2 format holds its answers under the name
  // of the form and its completed sections in `taskState`. The oldest of them
  // have no edit row with the state they started with.
  it.each([
    ['with the state it started with in its history', true],
    ['without an edit row in its history', false],
  ])('names the content of a state from before the v2 format, and a rebuild agrees, %s', async (_history, startingStateInHistory) => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const answers = { '0.1': answer('van voor v2'), '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] }
    const wrapped = {
      metadata: { createdAt: '2025-01-01T00:00:00Z', urn: URN, activeNamespace: 'dpia' },
      answers: { dpia: answers },
      taskState: { dpia: { completedRootTaskIds: ['0'] } },
    }
    const legacy = await createAssessment(project.id, sam.id, { cachedState: wrapped })
    const [first] = await db
      .insert(assessmentVersions)
      .values({ assessmentInstanceId: legacy.id, version: 1, createdBy: sam.id })
      .returning()
    if (startingStateInHistory) {
      await db.insert(assessmentEdits).values({
        assessmentVersionId: first.id,
        fieldId: '__initial__',
        editType: 'initial_state',
        oldValue: null,
        newValue: wrapped,
        editedBy: sam.id,
      })
    }

    const stamp = await close(sam, legacy.id)
    const checked = await app.inject({
      method: 'GET',
      url: `/api/v1/assessments/${legacy.id}/versions/1?checkState=true`,
      headers: await headersFor(sam),
    })

    const today = { metadata: { urn: URN, completedTasks: ['0'] }, answers }
    expect(stamp).toMatchObject({ version: 1, contentHash: versionHash(today), urn: URN })
    expect(stamp.contentHash).not.toBe(versionHash(makeState()))
    expect(checked.json()).toMatchObject({ contentHash: stamp.contentHash, stateMatchesHash: true })
    await expectNoStampThatDoesNotMatchTheContent(legacy.id, stamp)
  })
})

describe('who may ask', () => {
  it('is every member who may read, the reader and the commenter included', async () => {
    const { sam, kim, vera, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const byReader = await close(vera, assessmentId)
    const byCommenter = await close(kim, assessmentId)

    expect(byReader).toMatchObject({ version: 2, currentVersion: 2 })
    expect(byCommenter).toEqual(byReader)
  })

  it('is nobody from outside the project', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const outsider = await createUser()

    const res = await closeRequest(outsider, assessmentId)

    expect(res.statusCode).toBe(403)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect((await versions(assessmentId))[1]).toMatchObject({ closedAt: null, contentHash: null })
  })

  it('answers 404 for an assessment that does not exist and 401 without a login', async () => {
    const { sam, assessmentId } = await team()

    const unknown = await closeRequest(sam, '00000000-0000-4000-8000-000000000000')
    const anonymous = await app.inject({ method: 'POST', url: `/api/v1/assessments/${assessmentId}/versions/_close` })

    expect(unknown.statusCode).toBe(404)
    expect(unknown.headers['content-type']).toContain('application/problem+json')
    expect(anonymous.statusCode).toBe(401)
  })

  it('answers 404 when the assessment is deleted while the request waits', async () => {
    const { sam, assessmentId } = await team()
    const headers = await headersFor(sam)

    const { pending } = await withRowLock(assessmentId, async (lock) => {
      const request = app.inject({ method: 'POST', url: `/api/v1/assessments/${assessmentId}/versions/_close`, headers }).then(r => r)
      await waitingForTheRow(1)
      await lock`delete from assessment_instances where id = ${assessmentId}`
      return { pending: request }
    })
    const res = await pending

    expect(res.statusCode).toBe(404)
    expect(res.headers['content-type']).toContain('application/problem+json')
  })
})

describe('a version that was closed before', () => {
  // A pod of the previous release does not know about closings: it writes a
  // save into the latest version whatever its closed_at says.
  it('gets no stamp when the stored state has other content than its hash, and that is logged without content', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const before = await close(sam, assessmentId)
    await db
      .update(assessmentInstances)
      .set({ cachedState: makeState({ '0.1': answer('vertrouwelijk, van de oude pod') }), currentVersion: 3 })
      .where(eq(assessmentInstances.id, assessmentId))
    const warn = vi.spyOn(app.log, 'warn')

    const stamp = await close(sam, assessmentId)

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: null, currentVersion: 3, stateMatches: null })
    expect(warn).toHaveBeenCalledWith(
      { assessmentId, version: 2 },
      'Stored state does not match the hash of its closed version',
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('vertrouwelijk')
    expect((await versions(assessmentId))[1]).toMatchObject({ contentHash: before.contentHash })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('gets its stamp again once a save has opened the next version and that one is closed', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await close(sam, assessmentId)
    await db
      .update(assessmentInstances)
      .set({ cachedState: makeState({ '0.1': answer('van de oude pod') }), currentVersion: 3 })
      .where(eq(assessmentInstances.id, assessmentId))

    await save(sam, assessmentId, { '0.1': answer('weer van de nieuwe') })
    const stamp = await close(sam, assessmentId)

    expect(stamp).toMatchObject({ version: 3, contentHash: versionHash(makeState({ '0.1': answer('weer van de nieuwe') })), currentVersion: 4 })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('keeps its stamp while saves without a change come by', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const first = await close(sam, assessmentId)

    const unchanged = await put(sam, assessmentId, { ...makeState({ '0.1': answer('een') }), metadata: { createdAt: '2026-05-05T00:00:00Z', urn: URN } }, 2)
    const second = await close(sam, assessmentId)

    expect(unchanged.json()).toMatchObject({ currentVersion: 2, latestVersion: 2 })
    expect(second).toEqual(first)
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, second)
  })
})

describe('at the same time', () => {
  it('two exports get one closing and the same stamp', async () => {
    const { sam, noor, vera, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const stamps = await Promise.all([
      close(sam, assessmentId), close(noor, assessmentId), close(vera, assessmentId), close(sam, assessmentId),
    ])

    for (const stamp of stamps) expect(stamp).toEqual(stamps[0])
    expect(stamps[0]).toMatchObject({ version: 2, contentHash: versionHash(makeState({ '0.1': answer('een') })) })
    expect((await versions(assessmentId)).map(v => v.version)).toEqual([1, 2])
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamps[0])
  })

  it('an export that reaches the row before a save names the content from before that save', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const headers = { sam: await headersFor(sam), noor: await headersFor(noor) }

    // Both wait for the row. Requests are served in the order they came.
    const { pending } = await withRowLock(assessmentId, async () => {
      const first = app.inject({ method: 'POST', url: `/api/v1/assessments/${assessmentId}/versions/_close`, headers: headers.noor }).then(r => r)
      await waitingForTheRow(1)
      const second = app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers: headers.sam,
        payload: { state: makeState({ '0.1': answer('twee') }), expectedVersion: 2 },
      }).then(r => r)
      await waitingForTheRow(2)
      return { pending: [first, second] }
    })
    const [closed, saved] = await Promise.all(pending)

    const stamp = closed.json() as Stamp
    expect(stamp).toMatchObject({ version: 2, contentHash: versionHash(makeState({ '0.1': answer('een') })), currentVersion: 2 })
    // The save found the version closed and opened the next one.
    expect(saved.json()).toMatchObject({ currentVersion: 3, latestVersion: 3 })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('an export that reaches the row after a save names the content of that save, with its revision', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const headers = { sam: await headersFor(sam), noor: await headersFor(noor) }

    const { pending } = await withRowLock(assessmentId, async () => {
      const first = app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers: headers.sam,
        payload: { state: makeState({ '0.1': answer('twee') }), expectedVersion: 2 },
      }).then(r => r)
      await waitingForTheRow(1)
      const second = app.inject({ method: 'POST', url: `/api/v1/assessments/${assessmentId}/versions/_close`, headers: headers.noor }).then(r => r)
      await waitingForTheRow(2)
      return { pending: [first, second] }
    })
    const [saved, closed] = await Promise.all(pending)

    // The save went into the running version, and the export closed it after.
    expect(saved.json()).toMatchObject({ currentVersion: 3, latestVersion: 2 })
    const stamp = closed.json() as Stamp
    expect(stamp).toMatchObject({ version: 2, contentHash: versionHash(makeState({ '0.1': answer('twee') })), currentVersion: 3 })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('exports and saves in any order never give a stamp that does not match', async () => {
    const { sam, noor, vera, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('ronde 0') })

    for (let round = 1; round <= 8; round++) {
      const { currentVersion } = await instance(assessmentId)
      const state = makeState({ '0.1': answer(`ronde ${round}`) })
      const [saved, ...closed] = await Promise.all([
        put(noor, assessmentId, state, currentVersion),
        closeRequest(vera, assessmentId),
        closeRequest(sam, assessmentId),
      ])
      expect(saved.statusCode).toBe(200)

      for (const res of closed) {
        const stamp = res.json() as Stamp
        expect(res.statusCode).toBe(200)
        // The stamp names the content at its own revision: before or after the save.
        expect(stamp.contentHash).toBe(versionHash(makeState({
          '0.1': answer(stamp.currentVersion === currentVersion ? `ronde ${round - 1}` : `ronde ${round}`),
        })))
        await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
      }
    }
  })
})

// A stale tab compares its state with what it read before it had the row, so
// it can believe nothing changed while a colleague saved or an export closed
// the version. Whatever it sends, the version it ends up in has that content.
describe('a stale save that waited for the row', () => {
  it('is refused after a colleague saved, and the stamp names the colleague\'s content', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const headers = await headersFor(noor)
    const fromSam = makeState({ '0.1': answer('van Sam') })

    const { pending } = await withRowLock(assessmentId, async (lock) => {
      // Noor's tab still holds revision 2 and sends what it has, unchanged.
      const request = app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers,
        payload: { state: makeState({ '0.1': answer('een') }), expectedVersion: 2 },
      }).then(r => r)
      await waitingForTheRow(1)
      await lock`update assessment_instances set cached_state = ${lock.json(fromSam)}, current_version = 3 where id = ${assessmentId}`
      return { pending: request }
    })

    expect((await pending).statusCode).toBe(409)
    const stamp = await close(sam, assessmentId)
    expect(stamp).toMatchObject({ contentHash: versionHash(fromSam), currentVersion: 3 })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('lands in a new version after an export closed the running one, when it does carry other content', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const headers = { sam: await headersFor(sam), noor: await headersFor(noor) }
    // Other content: the same answers for a later version of the questionnaire.
    serverHas('urn:nl:dpia:3.1')
    const fromNewForm = makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1')

    const { pending } = await withRowLock(assessmentId, async () => {
      const first = app.inject({ method: 'POST', url: `/api/v1/assessments/${assessmentId}/versions/_close`, headers: headers.sam }).then(r => r)
      await waitingForTheRow(1)
      const second = app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers: headers.noor,
        payload: { state: fromNewForm, expectedVersion: 2 },
      }).then(r => r)
      await waitingForTheRow(2)
      return { pending: [first, second] }
    })
    const [closed, saved] = await Promise.all(pending)

    const exported = closed.json() as Stamp
    expect(exported).toMatchObject({ version: 2, contentHash: versionHash(makeState({ '0.1': answer('een') })), currentVersion: 2 })
    expect(saved.json()).toMatchObject({ currentVersion: 3, latestVersion: 3 })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, exported)

    const after = await close(sam, assessmentId)
    expect(after).toMatchObject({ version: 3, contentHash: versionHash(fromNewForm), currentVersion: 3 })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, after)
  })
})

// Tab A holds revision r and exports what it shows. Tab B tries to change the
// stored content without raising the revision, which is what would let A's
// export carry a stamp for content it does not hold.
describe('content that changes behind an open tab', () => {
  const shown = { '0.1': answer('wat tab A toont') }

  const attempts: Array<[string, unknown, number]> = [
    ['a first answer in the first row of a group', makeState({ ...shown, '2.1': [{ _index: 0, '2.1.1': answer('van tab B') }] }), 200],
    ['another URN', makeState(shown, 'urn:nl:dpia:3.1'), 200],
    ['two rows with the same number', makeState({ ...shown, '2.1': [{ _index: 1 }, { _index: 1, '2.1.1': answer('van tab B') }] }), 400],
  ]

  it.each(attempts)('through %s raises the revision or is refused', async (_name, fromTabB, status) => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, shown)
    const revisionOfTabA = (await instance(assessmentId)).currentVersion

    serverHas(stateUrn(fromTabB)!)
    const res = await put(noor, assessmentId, fromTabB, revisionOfTabA)
    const stamp = await close(sam, assessmentId)

    expect(res.statusCode).toBe(status)
    // Tab A stamps its export only when the revision in the answer is its own.
    // Then the stamp has to name what tab A shows.
    if (stamp.currentVersion === revisionOfTabA) {
      expect(stamp.contentHash).toBe(versionHash(makeState(shown)))
    } else {
      expect(res.statusCode).toBe(200)
      expect(stamp.currentVersion).toBe(revisionOfTabA + 1)
      expect(stamp.contentHash).toBe(versionHash(fromTabB))
    }
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })
})

// An exported file carries the stamp in its metadata. Only the server names a
// version, so a stamp that comes back in a state is dropped, never stored.
describe('a stamp that comes back in a state', () => {
  const stamped = (answers: Record<string, unknown>) => {
    const state = makeState(answers)
    return { ...state, metadata: { ...state.metadata, version: 66, versionHash: 'f'.repeat(64) } }
  }

  it('is dropped on a save, and the close call names the real version', async () => {
    const { sam, assessmentId } = await team()
    const warn = vi.spyOn(app.log, 'warn')

    const res = await put(sam, assessmentId, stamped({ '0.1': answer('een') }), 1)
    const stamp = await close(sam, assessmentId)

    expect(res.statusCode).toBe(200)
    const { cachedState } = await instance(assessmentId)
    expect((cachedState as ReturnType<typeof makeState>).metadata).toEqual(makeState().metadata)
    expect(warn).toHaveBeenCalledWith(
      { dropped: ['metadata.version', 'metadata.versionHash'] },
      'Assessment state carried keys the schema does not define',
    )
    expect(stamp).toMatchObject({ version: 2, contentHash: versionHash(makeState({ '0.1': answer('een') })) })
    await expectNoStampThatDoesNotMatchTheContent(assessmentId, stamp)
  })

  it('is dropped when the file is imported as a new assessment', async () => {
    const { sam, project } = await team()

    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/assessments`,
      headers: await headersFor(sam),
      payload: { assessmentType: 'dpia', state: stamped({ '0.1': answer('uit een bestand') }) },
    })

    expect(res.statusCode).toBe(201)
    const assessmentId = res.json().id as string
    const { cachedState } = await instance(assessmentId)
    expect((cachedState as ReturnType<typeof makeState>).metadata).toEqual(makeState().metadata)
    const stamp = await close(sam, assessmentId)
    expect(stamp).toMatchObject({ version: 1, contentHash: versionHash(makeState({ '0.1': answer('uit een bestand') })) })
  })
})

describe('the close calls that a user may make in a minute', () => {
  // An export asks at most three times.
  it('are twenty: the next is refused, while other calls and other users go on', async () => {
    const { sam, noor, assessmentId } = await team({ '0.1': answer('een') })

    const allowed = []
    for (let call = 0; call < 20; call++) allowed.push((await closeRequest(sam, assessmentId)).statusCode)
    const refused = await closeRequest(sam, assessmentId)

    expect(allowed).toEqual(Array(20).fill(200))
    expect(refused.statusCode).toBe(429)
    expect(refused.headers['content-type']).toContain('application/problem+json')
    // What is left of the minute, which depends on how long the calls took.
    const retryAfter = Number(refused.headers['retry-after'])
    expect(retryAfter).toBeGreaterThan(0)
    expect(retryAfter).toBeLessThanOrEqual(60)
    expect(refused.json()).toEqual({
      type: 'https://httpproblems.com/http-status/429',
      title: 'Te veel verzoeken',
      status: 429,
      detail: 'Maximaal aantal verzoeken overschreden. Probeer het later opnieuw.',
      instance: `/api/v1/assessments/${assessmentId}/versions/_close`,
    })
    await save(sam, assessmentId, { '0.1': answer('twee') })
    expect((await closeRequest(noor, assessmentId)).statusCode).toBe(200)
  })
})
