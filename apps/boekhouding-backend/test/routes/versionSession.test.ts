// A version is a work session: every member who may save writes into the
// running version until it has been silent for 15 minutes or open for an hour.
// Time passes here by moving the stored timestamps, never by waiting.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq, sql } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions, users } from '../../src/db/schema.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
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
  // The name claim keeps the display name: the login sync would replace it otherwise.
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

// Sam owns the project, Noor and Bo are editors.
async function team() {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const noor = await createUser({ displayName: 'Noor de Vries' })
  const bo = await createUser({ displayName: 'Bo Jansen' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  await addMember(project.id, noor.id, 'editor')
  await addMember(project.id, bo.id, 'editor')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: makeState() },
  })
  expect(res.statusCode).toBe(201)
  return { sam, noor, bo, project, assessmentId: res.json().id as string, created: res.json() }
}

// Saves with the revision the server holds, so a test reads as a row of saves.
async function save(
  user: SeededUser,
  assessmentId: string,
  answers: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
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

type ListedVersion = {
  version: number
  createdByName: string
  authorNames: string[]
  changeDescription: string | null
}

async function listVersions(user: SeededUser, assessmentId: string, query = '') {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}/versions${query}`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json() as ListedVersion[]
}

async function versionNumbers(user: SeededUser, assessmentId: string) {
  return (await listVersions(user, assessmentId)).map(v => v.version)
}

async function listEdits(user: SeededUser, assessmentId: string, version: number) {
  const res = await app.inject({
    method: 'GET',
    url: `/api/v1/assessments/${assessmentId}/versions/${version}/edits`,
    headers: await headersFor(user),
  })
  expect(res.statusCode).toBe(200)
  return res.json() as Array<{ fieldId: string; editedBy: string; editedByName: string; newValue: { value: string } }>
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

describe('who writes into the running version', () => {
  it('lets two members who save in turn share one version with one number', async () => {
    const { sam, noor, assessmentId } = await team()

    expect(await save(sam, assessmentId, { '0.1': answer('Sam') })).toMatchObject({ currentVersion: 2, latestVersion: 2 })
    expect(await save(noor, assessmentId, { '0.1': answer('Sam'), '0.2': answer('Noor') })).toMatchObject({ currentVersion: 3, latestVersion: 2 })
    expect(await save(sam, assessmentId, { '0.1': answer('Sam weer'), '0.2': answer('Noor') })).toMatchObject({ currentVersion: 4, latestVersion: 2 })

    expect(await versionNumbers(sam, assessmentId)).toEqual([2, 1])
  })

  it('never writes into version 1, whoever saves first', async () => {
    const { sam, noor, assessmentId } = await team()

    expect(await save(noor, assessmentId, { '0.1': answer('Noor') })).toMatchObject({ latestVersion: 2 })

    const [second, first] = await listVersions(sam, assessmentId)
    expect(first).toMatchObject({ version: 1, authorNames: ['Sam van der Berg'] })
    expect(second).toMatchObject({ version: 2, authorNames: ['Noor de Vries'] })
  })

  it('keeps the last winning edit of every member when they race into the running version', async () => {
    const { sam, noor, bo, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('begin') })

    const rounds = 5
    const statuses: number[] = []
    await Promise.all([sam, noor, bo].map(async (racer, i) => {
      const headers = await headersFor(racer)
      const url = `/api/v1/assessments/${assessmentId}`
      for (let round = 0; round < rounds;) {
        const { currentVersion, state } = (await app.inject({ method: 'GET', url, headers })).json()
        const value = `racer ${i}, ronde ${round}`
        const res = await app.inject({
          method: 'PUT',
          url,
          headers,
          payload: {
            state: makeState({ ...state.answers, [`0.${i + 2}`]: answer(value) }),
            expectedVersion: currentVersion,
          },
        })
        statuses.push(res.statusCode)
        if (res.statusCode === 409) continue
        expect(res.statusCode).toBe(200)
        expect(res.json().latestVersion).toBe(2)
        round++
      }
    }))

    expect(statuses).toContain(409)
    expect(await versionNumbers(sam, assessmentId)).toEqual([2, 1])

    const edits = await db
      .select({ newValue: assessmentEdits.newValue })
      .from(assessmentEdits)
      .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
      .where(eq(assessmentVersions.version, 2))
    expect(edits.map(edit => (edit.newValue as { value: string }).value).sort()).toEqual([
      'begin', ...[0, 1, 2].map(i => `racer ${i}, ronde ${rounds - 1}`),
    ])

    const [instance] = await db
      .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.id, assessmentId))
    expect(instance.currentVersion).toBe(2 + 3 * rounds)
    const rebuilt = await rebuildState(assessmentId, 2) as { answers: unknown }
    expect(rebuilt).toEqual(instance.cachedState)
  })
})

describe('when a version closes by time', () => {
  it('keeps the version open after 14 minutes of silence', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, { opened: 14, lastSaved: 14 })

    expect(await save(noor, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 2 })
  })

  it('opens a new version after 16 minutes of silence', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, { opened: 16, lastSaved: 16 })

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ currentVersion: 3, latestVersion: 3 })
    expect(await versionNumbers(sam, assessmentId)).toEqual([3, 2, 1])
  })

  it('measures the silence from the last save, not from the opening of the version', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, { opened: 40, lastSaved: 5 })

    expect(await save(noor, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 2 })
  })

  it('resets the silence with every save into the version', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, { opened: 14, lastSaved: 14 })
    await save(noor, assessmentId, { '0.1': answer('twee') })

    const [{ idleSeconds }] = await db
      .select({ idleSeconds: sql<number>`extract(epoch from now() - ${assessmentVersions.updatedAt})::float8` })
      .from(assessmentVersions)
      .where(eq(assessmentVersions.version, 2))
    expect(idleSeconds).toBeGreaterThanOrEqual(0)
    expect(idleSeconds).toBeLessThan(60)

    // Ten more minutes pass. Without the reset the last save would be 24 minutes ago.
    await db
      .update(assessmentVersions)
      .set({
        createdAt: sql`${assessmentVersions.createdAt} - interval '10 minutes'`,
        updatedAt: sql`${assessmentVersions.updatedAt} - interval '10 minutes'`,
      })
      .where(eq(assessmentVersions.version, 2))
    expect(await save(sam, assessmentId, { '0.1': answer('drie') })).toMatchObject({ latestVersion: 2 })
  })

  it('keeps the version open while it is 59 minutes old and work goes on', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, { opened: 59, lastSaved: 1 })

    expect(await save(noor, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 2 })
  })

  it('closes the version after 60 minutes, also without a pause of 15', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })
    await rewindVersion(assessmentId, 2, { opened: 61, lastSaved: 1 })

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ currentVersion: 3, latestVersion: 3 })
  })

  it.each([2, -2])('ignores a server clock that is %i hours off', async (hours) => {
    const { sam, noor, assessmentId } = await team()
    // Only Date is faked: the timers of the database driver have to keep running.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + hours * 60 * 60 * 1000 })
    try {
      for (const [user, text] of [[sam, 'een'], [noor, 'twee'], [sam, 'drie']] as const) {
        expect(await save(user, assessmentId, { '0.1': answer(text) })).toMatchObject({ latestVersion: 2 })
      }
    } finally {
      vi.useRealTimers()
    }

    const [{ drift }] = await db
      .select({ drift: sql<number>`abs(extract(epoch from now() - ${assessmentVersions.updatedAt}))::float8` })
      .from(assessmentVersions)
      .where(eq(assessmentVersions.version, 2))
    expect(drift).toBeLessThan(60)
  })
})

describe('what else closes a version', () => {
  it('opens a new version for a save that carries a description, and leaves that one closed too', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    expect(await save(noor, assessmentId, { '0.1': answer('twee') }, { changeDescription: 'Advies FG verwerkt' })).toMatchObject({ latestVersion: 3 })
    expect(await save(noor, assessmentId, { '0.1': answer('drie') })).toMatchObject({ latestVersion: 4 })

    expect((await listVersions(sam, assessmentId)).map(v => [v.version, v.changeDescription])).toEqual([
      [4, null], [3, 'Advies FG verwerkt'], [2, null], [1, null],
    ])
  })

  it('closes the running version when someone adds a description to it', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('een') })

    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/v1/assessments/${assessmentId}/versions/2`,
      headers: await headersFor(noor),
      payload: { changeDescription: 'Mijlpaal' },
    })
    expect(patched.statusCode).toBe(200)

    expect(await save(sam, assessmentId, { '0.1': answer('twee') })).toMatchObject({ latestVersion: 3 })
  })

  it('opens a new version when the owner asks for one, also next to a running version', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('een') })

    expect(await save(sam, assessmentId, { '0.1': answer('twee') }, { newVersion: true })).toMatchObject({ latestVersion: 3 })
    expect(await versionNumbers(sam, assessmentId)).toEqual([3, 2, 1])
  })

  it('opens a new version for a restore, and the next save does not land in it', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('een') })

    const restore = { changeDescription: 'Hersteld naar versie 1', newVersion: true }
    expect(await save(sam, assessmentId, {}, restore)).toMatchObject({ latestVersion: 3 })
    expect(await save(noor, assessmentId, { '0.1': answer('verder') })).toMatchObject({ latestVersion: 4 })
  })
})

