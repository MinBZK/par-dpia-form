// A tab that exports sends the state it is about to write with the close call.
// The server says whether that state has the content it holds, and names a
// version only when it has: the tab's own bookkeeping decides nothing.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { asc, eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { stateUrn, versionHash } from '../../src/utils/versionHash.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import {
  createUser, createProject, addMember, createAssessment, type SeededUser,
} from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

const answer = (value: string, lastEditedAt = '2026-01-01T00:00:00Z') => ({ value, lastEditedAt })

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

// Sam owns the project, Noor edits and Vera only reads.
async function team(initialAnswers?: Record<string, unknown>) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const noor = await createUser({ displayName: 'Noor de Vries' })
  const vera = await createUser({ displayName: 'Vera Smit' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  await addMember(project.id, noor.id, 'editor')
  await addMember(project.id, vera.id, 'viewer')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: makeState(initialAnswers) },
  })
  expect(res.statusCode).toBe(201)
  return { sam, noor, vera, project, assessmentId: res.json().id as string }
}

async function instance(assessmentId: string) {
  const [row] = await db
    .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  return row
}

// Saves with the revision the server holds, so a test reads as a row of saves.
async function save(user: SeededUser, assessmentId: string, answers: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state: makeState(answers), expectedVersion: (await instance(assessmentId)).currentVersion, ...extra },
  })
  expect(res.statusCode).toBe(200)
  return res.json()
}

