// A run of typing is one row in the history, through the API: what a member
// reads of it, where it ends, and two pods that write into one version.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { asc, eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentVersions } from '../../src/db/schema.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { addMember, createProject, createUser, letTimePass, type SeededUser } from '../helpers/fixtures.js'

const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })
const makeState = (answers: Record<string, unknown>) => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN },
  answers,
})

let app: FastifyInstance
let otherPod: FastifyInstance
// A pod of the release before this one: a row for every edit.
let previousPod: FastifyInstance

// An app with modules of its own, so with its own connections and caches.
async function anotherPod() {
  vi.resetModules()
  const { buildApp: build } = await import('../../src/app.js')
  const pod = await build({ logger: false })
  await pod.ready()
  return pod
}

let sam: SeededUser
let noor: SeededUser
let assessmentId: string

beforeAll(async () => {
  app = await buildApp({ logger: false })
  await app.ready()
  otherPod = await anotherPod()
  vi.doMock('../../src/utils/writeEdits.js', async () => {
    const schema = await import('../../src/db/schema.js')
    return {
      writeEdits: async (tx: any, assessmentVersionId: string, edits: any[]) => {
        if (edits.length > 0) await tx.insert(schema.assessmentEdits).values(edits.map(edit => ({ ...edit, assessmentVersionId })))
      },
    }
  })
  previousPod = await anotherPod()
  vi.doUnmock('../../src/utils/writeEdits.js')
})

afterAll(async () => {
  await Promise.all([app, otherPod, previousPod].map(pod => pod.close()))
  await jwks.close()
})