describe('authors of a version', () => {
  it('names everyone who saved into the version, the opener first', async () => {
    const { sam, noor, bo, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('Noor') })
    await save(bo, assessmentId, { '0.1': answer('Noor'), '0.2': answer('Bo') })
    await save(sam, assessmentId, { '0.1': answer('Noor'), '0.2': answer('Bo'), '0.3': answer('Sam') })
    await save(bo, assessmentId, { '0.1': answer('Noor'), '0.2': answer('Bo opnieuw'), '0.3': answer('Sam') })

    const [running, initial] = await listVersions(sam, assessmentId)
    expect(running).toMatchObject({
      version: 2,
      createdByName: 'Noor de Vries',
      authorNames: ['Noor de Vries', 'Bo Jansen', 'Sam van der Berg'],
    })
    expect(initial.authorNames).toEqual(['Sam van der Berg'])
  })

  it('names two members with the same display name both', async () => {
    const { sam, noor, bo, assessmentId } = await team()
    noor.displayName = bo.displayName
    await save(noor, assessmentId, { '0.1': answer('de een') })
    await save(bo, assessmentId, { '0.1': answer('de ander') })

    expect((await listVersions(sam, assessmentId))[0].authorNames).toEqual(['Bo Jansen', 'Bo Jansen'])
  })

  it('names the opener of a version that holds no edits', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('een') })
    await save(sam, assessmentId, { '0.1': answer('een') }, { newVersion: true, changeDescription: 'Vastgelegd' })

    const [forced] = await listVersions(noor, assessmentId)
    expect(forced).toMatchObject({ version: 3, authorNames: ['Sam van der Berg'] })
  })

  it('aggregates per version, also on a later page', async () => {
    const { sam, noor, bo, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('een') })
    await save(bo, assessmentId, { '0.1': answer('twee') })
    await save(sam, assessmentId, { '0.1': answer('drie') }, { newVersion: true })
    await save(bo, assessmentId, { '0.1': answer('vier') })

    const authors = (page: ListedVersion[]) => page.map(v => [v.version, v.authorNames])
    expect(authors(await listVersions(sam, assessmentId, '?pageSize=1'))).toEqual([[3, ['Sam van der Berg', 'Bo Jansen']]])
    expect(authors(await listVersions(sam, assessmentId, '?page=2&pageSize=1'))).toEqual([[2, ['Noor de Vries', 'Bo Jansen']]])
    expect(authors(await listVersions(sam, assessmentId, '?page=3&pageSize=1'))).toEqual([[1, ['Sam van der Berg']]])
  })

  it('gives the name of the author with every edit', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('Sam') })
    await save(noor, assessmentId, { '0.1': answer('Noor'), '0.2': answer('erbij') })

    const edits = await listEdits(sam, assessmentId, 2)
    expect(edits.map(edit => [edit.fieldId.split('task_id=')[1], edit.newValue.value, edit.editedByName]).sort()).toEqual([
      ['0.1', 'Noor', 'Noor de Vries'],
      ['0.1', 'Sam', 'Sam van der Berg'],
      ['0.2', 'erbij', 'Noor de Vries'],
    ])
    expect(edits.find(edit => edit.editedByName === 'Noor de Vries')!.editedBy).toBe(noor.id)
  })

  it('shows the current name of an account that was renamed or anonymised', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('Noor') })
    await db.update(users).set({ displayName: 'Voormalig lid' }).where(eq(users.id, noor.id))

    expect((await listVersions(sam, assessmentId))[0].authorNames).toEqual(['Voormalig lid'])
    expect((await listEdits(sam, assessmentId, 2))[0].editedByName).toBe('Voormalig lid')
  })

  it('cannot lose an author: the database refuses to delete an account that wrote edits', async () => {
    const { noor, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('Noor') })

    await expect(db.delete(users).where(eq(users.id, noor.id))).rejects.toThrow()
  })
})

