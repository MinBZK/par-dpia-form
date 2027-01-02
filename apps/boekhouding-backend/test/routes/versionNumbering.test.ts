// A version gets its number once, when it is created: the highest existing
// number of the assessment plus one. The revision counter (currentVersion) keeps
// counting every content save and is only the optimistic lock.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { and, eq, sql } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { clearRebuildCache } from '../../src/utils/rebuildStateCache.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import {
  createUser, createProject, addMember, createAssessment, rewindVersion, type SeededUser,
} from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

function makeState(answers: Record<string, unknown> = {}) {
  return {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN },
    answers,
  }
}

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email })}` }
}

async function projectWith(owner: SeededUser, ...editors: SeededUser[]) {
  const project = await createProject(owner.id)
  await addMember(project.id, owner.id, 'owner')
  for (const editor of editors) await addMember(project.id, editor.id, 'editor')
  return project
}

// Creates the assessment the way the app does, so it starts with version 1.
async function createViaApi(owner: SeededUser, projectId: string, answers: Record<string, unknown> = {}) {
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/assessments`,
    headers: await headersFor(owner),
    payload: { assessmentType: 'dpia', state: makeState(answers) },
  })
  expect(res.statusCode).toBe(201)
  return res.json() as { id: string; currentVersion: number; latestVersion: number }
}

async function save(
  user: SeededUser,
  assessmentId: string,
  expectedVersion: number,
  answers: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state: makeState(answers), expectedVersion, ...extra },
  })
}

async function getAssessment(user: SeededUser, assessmentId: string) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json()
}

async function listVersions(user: SeededUser, assessmentId: string, query = '') {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}/versions${query}`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json() as Array<{ id: string; version: number; previousVersion: number | null }>
}

async function versionNumbers(user: SeededUser, assessmentId: string) {
  return (await listVersions(user, assessmentId)).map(v => v.version)
}

async function versionState(user: SeededUser, assessmentId: string, version: number) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}/versions/${version}?includeState=true`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json().state as { answers: Record<string, { value: string }> }
}

