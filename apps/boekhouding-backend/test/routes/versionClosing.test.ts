// The closing of a version is a fact in the database: a moment and the hash of
// the content at that moment. A closed version takes no more saves and its
// hash is never written again.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import postgres from 'postgres'
import { asc, desc, eq, sql } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { ASSESSMENT_TYPE_URNS } from '../../src/utils/normalizeCreateState.js'
import { recordClosing } from '../../src/utils/versionClosing.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import {
  createUser, createProject, addMember, createAssessment, rewindVersion, type SeededUser,
} from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'
const EMPTY_CONTENT_HASH = '678bded8c290deefe6cc80f480bac4023d3be8042e941ebe5fd71a4369f76775'

const answer = (value: string, lastEditedAt = '2026-01-01T00:00:00Z') => ({ value, lastEditedAt })

function makeState(answers: Record<string, unknown> = {}) {
  return {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN },
    answers,
  }
}

const hashOf = (answers: Record<string, unknown>) => versionHash(makeState(answers))

// Minutes that put a version past the idle limit, so the next save opens a new one.
const PAST_THE_LIMIT = { opened: 16, lastSaved: 16 }

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

// Sam owns the project, Noor is an editor.
async function team(initialAnswers?: Record<string, unknown>) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const noor = await createUser({ displayName: 'Noor de Vries' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  await addMember(project.id, noor.id, 'editor')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: makeState(initialAnswers) },
  })
  expect(res.statusCode).toBe(201)
  return { sam, noor, project, assessmentId: res.json().id as string }
}

async function revisionOf(assessmentId: string) {
  const [{ currentVersion }] = await db
    .select({ currentVersion: assessmentInstances.currentVersion })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  return currentVersion
}

async function save(
  user: SeededUser,
  assessmentId: string,
  answers: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  const res = await app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state: makeState(answers), expectedVersion: await revisionOf(assessmentId), ...extra },
  })
  expect(res.statusCode).toBe(200)
  return res.json()
}

async function describeVersion(user: SeededUser, assessmentId: string, version: number, changeDescription: string | null) {
  return app.inject({
    method: 'PATCH',
    url: `/api/v1/assessments/${assessmentId}/versions/${version}`,
    headers: await headersFor(user),
    payload: { changeDescription },
  })
}

// The version rows as they are stored, oldest first.
async function stored(assessmentId: string) {
  return db
    .select({
      version: assessmentVersions.version,
      closedAt: assessmentVersions.closedAt,
      contentHash: assessmentVersions.contentHash,
      contentUrn: assessmentVersions.contentUrn,
      changeDescription: assessmentVersions.changeDescription,
    })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version))
}

async function storedVersion(assessmentId: string, version: number) {
  const row = (await stored(assessmentId)).find(v => v.version === version)
  expect(row).toBeDefined()
  return row!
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
})

