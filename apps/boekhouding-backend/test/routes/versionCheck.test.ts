// A version viewed with its state is rebuilt from the edit rows. Its hash was
// taken from the stored state when it closed. The two are compared on every
// rebuild, and a difference is reported instead of hidden.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { and, desc, eq, sql } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { clearRebuildCache } from '../../src/utils/rebuildStateCache.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { serverHas } from '../helpers/questionnaires.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, createAssessment, rewindVersion, type SeededUser } from '../helpers/fixtures.js'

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

const PAST_THE_LIMIT = { opened: 16, lastSaved: 16 }
const DIFFERENCE_LOGGED = 'Rebuilt version does not match its content hash'

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

// The app makes a new assessment without a state, an import brings one along.
async function newAssessment(state?: unknown) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', ...(state ? { state } : {}) },
  })
  expect(res.statusCode).toBe(201)
  return { sam, assessmentId: res.json().id as string }
}

async function save(user: SeededUser, assessmentId: string, state: unknown, extra: Record<string, unknown> = {}) {
  const [{ currentVersion }] = await db
    .select({ currentVersion: assessmentInstances.currentVersion })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  const res = await app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state, expectedVersion: currentVersion, ...extra },
  })
  expect(res.statusCode).toBe(200)
  return res.json()
}

// Lets the latest version pass its time limit and opens the next one, which
// records the closing of that version.
async function closeLatestBySavingOn(user: SeededUser, assessmentId: string, state: unknown, extra: Record<string, unknown> = {}) {
  const [latest] = await db
    .select({ version: assessmentVersions.version })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(desc(assessmentVersions.version))
    .limit(1)
  await rewindVersion(assessmentId, latest.version, PAST_THE_LIMIT)
  await save(user, assessmentId, state, extra)
  return latest.version
}