async function sync(user: SeededUser, assessmentId: string) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}/sync`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json()
}

// A history as the previous numbering left it: the given numbers, with the
// revision counter standing at the highest one.
async function seedHistory(
  assessmentId: string,
  rows: Array<{ version: number; createdBy: SeededUser; createdAt?: Date }>,
) {
  await db.insert(assessmentVersions).values(rows.map(row => ({
    assessmentInstanceId: assessmentId,
    version: row.version,
    createdBy: row.createdBy.id,
    ...(row.createdAt ? { createdAt: row.createdAt, updatedAt: row.createdAt } : {}),
  })))
  await db
    .update(assessmentInstances)
    .set({ currentVersion: Math.max(...rows.map(row => row.version)) })
    .where(eq(assessmentInstances.id, assessmentId))
}

const LONG_AGO = new Date('2026-01-01T00:00:00Z')

// Minutes that put a version past the idle limit, so the next save opens a new one.
const CLOSED = { opened: 16, lastSaved: 16 }

// What a pod of the previous release writes for a save that starts a new
// version: the row takes the bumped revision counter as its number.
async function oldPodNewVersion(assessmentId: string, user: SeededUser) {
  const [instance] = await db
    .update(assessmentInstances)
    .set({ currentVersion: sql`${assessmentInstances.currentVersion} + 1` })
    .where(eq(assessmentInstances.id, assessmentId))
    .returning({ currentVersion: assessmentInstances.currentVersion })
  await db.insert(assessmentVersions).values({
    assessmentInstanceId: assessmentId,
    version: instance.currentVersion,
    createdBy: user.id,
  })
  return instance.currentVersion
}

// What a pod of the previous release writes for a consolidated save: the latest
// row moves up to the bumped revision counter.
async function oldPodConsolidation(assessmentId: string, latestVersion: number) {
  const [instance] = await db
    .update(assessmentInstances)
    .set({ currentVersion: sql`${assessmentInstances.currentVersion} + 1` })
    .where(eq(assessmentInstances.id, assessmentId))
    .returning({ currentVersion: assessmentInstances.currentVersion })
  await db
    .update(assessmentVersions)
    .set({ version: instance.currentVersion, updatedAt: new Date() })
    .where(and(
      eq(assessmentVersions.assessmentInstanceId, assessmentId),
      eq(assessmentVersions.version, latestVersion),
    ))
  return instance.currentVersion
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
})

describe('version numbers', () => {
  it('numbers a new version one above the highest existing one, however far the revision counter ran ahead', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createViaApi(sam, project.id)

    // Three saves by Sam become one version. The revision counter counts all three.
    let revision = assessment.currentVersion
    for (const text of ['een', 'twee', 'drie']) {
      const res = await save(sam, assessment.id, revision, { '0.1': answer(text) })
      expect(res.statusCode).toBe(200)
      revision = res.json().currentVersion
    }
    expect(revision).toBe(4)
    expect(await versionNumbers(sam, assessment.id)).toEqual([2, 1])

    await rewindVersion(assessment.id, 2, CLOSED)
    const byNoor = await save(noor, assessment.id, revision, { '0.1': answer('drie'), '0.2': answer('Noor') })
    expect(byNoor.statusCode).toBe(200)
    expect(byNoor.json().currentVersion).toBe(5)
    expect(byNoor.json().latestVersion).toBe(3)
    expect(await versionNumbers(sam, assessment.id)).toEqual([3, 2, 1])
  })

  it('numbers a forced version one above the highest existing one, not one above the revision counter', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createViaApi(sam, project.id)

    let revision = assessment.currentVersion
    for (const text of ['een', 'twee', 'drie']) {
      revision = (await save(sam, assessment.id, revision, { '0.1': answer(text) })).json().currentVersion
    }
    expect(revision).toBe(4)
    expect(await versionNumbers(sam, assessment.id)).toEqual([2, 1])

    const forced = await save(sam, assessment.id, 4, { '0.1': answer('vier') }, { newVersion: true, changeDescription: 'Mijlpaal' })
    expect(forced.statusCode).toBe(200)
    expect(forced.json()).toMatchObject({ currentVersion: 5, latestVersion: 3 })

    const next = await save(sam, assessment.id, 5, { '0.1': answer('vijf') })
    expect(next.statusCode).toBe(200)
    expect(next.json()).toMatchObject({ currentVersion: 6, latestVersion: 4 })
    expect(await versionNumbers(sam, assessment.id)).toEqual([4, 3, 2, 1])
  })

  it('keeps the number of a version while later saves are consolidated into it', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createViaApi(sam, project.id)

    const first = await save(sam, assessment.id, 1, { '0.1': answer('een') })
    expect(first.json()).toMatchObject({ currentVersion: 2, latestVersion: 2 })
    const [before] = await listVersions(sam, assessment.id)

    const second = await save(sam, assessment.id, 2, { '0.1': answer('een'), '0.2': answer('twee') })
    expect(second.json()).toMatchObject({ currentVersion: 3, latestVersion: 2 })
    const [after] = await listVersions(sam, assessment.id)

    expect(after).toMatchObject({ id: before.id, version: 2 })
    const edits = await db
      .select({ fieldId: assessmentEdits.fieldId })
      .from(assessmentEdits)
      .where(eq(assessmentEdits.assessmentVersionId, after.id))
    expect(edits.map(edit => edit.fieldId).sort()).toEqual([
      `${URN}?=task_id=0.1`,
      `${URN}?=task_id=0.2`,
    ])
  })

  it('leaves a history with gaps untouched and continues at the highest number plus one', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    await seedHistory(assessment.id, [
      { version: 1, createdBy: sam, createdAt: LONG_AGO },
      { version: 41, createdBy: sam, createdAt: LONG_AGO },
      { version: 42, createdBy: noor, createdAt: LONG_AGO },
      { version: 67, createdBy: sam, createdAt: LONG_AGO },
    ])
    expect(await versionNumbers(sam, assessment.id)).toEqual([67, 42, 41, 1])
    expect((await getAssessment(sam, assessment.id)).latestVersion).toBe(67)

    const next = await save(noor, assessment.id, 67, { '0.1': answer('Noor') })
    expect(next.statusCode).toBe(200)
    expect(next.json()).toMatchObject({ currentVersion: 68, latestVersion: 68 })

    // Noor keeps typing: the revision counter moves on, version 68 stays 68.
    const more = await save(noor, assessment.id, 68, { '0.1': answer('Noor typt door') })
    expect(more.json()).toMatchObject({ currentVersion: 69, latestVersion: 68 })

    await rewindVersion(assessment.id, 68, CLOSED)
    const bySam = await save(sam, assessment.id, 69, { '0.1': answer('Sam') })
    expect(bySam.json()).toMatchObject({ currentVersion: 70, latestVersion: 69 })

    expect(await versionNumbers(sam, assessment.id)).toEqual([69, 68, 67, 42, 41, 1])
  })

  it('consolidates into a version from before the change without renumbering it', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    await seedHistory(assessment.id, [
      { version: 1, createdBy: sam, createdAt: LONG_AGO },
      { version: 41, createdBy: sam },
    ])

    const res = await save(sam, assessment.id, 41, { '0.1': answer('verder') })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ currentVersion: 42, latestVersion: 41 })
    expect(await versionNumbers(sam, assessment.id)).toEqual([41, 1])
  })

  it('keeps number 1 for the initial version when an assessment has no version rows', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })

    const res = await save(sam, assessment.id, 1, { '0.1': answer('een') })
    expect(res.statusCode).toBe(200)
    expect(res.json().latestVersion).toBe(2)
    expect(await versionNumbers(sam, assessment.id)).toEqual([2])
  })
})

describe('racing saves', () => {
  it('lets exactly one of several concurrent saves create the next number', async () => {
    const owner = await createUser()
    const racers = await Promise.all(Array.from({ length: 5 }, () => createUser()))
    const project = await projectWith(owner, ...racers)
    const assessment = await createAssessment(project.id, owner.id, { cachedState: makeState() })
    await seedHistory(assessment.id, [
      { version: 1, createdBy: owner, createdAt: LONG_AGO },
      { version: 41, createdBy: owner, createdAt: LONG_AGO },
    ])

    const results = await Promise.all(racers.map((racer, i) =>
      save(racer, assessment.id, 41, { '0.1': answer(`racer ${i}`) })))

    expect(results.map(res => res.statusCode).sort()).toEqual([200, 409, 409, 409, 409])
    expect(await versionNumbers(owner, assessment.id)).toEqual([42, 41, 1])
  })

  it('hands out consecutive numbers when clients retry under contention', async () => {
    // Owners who each ask for a new version: within the idle limit their saves
    // would otherwise all land in the same one.
    const owner = await createUser()
    const racers = await Promise.all(Array.from({ length: 6 }, () => createUser()))
    const project = await projectWith(owner)
    for (const racer of racers) await addMember(project.id, racer.id, 'owner')
    const assessment = await createAssessment(project.id, owner.id, { cachedState: makeState() })
    await seedHistory(assessment.id, [
      { version: 1, createdBy: owner, createdAt: LONG_AGO },
      { version: 41, createdBy: owner, createdAt: LONG_AGO },
    ])

    const statuses: number[] = []
    await Promise.all(racers.map(async (racer, i) => {
      for (let attempt = 0; ; attempt++) {
        const { currentVersion } = await getAssessment(racer, assessment.id)
        const res = await save(racer, assessment.id, currentVersion, { '0.1': answer(`racer ${i}, poging ${attempt}`) }, { newVersion: true })
        statuses.push(res.statusCode)
        if (res.statusCode === 200) return
      }
    }))

    expect(statuses.filter(status => status !== 200 && status !== 409)).toEqual([])
    expect(statuses.filter(status => status === 200)).toHaveLength(6)
    expect(await versionNumbers(owner, assessment.id)).toEqual([47, 46, 45, 44, 43, 42, 41, 1])
    expect((await getAssessment(owner, assessment.id)).currentVersion).toBe(47)
  })
})

describe('next to a pod of the previous release', () => {
  it('stays above the numbers an old pod hands out and never reuses one', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createViaApi(sam, project.id)

    // New pod: three consolidated saves, revision 4, version 2.
    let revision = 1
    for (const text of ['een', 'twee', 'drie']) {
      revision = (await save(sam, assessment.id, revision, { '0.1': answer(text) })).json().currentVersion
    }
    expect(await versionNumbers(sam, assessment.id)).toEqual([2, 1])

    // Old pod: Noor starts a version, numbered with the revision counter.
    revision = await oldPodNewVersion(assessment.id, noor)
    expect(revision).toBe(5)

    // New pod: Sam's save lands in the version the old pod opened.
    const bySam = await save(sam, assessment.id, revision, { '0.1': answer('vier') })
    expect(bySam.statusCode).toBe(200)
    expect(bySam.json()).toMatchObject({ currentVersion: 6, latestVersion: 5 })

    // Old pod: consolidates Noor's next save and moves her version up.
    revision = await oldPodConsolidation(assessment.id, 5)
    expect(revision).toBe(7)

    // New pod: writes into the moved version and leaves its number alone.
    const again = await save(sam, assessment.id, revision, { '0.1': answer('vijf') })
    expect(again.statusCode).toBe(200)
    expect(again.json()).toMatchObject({ currentVersion: 8, latestVersion: 7 })

    // New pod: the next version is one above the number the old pod handed out.
    await rewindVersion(assessment.id, 7, CLOSED)
    const byNoor = await save(noor, assessment.id, 8, { '0.1': answer('zes') })
    expect(byNoor.statusCode).toBe(200)
    expect(byNoor.json()).toMatchObject({ currentVersion: 9, latestVersion: 8 })

    expect(await versionNumbers(sam, assessment.id)).toEqual([8, 7, 2, 1])
  })
})

describe('latestVersion on the assessment', () => {
  it('starts at 1 for a new assessment', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)

    const assessment = await createViaApi(sam, project.id)

    expect(assessment).toMatchObject({ currentVersion: 1, latestVersion: 1 })
    expect(await getAssessment(sam, assessment.id)).toMatchObject({ currentVersion: 1, latestVersion: 1 })
  })

  it('comes with a rename and with a save that changes no answer', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createViaApi(sam, project.id)
    await save(sam, assessment.id, 1, { '0.1': answer('een') })
    await save(sam, assessment.id, 2, { '0.1': answer('twee') })
    await save(noor, assessment.id, 3, { '0.1': answer('drie') })

    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/v1/assessments/${assessment.id}`,
      headers: await headersFor(sam),
      payload: { name: 'Nieuwe naam' },
    })
    expect(renamed.json()).toMatchObject({ name: 'Nieuwe naam', currentVersion: 4, latestVersion: 2 })

    const unchanged = await save(sam, assessment.id, 4, { '0.1': answer('drie') })
    expect(unchanged.statusCode).toBe(200)
    expect(unchanged.json()).toMatchObject({ currentVersion: 4, latestVersion: 2 })
  })

  it('is listed per assessment in a project', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const fresh = await createViaApi(sam, project.id)
    const busy = await createViaApi(sam, project.id)
    await save(sam, busy.id, 1, { '0.1': answer('een') })
    await save(sam, busy.id, 2, { '0.1': answer('twee') })
    await save(noor, busy.id, 3, { '0.1': answer('drie') })
    const empty = await createAssessment(project.id, sam.id)

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/assessments`,
      headers: await headersFor(sam),
    })
    expect(res.statusCode).toBe(200)
    const byId = new Map<string, { currentVersion: number; latestVersion: number | null }>(
      res.json().map((row: { id: string }) => [row.id, row]),
    )
    expect(byId.get(fresh.id)).toMatchObject({ currentVersion: 1, latestVersion: 1 })
    expect(byId.get(busy.id)).toMatchObject({ currentVersion: 4, latestVersion: 2 })
    expect(byId.get(empty.id)).toMatchObject({ currentVersion: 1, latestVersion: null })
  })

  it('is null while an assessment has no version rows', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createAssessment(project.id, sam.id)

    expect((await getAssessment(sam, assessment.id)).latestVersion).toBeNull()
    expect((await sync(sam, assessment.id)).latestVersion).toBeNull()
  })
})

describe('sync signal', () => {
  it('reports the revision as version and the version number as latestVersion', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createViaApi(sam, project.id)
    await save(sam, assessment.id, 1, { '0.1': answer('een') })
    await save(sam, assessment.id, 2, { '0.1': answer('twee') })

    expect(await sync(sam, assessment.id)).toMatchObject({ version: 3, latestVersion: 2 })
  })

  it('still tells who made the last change once the revision counter is ahead of the version number', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createViaApi(sam, project.id)
    await save(sam, assessment.id, 1, { '0.1': answer('een') })
    await save(sam, assessment.id, 2, { '0.1': answer('twee') })

    expect((await sync(sam, assessment.id)).lastModifiedBySelf).toBe(true)
    expect((await sync(noor, assessment.id)).lastModifiedBySelf).toBe(false)

    await save(noor, assessment.id, 3, { '0.1': answer('drie') })
    await save(noor, assessment.id, 4, { '0.1': answer('vier') })

    expect((await sync(sam, assessment.id)).lastModifiedBySelf).toBe(false)
    expect((await sync(noor, assessment.id)).lastModifiedBySelf).toBe(true)
  })

  it('tells who opened the latest version of a history with gaps, where no last change is recorded', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    await seedHistory(assessment.id, [
      { version: 1, createdBy: sam, createdAt: LONG_AGO },
      { version: 41, createdBy: noor, createdAt: LONG_AGO },
    ])

    expect(await sync(noor, assessment.id)).toMatchObject({ version: 41, latestVersion: 41, lastModifiedBySelf: true })
    expect((await sync(sam, assessment.id)).lastModifiedBySelf).toBe(false)
  })
})

describe('viewing a version with its state', () => {
  it('shows what was saved into the newest version after it was viewed', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createViaApi(sam, project.id)

    await save(sam, assessment.id, 1, { '0.1': answer('eerste opzet') })
    expect((await versionState(sam, assessment.id, 2)).answers['0.1'].value).toBe('eerste opzet')

    const consolidated = await save(sam, assessment.id, 2, { '0.1': answer('bijgeschaafd') })
    expect(consolidated.json().latestVersion).toBe(2)

    expect((await versionState(sam, assessment.id, 2)).answers['0.1'].value).toBe('bijgeschaafd')
  })

  it('caches the rebuild of a version only once a newer one exists', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createViaApi(sam, project.id)
    await save(sam, assessment.id, 1, { '0.1': answer('van Sam') })
    await save(sam, assessment.id, 2, { '0.1': answer('van Sam, later') })
    await rewindVersion(assessment.id, 2, CLOSED)
    await save(noor, assessment.id, 3, { '0.1': answer('van Noor') })

    expect((await versionState(sam, assessment.id, 2)).answers['0.1'].value).toBe('van Sam, later')
    expect((await versionState(sam, assessment.id, 3)).answers['0.1'].value).toBe('van Noor')

    // Rewriting the stored edits shows which of the two views came from the cache.
    await db.update(assessmentEdits).set({ newValue: answer('herschreven') })

    expect((await versionState(sam, assessment.id, 2)).answers['0.1'].value).toBe('van Sam, later')
    expect((await versionState(sam, assessment.id, 3)).answers['0.1'].value).toBe('herschreven')
  })

  it('replays the saves of consolidated versions in the order they were made', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await projectWith(sam, noor)
    const assessment = await createViaApi(sam, project.id, { '0.1': answer('begin') })

    await save(sam, assessment.id, 1, { '0.1': answer('sam 1') })
    await save(sam, assessment.id, 2, { '0.1': answer('sam 2'), '0.2': answer('erbij') })
    await rewindVersion(assessment.id, 2, CLOSED)
    await save(noor, assessment.id, 3, { '0.1': answer('noor 1'), '0.2': answer('erbij') })
    await save(noor, assessment.id, 4, { '0.1': answer('noor 2') })
    await rewindVersion(assessment.id, 3, CLOSED)
    await save(sam, assessment.id, 5, { '0.1': answer('sam 3') })
    expect(await versionNumbers(sam, assessment.id)).toEqual([4, 3, 2, 1])

    const values = async (version: number) => {
      const { answers } = await versionState(sam, assessment.id, version)
      return Object.fromEntries(Object.entries(answers).map(([key, entry]) => [key, entry.value]))
    }
    expect(await values(1)).toEqual({ '0.1': 'begin' })
    expect(await values(2)).toEqual({ '0.1': 'sam 2', '0.2': 'erbij' })
    expect(await values(3)).toEqual({ '0.1': 'noor 2' })
    expect(await values(4)).toEqual({ '0.1': 'sam 3' })
  })
})

describe('version list', () => {
  it('names the previous existing version of each row, also across a page boundary', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    await seedHistory(assessment.id, [
      { version: 1, createdBy: sam, createdAt: LONG_AGO },
      { version: 41, createdBy: sam, createdAt: LONG_AGO },
      { version: 42, createdBy: sam, createdAt: LONG_AGO },
      { version: 67, createdBy: sam, createdAt: LONG_AGO },
    ])

    const all = await listVersions(sam, assessment.id)
    expect(all.map(v => [v.version, v.previousVersion])).toEqual([[67, 42], [42, 41], [41, 1], [1, null]])

    const firstPage = await listVersions(sam, assessment.id, '?pageSize=2')
    expect(firstPage.map(v => [v.version, v.previousVersion])).toEqual([[67, 42], [42, 41]])
    const secondPage = await listVersions(sam, assessment.id, '?page=2&pageSize=2')
    expect(secondPage.map(v => [v.version, v.previousVersion])).toEqual([[41, 1], [1, null]])
  })

  it('does not look at the versions of another assessment', async () => {
    const sam = await createUser()
    const project = await projectWith(sam)
    const one = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    const other = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    await seedHistory(one.id, [{ version: 1, createdBy: sam }, { version: 5, createdBy: sam }])
    await seedHistory(other.id, [{ version: 1, createdBy: sam }, { version: 3, createdBy: sam }])

    expect((await listVersions(sam, one.id)).map(v => [v.version, v.previousVersion])).toEqual([[5, 1], [1, null]])
    expect((await getAssessment(sam, one.id)).latestVersion).toBe(5)
    expect((await getAssessment(sam, other.id)).latestVersion).toBe(3)
  })
})