async function closeRequest(user: SeededUser, assessmentId: string, payload?: unknown) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/assessments/${assessmentId}/versions/_close`,
    headers: await headersFor(user),
    ...(payload !== undefined && { payload: payload as object }),
  })
}

async function closeWith(user: SeededUser, assessmentId: string, state: unknown) {
  const res = await closeRequest(user, assessmentId, { state })
  expect(res.statusCode).toBe(200)
  return res.json()
}

// The version rows as they are stored, oldest first.
async function versions(assessmentId: string) {
  return db
    .select({
      version: assessmentVersions.version,
      closedAt: assessmentVersions.closedAt,
      contentHash: assessmentVersions.contentHash,
    })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version))
}

// Everything a close call could have written to.
async function stored(assessmentId: string) {
  return {
    instance: await db.select().from(assessmentInstances).where(eq(assessmentInstances.id, assessmentId)),
    versions: await db.select().from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, assessmentId)).orderBy(asc(assessmentVersions.version)),
    edits: await db.select().from(assessmentEdits).orderBy(asc(assessmentEdits.editedAt), asc(assessmentEdits.id)),
  }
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

describe('a close call without a state', () => {
  // A tab that was open before this release sends no body.
  it('closes as before and says that no state came with it', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const res = await closeRequest(sam, assessmentId)

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({
      version: 2,
      contentHash: versionHash(makeState({ '0.1': answer('een') })),
      closedAt: expect.any(String),
      urn: URN,
      currentVersion: 2,
      stateMatches: null,
    })
    expect((await versions(assessmentId))[1].closedAt).not.toBeNull()
  })

  it('does the same for a body without a state', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const res = await closeRequest(sam, assessmentId, {})

    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ version: 2, stateMatches: null })
    expect((await versions(assessmentId))[1].closedAt).not.toBeNull()
  })

  // Over a socket, as a browser sends it: a POST of length zero that names no
  // content type. With a state it is the request of the frontend of now.
  it('takes both requests as a browser sends them', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const url = `${await app.listen({ port: 0, host: '127.0.0.1' })}/api/v1/assessments/${assessmentId}/versions/_close`

    const withState = await fetch(url, {
      method: 'POST',
      headers: { ...await headersFor(sam), 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: makeState({ '0.1': answer('iets anders') }) }),
    })
    const withoutBody = await fetch(url, { method: 'POST', headers: await headersFor(sam) })

    expect(withState.status).toBe(200)
    expect(await withState.json()).toMatchObject({ version: null, stateMatches: false })
    expect(withoutBody.status).toBe(200)
    expect(await withoutBody.json()).toMatchObject({ version: 2, stateMatches: null })
  })

  it('says the same when there is no version to name', async () => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const legacy = await createAssessment(project.id, sam.id, { cachedState: makeState({ '0.1': answer('oud') }) })

    const res = await closeRequest(sam, legacy.id)

    expect(res.json()).toEqual({ version: null, contentHash: null, closedAt: null, urn: null, currentVersion: 1, stateMatches: null })
  })
})

describe('a close call with the state the tab is about to export', () => {
  it('closes the running version and names it when the state has the stored content', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const stamp = await closeWith(sam, assessmentId, makeState({ '0.1': answer('een') }))

    expect(stamp).toEqual({
      version: 2,
      contentHash: versionHash(makeState({ '0.1': answer('een') })),
      closedAt: expect.any(String),
      urn: URN,
      currentVersion: 2,
      stateMatches: true,
    })
    const [, second] = await versions(assessmentId)
    expect(second.closedAt?.toISOString()).toBe(stamp.closedAt)
    expect(second.contentHash).toBe(stamp.contentHash)
  })

  it('names a version that was closed before, and gives the same answer when asked again', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const state = makeState({ '0.1': answer('een') })

    const first = await closeWith(sam, assessmentId, state)
    const before = await stored(assessmentId)
    const second = await closeWith(noor, assessmentId, state)

    expect(second).toEqual(first)
    expect(await stored(assessmentId)).toEqual(before)
  })

  it('names version 1 for an assessment nobody saved in', async () => {
    const { sam, assessmentId } = await team({ '0.1': answer('uit een bestand') })

    const stamp = await closeWith(sam, assessmentId, makeState({ '0.1': answer('uit een bestand') }))

    expect(stamp).toMatchObject({ version: 1, currentVersion: 1, stateMatches: true })
  })

  it('closes nothing and names no version when the state has other content', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const before = await stored(assessmentId)

    const stamp = await closeWith(sam, assessmentId, makeState({ '0.1': answer('een'), '0.2': answer('nog niet opgeslagen') }))

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: URN, currentVersion: 2, stateMatches: false })
    expect(await stored(assessmentId)).toEqual(before)
    expect((await versions(assessmentId))[1]).toEqual({ version: 2, closedAt: null, contentHash: null })
  })

  it('leaves the version running after such a call: the next save still goes into it', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    await closeWith(sam, assessmentId, makeState({ '0.1': answer('iets anders') }))
    const saved = await save(sam, assessmentId, { '0.1': answer('twee') })

    expect(saved).toMatchObject({ currentVersion: 3, latestVersion: 2 })
    expect((await versions(assessmentId)).map(v => v.version)).toEqual([1, 2])
  })

  // The tab built its state, and a colleague's save landed before the call did.
  it('names no version for a state from before a save of a colleague, and gives the revision of that save', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const fromTheTab = makeState({ '0.1': answer('een') })
    await save(noor, assessmentId, { '0.1': answer('een'), '0.2': answer('van Noor') })

    const stamp = await closeWith(sam, assessmentId, fromTheTab)

    expect(stamp).toMatchObject({ version: null, contentHash: null, currentVersion: 3, stateMatches: false })
    expect((await versions(assessmentId))[1].closedAt).toBeNull()
  })

  it('names no version for a state that differs from a version closed before', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await closeWith(sam, assessmentId, makeState({ '0.1': answer('een') }))
    const before = await stored(assessmentId)

    const stamp = await closeWith(sam, assessmentId, makeState({ '0.1': answer('anders') }))

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: URN, currentVersion: 2, stateMatches: false })
    expect(await stored(assessmentId)).toEqual(before)
  })

  // The form names the new version of its questionnaire as soon as it is
  // opened. A reader cannot save, so the stored content keeps the old one.
  it('names the version for the same answers under another version of the questionnaire, for a reader too', async () => {
    const { sam, vera, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const stamp = await closeWith(vera, assessmentId, makeState({ '0.1': answer('een') }, 'urn:nl:dpia:3.1'))

    expect(stamp).toEqual({
      version: 2,
      contentHash: versionHash(makeState({ '0.1': answer('een') })),
      closedAt: expect.any(String),
      urn: URN,
      currentVersion: 2,
      stateMatches: true,
    })
    expect(stateUrn((await instance(assessmentId)).cachedState)).toBe(URN)
  })

  it.each([
    ['other answers under another version of the questionnaire', makeState({ '0.1': answer('twee') }, 'urn:nl:dpia:3.1')],
    ['the same answers under another questionnaire', makeState({ '0.1': answer('een') }, 'urn:nl:iama:3.0')],
  ])('names no version for %s, and gives the definition of the stored content', async (_, sent) => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const stamp = await closeWith(sam, assessmentId, sent)

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: URN, currentVersion: 2, stateMatches: false })
  })

  it('takes a state as the same content whatever its timestamps, and with or without an empty first row', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een'), '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': answer('rij') }] })

    const stamp = await closeWith(sam, assessmentId, {
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { createdAt: '2027-03-04T05:06:07Z', urn: URN },
      answers: { '0.1': answer('een', '2027-03-04T05:06:07Z'), '2.1': [{ _index: 1, '2.1.1': answer('rij', '2027-03-04T05:06:07Z') }] },
    })

    expect(stamp).toMatchObject({ version: 2, stateMatches: true })
  })

  it('counts a row without answers that is not the first one', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('rij') }] })

    const stamp = await closeWith(sam, assessmentId, makeState({ '2.1': [{ _index: 0, '2.1.1': answer('rij') }, { _index: 1 }] }))

    expect(stamp).toMatchObject({ version: null, stateMatches: false })
  })

  // A state reads as a save reads it: the keys the schema does not define go,
  // and of an answer held twice the copy in the row counts.
  it('reads the state as a save does', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('uit de rij') }] })

    const stamp = await closeWith(sam, assessmentId, {
      ...makeState({ '2.1': [{ _index: 0, '2.1.1': answer('uit de rij') }], '2.1.1[0]': answer('los ernaast') }),
      taskState: { completed: ['1'] },
      metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN, version: 7, versionHash: 'abc' },
    })

    expect(stamp).toMatchObject({ version: 2, stateMatches: true })
  })

  it('stores nothing of the state it is sent', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await closeRequest(sam, assessmentId)
    const before = await stored(assessmentId)

    await closeWith(sam, assessmentId, makeState({ '0.1': answer('een', '2027-01-01T00:00:00Z') }))
    await closeWith(sam, assessmentId, makeState({ '0.1': answer('vertrouwelijk en nergens opgeslagen') }))

    expect(await stored(assessmentId)).toEqual(before)
  })
})

describe('when no version holds the stored content', () => {
  it('says that the state has the stored content, and names no version', async () => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const legacy = await createAssessment(project.id, sam.id, { cachedState: makeState({ '0.1': answer('oud') }) })

    const stamp = await closeWith(sam, legacy.id, makeState({ '0.1': answer('oud') }))

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: null, currentVersion: 1, stateMatches: true })
  })

  it('says that the state differs, with the definition of the stored content', async () => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const legacy = await createAssessment(project.id, sam.id, { cachedState: makeState({ '0.1': answer('oud') }) })

    const stamp = await closeWith(sam, legacy.id, makeState({ '0.1': answer('nieuw') }))

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: URN, currentVersion: 1, stateMatches: false })
  })

  // A pod of the previous release writes a save into a version whatever its
  // closed_at says. The line in the log does not depend on what the tab sent.
  it.each([
    ['the stored content', 'van de oude pod', true, null],
    ['other content', 'van het tabblad', false, URN],
  ])('names none after a save by a pod of the previous release, for a state with %s', async (_, sent, stateMatches, urn) => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await closeRequest(sam, assessmentId)
    await db
      .update(assessmentInstances)
      .set({ cachedState: makeState({ '0.1': answer('van de oude pod') }), currentVersion: 3 })
      .where(eq(assessmentInstances.id, assessmentId))
    const warn = vi.spyOn(app.log, 'warn')

    const stamp = await closeWith(sam, assessmentId, makeState({ '0.1': answer(sent) }))

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn, currentVersion: 3, stateMatches })
    expect(warn).toHaveBeenCalledWith({ assessmentId, version: 2 }, 'Stored state does not match the hash of its closed version')
  })
})

// The page that makes an assessment sends no state. Until an assessment began
// with the URN of its type, what was stored then was an empty object.
describe('a stored state that names no definition', () => {
  const EMPTY = {}
  const WITHOUT_URN = { metadata: { createdAt: '2025-01-01T00:00:00Z' }, answers: { '0.1': answer('oud') } }

  async function madeBefore(cachedState: unknown, closed: boolean) {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const { id: assessmentId } = await createAssessment(project.id, sam.id, { cachedState })
    const [first] = await db
      .insert(assessmentVersions)
      .values({
        assessmentInstanceId: assessmentId,
        version: 1,
        createdBy: sam.id,
        ...(closed && { closedAt: new Date('2026-01-01T00:00:00Z'), contentHash: versionHash(cachedState) }),
      })
      .returning()
    await db.insert(assessmentEdits).values({
      assessmentVersionId: first.id,
      fieldId: '__initial__',
      editType: 'initial_state',
      oldValue: null,
      newValue: cachedState,
      editedBy: sam.id,
    })
    return { sam, assessmentId }
  }

  it('is not what an assessment made without a state holds now: its version 1 is named, with the definition', async () => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const made = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/assessments`,
      headers: await headersFor(sam),
      payload: { assessmentType: 'dpia' },
    })

    const stamp = await closeWith(sam, made.json().id, makeState())

    expect(stamp).toMatchObject({ version: 1, contentHash: versionHash(makeState()), urn: URN, currentVersion: 1, stateMatches: true })
  })

  it.each([
    ['still runs', false],
    ['was closed when the assessment was made', true],
  ])('has the content of a form nobody filled in: version 1 is named when it %s', async (_, closed) => {
    const { sam, assessmentId } = await madeBefore(EMPTY, closed)

    const stamp = await closeWith(sam, assessmentId, makeState())

    // The hash is the one of the stored content, which names no definition.
    expect(stamp).toEqual({ version: 1, contentHash: versionHash(EMPTY), closedAt: expect.any(String), urn: null, currentVersion: 1, stateMatches: true })
    expect(await versions(assessmentId)).toMatchObject([{ version: 1, contentHash: versionHash(EMPTY) }])
  })

  it('has the content of a state with the same answers that names one', async () => {
    const { sam, assessmentId } = await madeBefore(WITHOUT_URN, false)

    const stamp = await closeWith(sam, assessmentId, makeState({ '0.1': answer('oud') }))

    expect(stamp).toMatchObject({ version: 1, contentHash: versionHash(WITHOUT_URN), urn: null, stateMatches: true })
    expect(stamp.contentHash).not.toBe(versionHash(makeState({ '0.1': answer('oud') })))
  })

  it('differs from a state with other answers: nothing is closed and no version is named', async () => {
    const { sam, assessmentId } = await madeBefore(WITHOUT_URN, false)

    const stamp = await closeWith(sam, assessmentId, makeState({ '0.1': answer('nieuw') }))

    expect(stamp).toEqual({ version: null, contentHash: null, closedAt: null, urn: null, currentVersion: 1, stateMatches: false })
    expect(await versions(assessmentId)).toEqual([{ version: 1, closedAt: null, contentHash: null }])
  })

  it('leaves its closed version the one that holds the content once a save has brought the definition', async () => {
    const { sam, assessmentId } = await madeBefore(EMPTY, true)
    const warn = vi.spyOn(app.log, 'warn')

    // The form as it opens, saved without an answer in it.
    expect(await save(sam, assessmentId, {})).toMatchObject({ currentVersion: 1 })
    const stamp = await closeWith(sam, assessmentId, makeState())

    expect((await instance(assessmentId)).cachedState).toMatchObject({ metadata: { urn: URN } })
    expect(stamp).toEqual({ version: 1, contentHash: versionHash(EMPTY), closedAt: '2026-01-01T00:00:00.000Z', urn: null, currentVersion: 1, stateMatches: true })
    expect(await versions(assessmentId)).toHaveLength(1)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('who may send a state', () => {
  it('is every member who may read: a reader gets the version named', async () => {
    const { sam, vera, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const stamp = await closeWith(vera, assessmentId, makeState({ '0.1': answer('een') }))

    expect(stamp).toMatchObject({ version: 2, stateMatches: true })
    expect((await versions(assessmentId))[1].closedAt).not.toBeNull()
  })

  it('is nobody from outside the project', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const outsider = await createUser()

    const res = await closeRequest(outsider, assessmentId, { state: makeState({ '0.1': answer('een') }) })

    expect(res.statusCode).toBe(403)
    expect((await versions(assessmentId))[1].closedAt).toBeNull()
  })
})

describe('a state that cannot be read', () => {
  it.each([
    ['without the definition it was made with', { $schema: OUTPUT_SCHEMA_URL, metadata: { createdAt: '2026-01-01T00:00:00Z' }, answers: {} }],
    ['with two rows of one number', makeState({ '2.1': [{ _index: 1 }, { _index: 1 }] })],
    ['with a key that is no answer key', makeState({ __proto__key: answer('x') })],
  ])('is refused %s, in the format of a problem, and closes nothing', async (_, state) => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    const warn = vi.spyOn(app.log, 'warn')

    const res = await closeRequest(sam, assessmentId, { state })

    expect(res.statusCode).toBe(400)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json()).toEqual({
      type: 'https://httpproblems.com/http-status/400',
      title: 'Ongeldig verzoek',
      status: 400,
      detail: 'Assessmentgegevens voldoen niet aan het verwachte formaat.',
      instance: `/api/v1/assessments/${assessmentId}/versions/_close`,
    })
    expect(warn).toHaveBeenCalledWith({ errors: expect.any(String) }, 'Assessment state rejected: schema validation failed')
    expect((await versions(assessmentId))[1].closedAt).toBeNull()
  })

  it.each([
    ['a text', 'tekst'],
    ['a list', [makeState()]],
    ['null', null],
  ])('is refused when it is %s, before the handler runs', async (_, state) => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const res = await closeRequest(sam, assessmentId, { state })

    expect(res.statusCode).toBe(400)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json().detail).toBe("Ongeldige verzoekgegevens: veld 'state' is ongeldig")
    expect((await versions(assessmentId))[1].closedAt).toBeNull()
  })

  // Fastify drops what the body schema does not name. It does not refuse it.
  it('reads nothing but the state from the body', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const res = await closeRequest(sam, assessmentId, {
      state: makeState({ '0.1': answer('een') }),
      expectedVersion: 99,
      newVersion: true,
      changeDescription: 'hoort hier niet',
    })

    expect(res.json()).toMatchObject({ version: 2, currentVersion: 2, stateMatches: true })
    expect(await versions(assessmentId)).toHaveLength(2)
  })
})

describe('the size of a state', () => {
  // Every other route stops at 64 kB. A state with pictures is far larger.
  it('may go above the limit of the other routes, as that of a save may', async () => {
    const { sam, assessmentId } = await team()
    const large = { '0.1': answer('x'.repeat(2 * 1024 * 1024)) }
    await save(sam, assessmentId, large)

    const stamp = await closeWith(sam, assessmentId, makeState(large))

    expect(stamp).toMatchObject({ version: 2, stateMatches: true })
  })
})