async function view(user: SeededUser, assessmentId: string, version: number, query = '?includeState=true') {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}/versions/${version}${query}`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json() as { version: number; contentHash: string | null; stateMatchesHash?: boolean | null; state?: { answers: Record<string, unknown> } }
}

async function storedClosing(assessmentId: string, version: number) {
  const [row] = await db
    .select({ contentHash: assessmentVersions.contentHash, contentUrn: assessmentVersions.contentUrn })
    .from(assessmentVersions)
    .where(and(eq(assessmentVersions.assessmentInstanceId, assessmentId), eq(assessmentVersions.version, version)))
  return row
}

async function editsOf(assessmentId: string, version: number) {
  const rows = await db
    .select({ id: assessmentEdits.id })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(and(eq(assessmentVersions.assessmentInstanceId, assessmentId), eq(assessmentVersions.version, version)))
  return rows.length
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
})

describe('a rebuilt version that matches its hash', () => {
  it('says so, also when the state it was made from carried no URN', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een'), '0.2': answer('twee') }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('drie'), '0.2': answer('twee') }))

    const viewed = await view(sam, assessmentId, closed)

    expect(viewed.state!.answers).toEqual({ '0.1': answer('een'), '0.2': answer('twee') })
    expect(viewed).toMatchObject({ version: 2, stateMatchesHash: true })
    expect(viewed.contentHash).toBe(versionHash(makeState({ '0.1': answer('een'), '0.2': answer('twee') })))
  })

  it('holds for version 1 of an assessment that started empty', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))

    expect(await view(sam, assessmentId, 1)).toMatchObject({ stateMatchesHash: true })
  })

  it('holds for version 1 of an import, which carries its own URN', async () => {
    const { sam, assessmentId } = await newAssessment(makeState({ '0.1': answer('Uit een bestand') }, 'urn:nl:dpia:2.0'))

    expect(await view(sam, assessmentId, 1)).toMatchObject({ stateMatchesHash: true })
  })

  it('follows the URN of the saves when it differs from the one the assessment started with', async () => {
    const { sam, assessmentId } = await newAssessment(makeState({ '0.1': answer('Uit een bestand') }, 'urn:nl:dpia:2.0'))
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))

    expect(await view(sam, assessmentId, closed)).toMatchObject({ stateMatchesHash: true })
    expect(await view(sam, assessmentId, 1)).toMatchObject({ stateMatchesHash: true })
  })

  // The app sends the URN of the definition it runs. After a newer definition
  // a save can carry another URN while no answer changed, so no edit names it.
  it('holds when the URN changed without an edit', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    serverHas('urn:nl:dpia:3.1')
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'), { newVersion: true })

    const viewed = await view(sam, assessmentId, closed)

    expect(viewed.contentHash).toBe(versionHash(makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1')))
    expect(viewed.stateMatchesHash).toBe(true)
  })

  it('holds when the URN changed without an edit and the assessment has moved to a newer one since', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    serverHas('urn:nl:dpia:3.1')
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'), { newVersion: true })
    await save(sam, assessmentId, makeState({ '0.1': answer('twee') }, 'urn:nl:dpia:3.1'))
    serverHas('urn:nl:dpia:3.2')
    await save(sam, assessmentId, makeState({ '0.1': answer('drie') }, 'urn:nl:dpia:3.2'))

    expect(await view(sam, assessmentId, closed)).toMatchObject({ stateMatchesHash: true })
  })

  // No edit ever names the URN the version closed under: the save that brought
  // it changed no answer, and the next save brings another URN.
  it('holds when the URN changed without an edit and the next save brings another URN', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    serverHas('urn:nl:dpia:3.1')
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'))
    serverHas('urn:nl:dpia:3.2')
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('een'), '0.2': answer('twee') }, 'urn:nl:dpia:3.2'))

    expect(await storedClosing(assessmentId, closed)).toEqual({
      contentHash: versionHash(makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1')),
      contentUrn: 'urn:nl:dpia:3.1',
    })
    expect(await view(sam, assessmentId, closed, '?checkState=true')).toMatchObject({ version: 2, stateMatchesHash: true })
  })

  it('holds for a version that a save under another URN opened', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    serverHas('urn:nl:dpia:3.1')
    expect(await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'))).toBe(2)
    serverHas('urn:nl:dpia:3.2')
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('een'), '0.2': answer('twee') }, 'urn:nl:dpia:3.2'))

    expect(closed).toBe(3)
    expect(await editsOf(assessmentId, closed)).toBe(1)
    expect(await storedClosing(assessmentId, 2)).toMatchObject({ contentUrn: URN })
    expect(await storedClosing(assessmentId, closed)).toMatchObject({ contentUrn: 'urn:nl:dpia:3.1' })
    expect(await view(sam, assessmentId, 2, '?checkState=true')).toMatchObject({ stateMatchesHash: true })
    expect(await view(sam, assessmentId, closed, '?checkState=true')).toMatchObject({ version: 3, stateMatchesHash: true })
  })

  // A stored state names no URN when the assessment was made before the
  // format asked for one and was not saved in since. The save that brings the
  // first URN closes that version.
  it('holds for a version that closed before the stored state named a URN', async () => {
    const withoutUrn = { metadata: { createdAt: '2025-01-01T00:00:00Z' }, answers: { '0.1': answer('oud') } }
    const sam = await createUser({ displayName: 'Sam van der Berg' })
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const { id: assessmentId } = await createAssessment(project.id, sam.id, { cachedState: withoutUrn })
    const [first] = await db
      .insert(assessmentVersions)
      .values({ assessmentInstanceId: assessmentId, version: 1, createdBy: sam.id })
      .returning()
    await db.insert(assessmentEdits).values({
      assessmentVersionId: first.id,
      fieldId: `${URN}?=task_id=0.1`,
      editType: 'answer_change',
      oldValue: null,
      newValue: answer('oud'),
      editedBy: sam.id,
    })

    expect(await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('nieuw') }))).toBe(1)

    expect(await storedClosing(assessmentId, 1)).toEqual({ contentHash: versionHash(withoutUrn), contentUrn: null })
    expect(await view(sam, assessmentId, 1, '?checkState=true')).toMatchObject({ version: 1, stateMatchesHash: true })
  })

  it('is not found under another URN than the version closed under', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))
    await db
      .update(assessmentVersions)
      .set({ contentHash: versionHash(makeState({ '0.1': answer('een') }, 'urn:nl:dpia:9.9')) })
      .where(eq(assessmentVersions.version, closed))

    expect(await view(sam, assessmentId, closed)).toMatchObject({ stateMatchesHash: false })
  })

  it('holds when the rebuild keeps an answer of a first row under a key of its own', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '2.1': [{ _index: 0, '2.1.1': answer('E-mail') }] }))
    await save(sam, assessmentId, makeState({ '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '2.1': [{ _index: 0, '2.1.1': answer('Adres') }] }))

    const viewed = await view(sam, assessmentId, closed)

    expect(viewed.state!.answers).toEqual({ '2.1.1[0]': answer('E-mailadres') })
    expect(viewed.stateMatchesHash).toBe(true)
  })
})

// A row nobody saved since the v2 format holds its answers under the name of
// the form and its completed sections in `taskState`. The hash and the rebuild
// read that shape the same way.
describe('a state from before the v2 format', () => {
  it('matches the hash its version closed with, also once a save has rewritten the row in the shape of today', async () => {
    const answers = { '0.1': answer('van voor v2'), '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] }
    const wrapped = {
      metadata: { createdAt: '2025-01-01T00:00:00Z', urn: URN, activeNamespace: 'dpia' },
      answers: { dpia: answers },
      taskState: { dpia: { completedRootTaskIds: ['0'] } },
    }
    const today = {
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { createdAt: '2025-01-01T00:00:00Z', urn: URN, completedTasks: ['0'] },
      answers,
    }
    const sam = await createUser({ displayName: 'Sam van der Berg' })
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const { id: assessmentId } = await createAssessment(project.id, sam.id, { cachedState: wrapped })
    const [first] = await db
      .insert(assessmentVersions)
      .values({ assessmentInstanceId: assessmentId, version: 1, createdBy: sam.id })
      .returning()
    await db.insert(assessmentEdits).values({
      assessmentVersionId: first.id,
      fieldId: '__initial__',
      editType: 'initial_state',
      oldValue: null,
      newValue: wrapped,
      editedBy: sam.id,
    })
    const next = { ...today, answers: { ...answers, '0.1': answer('nieuw') } }

    const legacy = await closeLatestBySavingOn(sam, assessmentId, next)
    const rewritten = await closeLatestBySavingOn(sam, assessmentId, { ...next, answers: { ...answers, '0.1': answer('nog nieuwer') } })

    const viewed = await view(sam, assessmentId, legacy)
    expect(viewed).toMatchObject({ version: 1, contentHash: versionHash(today), stateMatchesHash: true })
    expect(viewed.state!.answers).toEqual(answers)
    expect(await view(sam, assessmentId, rewritten)).toMatchObject({ version: 2, contentHash: versionHash(next), stateMatchesHash: true })
  })
})

describe('a version without a hash', () => {
  it('has nothing to compare with while it runs', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))

    expect(await view(sam, assessmentId, 2)).toMatchObject({ contentHash: null, stateMatchesHash: null })
  })

  it('is not compared when the state is not asked for', async () => {
    const { sam, assessmentId } = await newAssessment()

    const viewed = await view(sam, assessmentId, 1, '')

    expect(viewed).not.toHaveProperty('stateMatchesHash')
    expect(viewed).not.toHaveProperty('state')
  })
})

// The version history asks for the outcome only. A state can be megabytes.
describe('the check without the state', () => {
  it('gives the outcome and leaves the state out', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))

    const viewed = await view(sam, assessmentId, closed, '?checkState=true')

    expect(viewed).toMatchObject({ version: 2, stateMatchesHash: true })
    expect(viewed.contentHash).toBe(versionHash(makeState({ '0.1': answer('een') })))
    expect(viewed).not.toHaveProperty('state')
  })

  it('reports and logs a difference the same way', async () => {
    const { sam, assessmentId } = await newAssessment()
    const info = vi.spyOn(app.log, 'info')
    const warn = vi.spyOn(app.log, 'warn')
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    await db
      .update(assessmentInstances)
      .set({ cachedState: makeState({ '0.1': answer('uit een oud tabblad') }) })
      .where(eq(assessmentInstances.id, assessmentId))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))

    const viewed = await view(sam, assessmentId, closed, '?checkState=true')

    expect(viewed.stateMatchesHash).toBe(false)
    expect(viewed).not.toHaveProperty('state')
    expect(info).toHaveBeenCalledWith({ assessmentId, version: closed }, DIFFERENCE_LOGGED)
    expect(warn).not.toHaveBeenCalledWith(expect.anything(), DIFFERENCE_LOGGED)
  })

  it('has nothing to compare for a version without a hash', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))

    const viewed = await view(sam, assessmentId, 2, '?checkState=true')

    expect(viewed).toMatchObject({ contentHash: null, stateMatchesHash: null })
    expect(viewed).not.toHaveProperty('state')
  })

  it('comes along with the state when both are asked for', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))

    const viewed = await view(sam, assessmentId, closed, '?includeState=true&checkState=true')

    expect(viewed.stateMatchesHash).toBe(true)
    expect(viewed.state!.answers).toEqual({ '0.1': answer('een') })
  })
})

describe('a rebuilt version that differs from its hash', () => {
  // Data from before a first answer in a new group was recorded: that save
  // wrote no edit row. It replaced the stored state and left the revision
  // alone. The stored state has the answer, the rebuild does not.
  it('is reported for a first answer in a new group that the edit rows never got', async () => {
    const { sam, assessmentId } = await newAssessment()
    const info = vi.spyOn(app.log, 'info')
    const lost = { _index: 0, '2.1.1': answer('vertrouwelijk antwoord') }

    await db
      .update(assessmentInstances)
      .set({ cachedState: makeState({ '2.1': [lost] }) })
      .where(eq(assessmentInstances.id, assessmentId))
    await save(sam, assessmentId, makeState({ '2.1': [lost], '0.1': answer('een') }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '2.1': [lost], '0.1': answer('twee') }))

    const viewed = await view(sam, assessmentId, closed)

    expect(viewed.state!.answers).toEqual({ '0.1': answer('een') })
    expect(viewed.contentHash).toBe(versionHash(makeState({ '2.1': [lost], '0.1': answer('een') })))
    expect(viewed.stateMatchesHash).toBe(false)
    // The line names the assessment and the version, and no content.
    expect(info.mock.calls.filter(call => call[1] === DIFFERENCE_LOGGED)).toEqual([
      [{ assessmentId, version: closed }, DIFFERENCE_LOGGED],
    ])
  })

  // Data from before a stale save without changes was refused: an old tab
  // could put its older state back without an edit row.
  it('is reported, not thrown, when the stored state was replaced outside the edit rows', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    await db
      .update(assessmentInstances)
      .set({ cachedState: makeState({ '0.1': answer('uit een oud tabblad') }) })
      .where(eq(assessmentInstances.id, assessmentId))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))

    expect(await view(sam, assessmentId, closed)).toMatchObject({ stateMatchesHash: false })
  })

  it('is reported when a pod of the previous release wrote into the version after it closed', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))
    const [{ id }] = await db.select({ id: assessmentVersions.id }).from(assessmentVersions).where(eq(assessmentVersions.version, closed))
    await db.insert(assessmentEdits).values({
      assessmentVersionId: id,
      fieldId: `${URN}?=task_id=0.9`,
      editType: 'answer_change',
      oldValue: null,
      newValue: answer('na het afsluiten'),
      editedBy: sam.id,
      editedAt: sql`now() + interval '1 second'`,
    })

    expect(await view(sam, assessmentId, closed)).toMatchObject({ stateMatchesHash: false })
  })

  it('leaves the stored hash as it is', async () => {
    const { sam, assessmentId } = await newAssessment()
    await save(sam, assessmentId, makeState({ '0.1': answer('een') }))
    await db
      .update(assessmentInstances)
      .set({ cachedState: makeState({ '0.1': answer('anders') }) })
      .where(eq(assessmentInstances.id, assessmentId))
    const closed = await closeLatestBySavingOn(sam, assessmentId, makeState({ '0.1': answer('twee') }))

    const first = await view(sam, assessmentId, closed)
    const second = await view(sam, assessmentId, closed)

    expect(second.contentHash).toBe(first.contentHash)
    expect(second.contentHash).toBe(versionHash(makeState({ '0.1': answer('anders') })))
    expect(second.stateMatchesHash).toBe(false)
  })
})