describe('who made the last change', () => {
  it('is the member who saved last, also when a colleague opened the version', async () => {
    const { sam, noor, bo, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('Sam') })
    expect((await sync(sam, assessmentId)).lastModifiedBySelf).toBe(true)
    expect((await sync(noor, assessmentId)).lastModifiedBySelf).toBe(false)

    await save(noor, assessmentId, { '0.1': answer('Noor') })
    expect(await versionNumbers(sam, assessmentId)).toEqual([2, 1])
    expect((await sync(noor, assessmentId)).lastModifiedBySelf).toBe(true)
    expect((await sync(sam, assessmentId)).lastModifiedBySelf).toBe(false)
    expect((await sync(bo, assessmentId)).lastModifiedBySelf).toBe(false)

    await save(sam, assessmentId, { '0.1': answer('Sam weer') })
    expect((await sync(sam, assessmentId)).lastModifiedBySelf).toBe(true)
    expect((await sync(noor, assessmentId)).lastModifiedBySelf).toBe(false)
  })

  it('is the creator right after an assessment was made', async () => {
    const { sam, noor, assessmentId } = await team()

    expect((await sync(sam, assessmentId)).lastModifiedBySelf).toBe(true)
    expect((await sync(noor, assessmentId)).lastModifiedBySelf).toBe(false)
  })

  it('follows a save that opens a new version', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(noor, assessmentId, { '0.1': answer('Noor') })
    await save(sam, assessmentId, { '0.1': answer('Sam') }, { newVersion: true })

    expect((await sync(sam, assessmentId)).lastModifiedBySelf).toBe(true)
    expect((await sync(noor, assessmentId)).lastModifiedBySelf).toBe(false)
  })

  it('falls back to who opened the newest version for an assessment from the previous release', async () => {
    const sam = await createUser()
    const noor = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    await addMember(project.id, noor.id, 'editor')
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    await db.insert(assessmentVersions).values([
      { assessmentInstanceId: assessment.id, version: 1, createdBy: sam.id },
      { assessmentInstanceId: assessment.id, version: 41, createdBy: noor.id },
    ])
    await db.update(assessmentInstances).set({ currentVersion: 41 }).where(eq(assessmentInstances.id, assessment.id))
    // A neighbour with a higher version by Sam: the fallback must not look there.
    const neighbour = await createAssessment(project.id, sam.id, { cachedState: makeState() })
    await db.insert(assessmentVersions).values({ assessmentInstanceId: neighbour.id, version: 99, createdBy: sam.id })
    const [{ lastModifiedBy }] = await db
      .select({ lastModifiedBy: assessmentInstances.lastModifiedBy })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.id, assessment.id))
    expect(lastModifiedBy).toBeNull()

    expect(await sync(noor, assessment.id)).toMatchObject({ version: 41, latestVersion: 41, lastModifiedBySelf: true })
    expect((await sync(sam, assessment.id)).lastModifiedBySelf).toBe(false)

    // The first save by the new release records the member and ends the fallback.
    await save(sam, assessment.id, { '0.1': answer('Sam') })
    expect((await sync(sam, assessment.id)).lastModifiedBySelf).toBe(true)
    expect((await sync(noor, assessment.id)).lastModifiedBySelf).toBe(false)
  })

  it('is nobody for an assessment from the previous release without versions', async () => {
    const sam = await createUser()
    const project = await createProject(sam.id)
    await addMember(project.id, sam.id, 'owner')
    const assessment = await createAssessment(project.id, sam.id, { cachedState: makeState() })

    expect(await sync(sam, assessment.id)).toMatchObject({ latestVersion: null, lastModifiedBySelf: false })
  })

  it('does not change with a save that alters no answer or with a rename', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '0.1': answer('Sam') })

    await save(noor, assessmentId, { '0.1': answer('Sam') })
    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/v1/assessments/${assessmentId}`,
      headers: await headersFor(noor),
      payload: { name: 'Nieuwe naam' },
    })
    expect(renamed.statusCode).toBe(200)

    expect((await sync(sam, assessmentId)).lastModifiedBySelf).toBe(true)
    expect((await sync(noor, assessmentId)).lastModifiedBySelf).toBe(false)
  })

  it('stays inside the server: no response names the member', async () => {
    const { sam, noor, assessmentId, created } = await team()
    const saved = await save(noor, assessmentId, { '0.1': answer('Noor') })
    const joined = await save(sam, assessmentId, { '0.1': answer('Sam') })
    const renamed = await app.inject({
      method: 'PUT',
      url: `/api/v1/assessments/${assessmentId}`,
      headers: await headersFor(sam),
      payload: { name: 'Nieuwe naam' },
    })
    const fetched = await app.inject({
      method: 'GET',
      url: `/api/v1/assessments/${assessmentId}`,
      headers: await headersFor(sam),
    })

    for (const body of [created, saved, joined, renamed.json(), fetched.json()]) {
      expect(body).not.toHaveProperty('lastModifiedBy')
    }
    expect(Object.keys(await sync(noor, assessmentId)).sort()).toEqual([
      'commentCount', 'lastModifiedBySelf', 'latestVersion', 'updatedAt', 'version',
    ])
  })
})