async function call(user: SeededUser, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, pod = app) {
  return pod.inject({
    method,
    url: `/api/v1${path}`,
    headers: { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` },
    ...(payload && { payload }),
  })
}

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam van der Berg' })
  noor = await createUser({ displayName: 'Noor Dijkstra' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  await addMember(project.id, noor.id, 'editor')
  const created = await call(sam, 'POST', `/projects/${project.id}/assessments`, { assessmentType: 'dpia', state: makeState({ '0.1': answer('x') }) })
  expect(created.statusCode).toBe(201)
  assessmentId = created.json().id
})

async function current() {
  const { currentVersion, state } = (await call(sam, 'GET', `/assessments/${assessmentId}`)).json()
  return { expectedVersion: currentVersion as number, answers: state.answers as Record<string, any> }
}

async function save(user: SeededUser, answers: Record<string, unknown>, { pod = app, ...options }: { pod?: FastifyInstance; changeDescription?: string; newVersion?: boolean } = {}) {
  const { expectedVersion } = await current()
  const res = await call(user, 'PUT', `/assessments/${assessmentId}`, { state: makeState(answers), expectedVersion, ...options }, pod)
  expect(res.statusCode).toBe(200)
  return res.json()
}

const edits = (version: number) => call(sam, 'GET', `/assessments/${assessmentId}/versions/${version}/edits`)
const firstName = (name: string) => name.split(' ')[0]
const changes = async (version: number) => (await edits(version)).json().map((edit: any) =>
  [edit.authors.map((author: any) => firstName(author.displayName)).join(' + '), edit.oldValue?.value ?? null, edit.newValue?.value ?? null])

async function rebuildsToItsHash(version: number) {
  const { stateMatchesHash } = (await call(sam, 'GET', `/assessments/${assessmentId}/versions/${version}?checkState=true`)).json()
  return stateMatchesHash
}

describe('typing in one answer', () => {
  it('is one change in the history, whose new value goes along while the version runs', async () => {
    await save(sam, { '0.1': answer('xa') })
    const first = await edits(2)
    const [{ updatedAt: savedFirst }] = (await call(sam, 'GET', `/assessments/${assessmentId}/versions`)).json()

    for (const typed of ['xab', 'xabc', 'xabcd']) await save(sam, { '0.1': answer(typed) })

    const after = await edits(2)
    expect(first.headers['x-total-count']).toBe('1')
    expect(after.headers['x-total-count']).toBe('1')
    const [before] = first.json()
    expect(before).toMatchObject({ oldValue: answer('x'), newValue: answer('xa'), editedByName: 'Sam van der Berg' })
    expect(after.json()).toEqual([{ ...before, newValue: answer('xabcd') }])
    const [version] = (await call(sam, 'GET', `/assessments/${assessmentId}/versions`)).json()
    expect(Date.parse(version.updatedAt)).toBeGreaterThan(Date.parse(savedFirst))
  })

  it('leaves the text in the history when its writer takes it out in the same version', async () => {
    await save(sam, { '0.1': answer('x'), '0.2': answer('eerst') })
    await save(sam, { '0.1': answer('x'), '0.2': answer('eerste tekst') })
    await save(sam, { '0.1': answer('x') })
    await save(sam, { '0.1': answer('x'), '0.2': answer('tweede') })
    await save(sam, { '0.1': answer('x'), '0.2': answer('tweede tekst') })
    await save(sam, { '0.1': answer('x'), '0.2': answer('') })

    expect(await changes(2)).toEqual([['Sam', null, 'eerste tekst'], ['Sam', 'eerste tekst', 'tweede tekst'], ['Sam', 'tweede tekst', '']])
    await call(sam, 'POST', `/assessments/${assessmentId}/versions/_close`)
    expect(await rebuildsToItsHash(2)).toBe(true)
  })

  it('names everyone who took a turn, and rebuilds to the hash of the version', async () => {
    await save(sam, { '0.1': answer('a') })
    await save(noor, { '0.1': answer('n') })
    await save(noor, { '0.1': answer('no') })
    await save(sam, { '0.1': answer('nob') })
    await save(sam, { '0.1': answer('nobo') })

    expect(await changes(2)).toEqual([['Sam', 'x', 'a'], ['Noor', 'a', 'no'], ['Sam', 'no', 'nobo']])
    const [version] = (await call(sam, 'GET', `/assessments/${assessmentId}/versions`)).json()
    expect(version.authorNames).toEqual(['Sam van der Berg', 'Noor Dijkstra'])
    expect((await call(sam, 'POST', `/assessments/${assessmentId}/versions/_close`)).json().version).toBe(2)
    expect(await rebuildsToItsHash(2)).toBe(true)
  })
})

// 2.3 is an open question.
describe('two people in one open question', () => {
  const type = (user: SeededUser, value: string, pod = app) => save(user, { '0.1': answer('x'), '2.3': answer(value) }, { pod })

  it('are one change in the history that names both, from the save that opens the version', async () => {
    await type(sam, 'a')
    await type(noor, 'ab', otherPod)
    await type(sam, 'abc', otherPod)
    await type(noor, 'abcd')

    const [edit, ...more] = (await edits(2)).json()
    expect(more).toEqual([])
    expect(edit).toMatchObject({
      oldValue: null, newValue: answer('abcd'), editedBy: sam.id, editedByName: 'Sam van der Berg',
      authors: [{ userId: sam.id, displayName: 'Sam van der Berg' }, { userId: noor.id, displayName: 'Noor Dijkstra' }],
    })
    const [version] = (await call(sam, 'GET', `/assessments/${assessmentId}/versions`)).json()
    expect(version.authorNames).toEqual(['Sam van der Berg', 'Noor Dijkstra'])
    await call(sam, 'POST', `/assessments/${assessmentId}/versions/_close`)
    expect(await rebuildsToItsHash(2)).toBe(true)
  })

  it('keep a change each when more than a minute lies in between', async () => {
    await type(sam, 'a')
    await type(sam, 'ab')
    await letTimePass([[assessmentId, 61]])
    await type(noor, 'abc')

    expect(await changes(2)).toEqual([['Sam', null, 'ab'], ['Noor', 'ab', 'abc']])
  })

  it('go on in a history to which a pod of the previous release adds a row for every edit', async () => {
    await type(sam, 'a')
    await type(noor, 'ab')
    await type(noor, 'abc', previousPod)
    await type(noor, 'abcd', previousPod)
    await type(sam, 'abcde')
    await type(noor, 'abcdef')

    expect(await changes(2)).toEqual([['Sam + Noor', null, 'ab'], ['Noor', 'ab', 'abc'], ['Noor', 'abc', 'abcd'], ['Sam + Noor', 'abcd', 'abcdef']])
    await call(sam, 'POST', `/assessments/${assessmentId}/versions/_close`)
    expect(await rebuildsToItsHash(2)).toBe(true)
  })
})

describe('a version that has ended', () => {
  const rowsOfVersion = async (version: number) => db
    .select({ edit: assessmentEdits })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(eq(assessmentVersions.version, version))
    .orderBy(asc(assessmentEdits.editedAt), asc(assessmentEdits.id))

  it.each<[string, () => Promise<unknown>, string]>([
    ['is closed for an export', () => call(sam, 'POST', `/assessments/${assessmentId}/versions/_close`), 'a'],
    ['gives way to one the owner asks for', () => save(sam, { '0.1': answer('ab') }, { newVersion: true }), 'a'],
    ['gives way to a restore', () => save(sam, { '0.1': answer('x') }, { newVersion: true, changeDescription: 'Hersteld naar versie 1' }), 'x'],
  ])('keeps its rows when it %s, and typing goes on in the next one', async (_how, end, from) => {
    await save(sam, { '0.1': answer('a') })
    await end()
    const kept = await rowsOfVersion(2)
    expect(kept).toHaveLength(1)

    await save(sam, { '0.1': answer('abc') })
    const { latestVersion } = await save(sam, { '0.1': answer('abcd') })

    expect(await rowsOfVersion(2)).toEqual(kept)
    expect(latestVersion).toBeGreaterThan(2)
    expect(await changes(latestVersion)).toEqual([['Sam', from, 'abcd']])
    expect(await rebuildsToItsHash(2)).toBe(true)
  })
})

describe('two pods', () => {
  it('that save at the same time leave one history, without a gap between two runs', async () => {
    const typed = { [sam.id]: 0, [noor.id]: 0 }
    const turn = async (user: SeededUser, pod: FastifyInstance, expectedVersion: number) => {
      const res = await call(user, 'PUT', `/assessments/${assessmentId}`, {
        state: makeState({ '0.1': answer(`${user.displayName} ${++typed[user.id]}`) }), expectedVersion,
      }, pod)
      return res.statusCode
    }

    const ROUNDS = 10
    let retried = 0
    for (let round = 0; round < ROUNDS; round++) {
      const { expectedVersion } = await current()
      const statuses = await Promise.all([turn(sam, app, expectedVersion), turn(noor, otherPod, expectedVersion)])
      expect([...statuses].sort()).toEqual([200, 409])
      // Whoever lost reads the state again and saves over it, now and then.
      if (round % 3 === 0) {
        const [user, pod] = statuses[0] === 409 ? [sam, app] as const : [noor, otherPod] as const
        expect(await turn(user, pod, (await current()).expectedVersion)).toBe(200)
        retried++
      }
    }

    const { answers } = await current()
    const rows = (await edits(2)).json()
    expect(rows.length).toBeLessThanOrEqual(ROUNDS + retried)
    expect(rows[0].oldValue).toEqual(answer('x'))
    expect(rows.at(-1).newValue).toEqual(answers['0.1'])
    for (let at = 1; at < rows.length; at++) {
      expect(rows[at].oldValue).toEqual(rows[at - 1].newValue)
      expect(rows[at].editedBy).not.toBe(rows[at - 1].editedBy)
    }
    await call(sam, 'POST', `/assessments/${assessmentId}/versions/_close`)
    expect(await rebuildsToItsHash(2)).toBe(true)
  })

  it('of which one still writes a row for every edit go on in each other’s last row', async () => {
    await save(sam, { '0.1': answer('a') })
    await save(sam, { '0.1': answer('ab') })
    await save(sam, { '0.1': answer('abc') }, { pod: previousPod })
    await save(sam, { '0.1': answer('abcd') }, { pod: previousPod })
    await save(sam, { '0.1': answer('abcde') })
    await save(noor, { '0.1': answer('n') }, { pod: previousPod })
    await save(sam, { '0.1': answer('na') })
    await save(sam, { '0.1': answer('nab') }, { pod: previousPod })

    expect(await changes(2)).toEqual([
      ['Sam', 'x', 'ab'], ['Sam', 'ab', 'abc'], ['Sam', 'abc', 'abcde'], ['Noor', 'abcde', 'n'], ['Sam', 'n', 'na'], ['Sam', 'na', 'nab'],
    ])
    await call(sam, 'POST', `/assessments/${assessmentId}/versions/_close`)
    expect(await rebuildsToItsHash(2)).toBe(true)
  })
})