describe('version 1', () => {
  it('is closed from the start, with the hash of the state the assessment was made with', async () => {
    const imported = { '0.1': answer('Uit een bestand') }
    const { assessmentId } = await team(imported)

    const [first] = await stored(assessmentId)
    expect(first).toMatchObject({ version: 1, contentHash: hashOf(imported), contentUrn: URN })
    expect(first.closedAt).toBeInstanceOf(Date)
  })

  // The page that makes an assessment sends no state.
  it.each(['prescan', 'dpia', 'iama'] as const)('begins a %s made without a state with the urn of its type, and hashes that', async (assessmentType) => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const res = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/assessments`,
      headers: await headersFor(sam),
      payload: { assessmentType },
    })
    expect(res.statusCode).toBe(201)

    const urn = ASSESSMENT_TYPE_URNS[assessmentType]
    const [{ cachedState }] = await db
      .select({ cachedState: assessmentInstances.cachedState })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.id, res.json().id))
    expect(cachedState).toEqual({
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { urn, createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) },
      answers: {},
    })
    const hash = versionHash({ metadata: { urn }, answers: {} })
    expect(hash).not.toBe(EMPTY_CONTENT_HASH)
    expect((await stored(res.json().id))[0]).toMatchObject({ version: 1, contentHash: hash, contentUrn: urn })
    const [initial] = await db.select({ newValue: assessmentEdits.newValue }).from(assessmentEdits)
    expect(initial.newValue).toEqual(cachedState)
  })
})

describe('a save that opens a new version', () => {
  it('leaves the running version open while saves go into it', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await save(noor, assessmentId, { '0.1': answer('twee') })

    expect(await storedVersion(assessmentId, 2)).toMatchObject({ closedAt: null, contentHash: null, contentUrn: null })
  })

  it('closes the version before it, with the hash of the state before this save', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await save(sam, assessmentId, { '0.1': answer('twee') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)

    expect(await save(sam, assessmentId, { '0.1': answer('drie') })).toMatchObject({ latestVersion: 3 })

    const second = await storedVersion(assessmentId, 2)
    expect(second.contentHash).toBe(hashOf({ '0.1': answer('twee') }))
    expect(second.contentHash).not.toBe(hashOf({ '0.1': answer('drie') }))
    expect(second.contentUrn).toBe(URN)
    expect(second.closedAt).toBeInstanceOf(Date)
    expect(await storedVersion(assessmentId, 3)).toMatchObject({ closedAt: null, contentHash: null })
  })

  it('records the closing on the clock of the database', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer('twee') })

    const [{ secondsAgo }] = await db
      .select({ secondsAgo: sql<number>`extract(epoch from now() - ${assessmentVersions.closedAt})::float8` })
      .from(assessmentVersions)
      .where(eq(assessmentVersions.version, 2))
    expect(secondsAgo).toBeGreaterThanOrEqual(0)
    expect(secondsAgo).toBeLessThan(30)
  })

  // A save that changes no answer replaces the stored state without raising
  // the revision. One that slips in between the read of this save and its
  // lock must still end up in the hash, or the hash names a state that the
  // version never held last.
  it('takes that state under the lock, not from the read before the transaction', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)
    const revision = await revisionOf(assessmentId)
    const headers = await headersFor(sam)

    const { pending } = await withRowLock(assessmentId, async (lock) => {
      const request = app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers,
        payload: { state: makeState({ '0.1': answer('drie') }), expectedVersion: revision },
      }).then(res => res)
      await waitingForTheRow(1)
      await lock`update assessment_instances set cached_state = ${lock.json(makeState({ '0.1': answer('twee') }))} where id = ${assessmentId}`
      return { pending: request }
    })
    expect((await pending).statusCode).toBe(200)

    expect((await storedVersion(assessmentId, 2)).contentHash).toBe(hashOf({ '0.1': answer('twee') }))
  })

  it('closes the version before a save with a description, and leaves the new one to be closed later', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    await save(noor, assessmentId, { '0.1': answer('twee') }, { changeDescription: 'Advies FG verwerkt' })

    expect((await storedVersion(assessmentId, 2)).contentHash).toBe(hashOf({ '0.1': answer('een') }))
    expect(await storedVersion(assessmentId, 3)).toMatchObject({ closedAt: null, contentHash: null })

    await save(noor, assessmentId, { '0.1': answer('drie') })
    expect((await storedVersion(assessmentId, 3)).contentHash).toBe(hashOf({ '0.1': answer('twee') }))
  })

  it('closes the running version when the owner asks for a new one', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('een') })

    await save(sam, assessmentId, { '0.1': answer('twee') }, { newVersion: true })

    expect((await storedVersion(assessmentId, 2)).contentHash).toBe(hashOf({ '0.1': answer('een') }))
    expect(await storedVersion(assessmentId, 3)).toMatchObject({ closedAt: null, contentHash: null })
  })

  it('does not write the hash of an already closed version again', async () => {
    const { sam, assessmentId } = await team({ '0.1': answer('begin') })
    const before = await storedVersion(assessmentId, 1)

    await save(sam, assessmentId, { '0.1': answer('een') })

    expect(await storedVersion(assessmentId, 1)).toEqual(before)
  })

  it('leaves everything as it was when the save loses the race for the revision', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)

    const stale = await app.inject({
      method: 'PUT',
      url: `/api/v1/assessments/${assessmentId}`,
      headers: await headersFor(sam),
      payload: { state: makeState({ '0.1': answer('twee') }), expectedVersion: 1 },
    })

    expect(stale.statusCode).toBe(409)
    expect(await storedVersion(assessmentId, 2)).toMatchObject({ closedAt: null, contentHash: null })
  })
})

describe('content that comes back', () => {
  it('gives a restore a new number and the hash of the version it brings back', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('eerste tekst'), '0.2': answer('blijft') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer('tweede tekst'), '0.2': answer('blijft') })

    // The restore sends the old values again, with the timestamps of now.
    const restored = { '0.1': answer('eerste tekst', '2026-06-01T09:00:00Z'), '0.2': answer('blijft', '2026-06-01T09:00:00Z') }
    await save(sam, assessmentId, restored, { changeDescription: 'Hersteld naar versie 2', newVersion: true })
    await save(sam, assessmentId, { ...restored, '0.3': answer('verder') })

    const versions = await stored(assessmentId)
    expect(versions.map(v => v.version)).toEqual([1, 2, 3, 4, 5])
    expect(versions[3].contentHash).toBe(versions[1].contentHash)
    expect(versions[3].contentHash).not.toBe(versions[2].contentHash)
    expect(versions[1].contentHash).toBe(hashOf({ '0.1': answer('eerste tekst'), '0.2': answer('blijft') }))
  })

  it('gives typing the old answer back a new number and the old hash', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('ja') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer('nee') })
    await rewindVersion(assessmentId, 3, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer('ja', '2026-06-01T09:00:00Z') })
    await rewindVersion(assessmentId, 4, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer('ja', '2026-06-01T09:00:00Z'), '0.2': answer('verder') })

    const versions = await stored(assessmentId)
    expect(versions[3]).toMatchObject({ version: 4, contentHash: versions[1].contentHash })
    expect(versions[2].contentHash).not.toBe(versions[1].contentHash)
  })

  it('gives emptying every answer the hash of the empty start', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('tekst') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer('') })
    await rewindVersion(assessmentId, 3, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer(''), '0.2': answer('verder') })

    const versions = await stored(assessmentId)
    expect(versions[2]).toMatchObject({ version: 3, contentHash: versions[0].contentHash })
  })
})

describe('a description', () => {
  it('closes the running version it is added to, with the hash of the content now', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const res = await describeVersion(noor, assessmentId, 2, 'Mijlpaal')

    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ version: 2, changeDescription: 'Mijlpaal', contentHash: hashOf({ '0.1': answer('een') }) })
    expect(res.json().closedAt).toEqual(expect.any(String))
    expect(await storedVersion(assessmentId, 2)).toMatchObject({ contentHash: hashOf({ '0.1': answer('een') }), contentUrn: URN })
  })

  it('does not reopen the version when the description is removed again', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await describeVersion(noor, assessmentId, 2, 'Mijlpaal')
    const closed = await storedVersion(assessmentId, 2)

    const cleared = await describeVersion(noor, assessmentId, 2, '')
    expect(cleared.statusCode).toBe(200)
    expect(cleared.json()).toMatchObject({ changeDescription: null, contentHash: closed.contentHash })

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 3 })
    expect(await storedVersion(assessmentId, 2)).toEqual({ ...closed, changeDescription: null })
  })

  it('keeps the first closing when the description changes later', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await describeVersion(sam, assessmentId, 2, 'Mijlpaal')
    const closed = await storedVersion(assessmentId, 2)
    await save(sam, assessmentId, { '0.1': answer('twee') })

    await describeVersion(sam, assessmentId, 2, 'Mijlpaal na overleg')

    expect(await storedVersion(assessmentId, 2)).toEqual({ ...closed, changeDescription: 'Mijlpaal na overleg' })
  })

  it('that is empty does not close a running version', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    expect((await describeVersion(sam, assessmentId, 2, null)).statusCode).toBe(200)

    expect(await storedVersion(assessmentId, 2)).toMatchObject({ closedAt: null, contentHash: null })
    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 2 })
  })

  // A version made with a description, such as a restore, is not stamped as
  // closed when it is made. Until its closing is recorded it follows the rule
  // of the work session: without its description it can take saves again.
  it('that came with the save does not record a closing by itself', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') }, { changeDescription: 'Hersteld naar versie 1', newVersion: true })
    expect(await storedVersion(assessmentId, 2)).toMatchObject({ closedAt: null, contentHash: null })

    await describeVersion(sam, assessmentId, 2, '')

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 2 })
  })

  it('is answered without the URN the hash is taken under', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const closing = await describeVersion(sam, assessmentId, 2, 'Mijlpaal')
    const cleared = await describeVersion(sam, assessmentId, 2, null)

    for (const res of [closing, cleared]) {
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ version: 2, contentHash: hashOf({ '0.1': answer('een') }) })
      expect(res.json()).not.toHaveProperty('contentUrn')
    }
    expect(await storedVersion(assessmentId, 2)).toMatchObject({ contentUrn: URN })
  })

  // A description and a save take the same row first, so one of them is done
  // before the other reads the version. Requests are served in the order they
  // came.
  it('that reaches the row before a save closes the version with the content from before that save', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const revision = await revisionOf(assessmentId)
    const headers = { sam: await headersFor(sam), noor: await headersFor(noor) }

    const { pending } = await withRowLock(assessmentId, async () => {
      const first = app.inject({
        method: 'PATCH',
        url: `/api/v1/assessments/${assessmentId}/versions/2`,
        headers: headers.noor,
        payload: { changeDescription: 'Mijlpaal' },
      }).then(res => res)
      await waitingForTheRow(1)
      const second = app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers: headers.sam,
        payload: { state: makeState({ '0.1': answer('twee') }), expectedVersion: revision },
      }).then(res => res)
      await waitingForTheRow(2)
      return { pending: [first, second] }
    })
    const [described, saved] = await Promise.all(pending)

    expect([described.statusCode, saved.statusCode]).toEqual([200, 200])
    expect(described.json()).toMatchObject({ version: 2, contentHash: hashOf({ '0.1': answer('een') }) })
    // The save found the version closed and opened the next one.
    expect(saved.json()).toMatchObject({ latestVersion: 3 })
    expect(await stored(assessmentId)).toMatchObject([
      { version: 1 },
      { version: 2, changeDescription: 'Mijlpaal', contentHash: hashOf({ '0.1': answer('een') }) },
      { version: 3, closedAt: null, contentHash: null },
    ])
  })

  it('that reaches the row after a save closes the version with the content of that save', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const revision = await revisionOf(assessmentId)
    const headers = { sam: await headersFor(sam), noor: await headersFor(noor) }

    const { pending } = await withRowLock(assessmentId, async () => {
      const first = app.inject({
        method: 'PUT',
        url: `/api/v1/assessments/${assessmentId}`,
        headers: headers.sam,
        payload: { state: makeState({ '0.1': answer('twee') }), expectedVersion: revision },
      }).then(res => res)
      await waitingForTheRow(1)
      const second = app.inject({
        method: 'PATCH',
        url: `/api/v1/assessments/${assessmentId}/versions/2`,
        headers: headers.noor,
        payload: { changeDescription: 'Mijlpaal' },
      }).then(res => res)
      await waitingForTheRow(2)
      return { pending: [first, second] }
    })
    const [saved, described] = await Promise.all(pending)

    // Without the row lock of the description the two wait for each other,
    // and the database ends one of them.
    expect([saved.statusCode, described.statusCode]).toEqual([200, 200])
    // The save went into the running version, and the description closed it after.
    expect(saved.json()).toMatchObject({ latestVersion: 2 })
    expect(described.json()).toMatchObject({ version: 2, contentHash: hashOf({ '0.1': answer('twee') }) })
    expect(await stored(assessmentId)).toMatchObject([
      { version: 1 },
      { version: 2, changeDescription: 'Mijlpaal', contentHash: hashOf({ '0.1': answer('twee') }) },
    ])
  })

  it('answers 404 for a version that does not exist', async () => {
    const { sam, assessmentId } = await team()

    const res = await describeVersion(sam, assessmentId, 9, 'Mijlpaal')

    expect(res.statusCode).toBe(404)
    expect(res.headers['content-type']).toContain('application/problem+json')
  })
})

describe('a closed version', () => {
  it('takes no more saves, also within the time limits and without a description', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await db
      .update(assessmentVersions)
      .set({ closedAt: sql`now()`, contentHash: hashOf({ '0.1': answer('een') }) })
      .where(eq(assessmentVersions.version, 2))

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 3 })
    expect((await storedVersion(assessmentId, 2)).contentHash).toBe(hashOf({ '0.1': answer('een') }))
  })
})

describe('a recorded closing', () => {
  it('is not written a second time, whoever asks', async () => {
    const { assessmentId } = await team({ '0.1': answer('begin') })
    const [first] = await db.select().from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, assessmentId))

    const other = { metadata: { urn: 'urn:nl:dpia:3.1' }, answers: { '0.1': answer('iets anders') } }
    const again = await db.transaction(tx => recordClosing(tx, first.id, other))

    expect(again).toBeUndefined()
    expect(await storedVersion(assessmentId, 1)).toMatchObject({ closedAt: first.closedAt, contentHash: hashOf({ '0.1': answer('begin') }), contentUrn: URN })
  })
})

describe('rows from before closing was recorded', () => {
  // A history as it stands in production today: gaps in the numbers, no
  // closing and no hash on any row.
  async function oldHistory() {
    const sam = await createUser({ displayName: 'Sam van der Berg' })
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const content = { '0.1': answer('staat er al') }
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState(content) })
    await db.insert(assessmentVersions).values([1, 41, 42, 67].map(version => ({
      assessmentInstanceId: assessment.id,
      version,
      createdBy: sam.id,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    })))
    await db.update(assessmentInstances).set({ currentVersion: 67 }).where(eq(assessmentInstances.id, assessment.id))
    return { sam, assessmentId: assessment.id, content }
  }

  it('gives the version that is the newest a hash when its closing is recorded, and leaves the older ones empty', async () => {
    const { sam, assessmentId, content } = await oldHistory()

    expect(await save(sam, assessmentId, { '0.1': answer('nieuw') })).toMatchObject({ latestVersion: 68 })

    const versions = await stored(assessmentId)
    expect(versions.map(v => [v.version, v.contentHash])).toEqual([
      [1, null], [41, null], [42, null], [67, hashOf(content)], [68, null],
    ])
    expect(versions.map(v => v.closedAt !== null)).toEqual([false, false, false, true, false])
  })

  // A row nobody saved since the v2 format holds its answers under the name
  // of the form. The first save after it rewrites the row in the shape of today.
  it('gives a version over a state from before the v2 format the hash of its answers', async () => {
    const sam = await createUser({ displayName: 'Sam van der Berg' })
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const content = { '0.1': answer('van voor v2') }
    const assessment = await createAssessment(project.id, sam.id, {
      cachedState: {
        metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN, activeNamespace: 'dpia' },
        answers: { dpia: content },
        taskState: { dpia: { completedRootTaskIds: [] } },
      },
    })
    await db.insert(assessmentVersions).values({
      assessmentInstanceId: assessment.id,
      version: 1,
      createdBy: sam.id,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    })

    expect(await save(sam, assessment.id, { '0.1': answer('nieuw') })).toMatchObject({ latestVersion: 2 })

    expect(hashOf(content)).not.toBe(EMPTY_CONTENT_HASH)
    expect(await stored(assessment.id)).toMatchObject([
      { version: 1, contentHash: hashOf(content) },
      { version: 2, closedAt: null, contentHash: null },
    ])
  })

  it('sets a description on a version that was superseded long ago without giving it a hash', async () => {
    const { sam, assessmentId } = await oldHistory()

    const res = await describeVersion(sam, assessmentId, 41, 'Naar de FG gestuurd')

    expect(res.statusCode).toBe(200)
    expect(await storedVersion(assessmentId, 41)).toMatchObject({ changeDescription: 'Naar de FG gestuurd', closedAt: null, contentHash: null })
  })

  it('closes the newest of them when a description is added to it', async () => {
    const { sam, assessmentId, content } = await oldHistory()

    await describeVersion(sam, assessmentId, 67, 'Vastgesteld')

    expect((await storedVersion(assessmentId, 67)).contentHash).toBe(hashOf(content))
  })
})

// During a rolling deploy a pod of the previous release serves next to the new
// one for a short while. It knows nothing of closed_at and content_hash. What
// it writes is done here in SQL, as that release does it.
describe('next to a pod of the previous release', () => {
  // A consolidated save of the previous release: the latest version takes the
  // edits, moves up to the bumped revision and the stored state is replaced.
  async function oldPodSavesIntoLatest(assessmentId: string, user: SeededUser, answers: Record<string, unknown>) {
    const [instance] = await db
      .update(assessmentInstances)
      .set({ currentVersion: sql`${assessmentInstances.currentVersion} + 1`, cachedState: makeState(answers) })
      .where(eq(assessmentInstances.id, assessmentId))
      .returning({ currentVersion: assessmentInstances.currentVersion })
    const [latest] = await db
      .select({ id: assessmentVersions.id })
      .from(assessmentVersions)
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
      .orderBy(desc(assessmentVersions.version))
      .limit(1)
    await db
      .update(assessmentVersions)
      .set({ version: instance.currentVersion, updatedAt: new Date() })
      .where(eq(assessmentVersions.id, latest.id))
    await db.insert(assessmentEdits).values(Object.entries(answers).map(([key, value]) => ({
      assessmentVersionId: latest.id,
      fieldId: `${URN}?=task_id=${key}`,
      editType: 'answer_change',
      oldValue: null,
      newValue: value,
      editedBy: user.id,
    })))
    return instance.currentVersion
  }

  // A save of the previous release that starts a version: the row takes the
  // bumped revision as its number, and nothing is closed.
  async function oldPodOpensVersion(assessmentId: string, user: SeededUser, answers: Record<string, unknown>) {
    const [instance] = await db
      .update(assessmentInstances)
      .set({ currentVersion: sql`${assessmentInstances.currentVersion} + 1`, cachedState: makeState(answers) })
      .where(eq(assessmentInstances.id, assessmentId))
      .returning({ currentVersion: assessmentInstances.currentVersion })
    await db.insert(assessmentVersions).values({
      assessmentInstanceId: assessmentId,
      version: instance.currentVersion,
      createdBy: user.id,
    })
    return instance.currentVersion
  }

  it('keeps the recorded closing when the old pod writes into a closed version, and never joins that version again', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await describeVersion(sam, assessmentId, 2, 'Mijlpaal')
    await describeVersion(sam, assessmentId, 2, '')
    const closed = await storedVersion(assessmentId, 2)

    // The old pod sees a recent version without description and writes into it.
    const moved = await oldPodSavesIntoLatest(assessmentId, sam, { '0.1': answer('twee') })

    expect(await storedVersion(assessmentId, moved)).toMatchObject({ closedAt: closed.closedAt, contentHash: closed.contentHash })
    expect(await save(sam, assessmentId, { '0.1': answer('drie') })).toMatchObject({ latestVersion: moved + 1 })
    expect((await storedVersion(assessmentId, moved)).contentHash).toBe(hashOf({ '0.1': answer('een') }))
  })

  it('leaves a version the old pod superseded without a hash, and closes the one the old pod opened', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const opened = await oldPodOpensVersion(assessmentId, sam, { '0.1': answer('twee') })
    await rewindVersion(assessmentId, opened, PAST_THE_LIMIT)
    expect(await save(sam, assessmentId, { '0.1': answer('drie') })).toMatchObject({ latestVersion: opened + 1 })

    expect(await storedVersion(assessmentId, 2)).toMatchObject({ closedAt: null, contentHash: null })
    expect((await storedVersion(assessmentId, opened)).contentHash).toBe(hashOf({ '0.1': answer('twee') }))
  })

  it('still closes a version that got its description from the old pod, at the next save', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await db.update(assessmentVersions).set({ changeDescription: 'Mijlpaal' }).where(eq(assessmentVersions.version, 2))

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 3 })

    expect((await storedVersion(assessmentId, 2)).contentHash).toBe(hashOf({ '0.1': answer('een') }))
  })
})

describe('what the API gives with a version', () => {
  it('names the closing and the hash in the list and with a single version', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, PAST_THE_LIMIT)
    await save(sam, assessmentId, { '0.1': answer('twee') })
    const headers = await headersFor(sam)

    const list = (await app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions`, headers })).json()
    expect(list.map((v: { version: number; contentHash: string | null }) => [v.version, v.contentHash])).toEqual([
      [3, null], [2, hashOf({ '0.1': answer('een') })], [1, hashOf({})],
    ])
    expect(list[0].closedAt).toBeNull()
    expect(list[1].closedAt).toEqual(expect.any(String))

    const single = (await app.inject({ method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions/2`, headers })).json()
    expect(single).toMatchObject({ version: 2, contentHash: hashOf({ '0.1': answer('een') }), closedAt: list[1].closedAt })
  })
})
