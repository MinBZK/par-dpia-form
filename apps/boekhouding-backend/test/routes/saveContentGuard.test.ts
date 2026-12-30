// A save that leaves the revision alone must leave the content alone: the hash
// of a version is handed out with the revision it belongs to. The list of
// edits does not see everything the hash covers, so the hash has the last word
// on whether a save changed nothing.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { config } from '../../src/config.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { serverHas } from '../helpers/questionnaires.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, createAssessment, type SeededUser } from '../helpers/fixtures.js'
import { storedForm } from '../helpers/storedForm.js'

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

async function stored(assessmentId: string) {
  const [row] = await db
    .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  return row as { currentVersion: number; cachedState: any }
}

async function editCount(assessmentId: string) {
  const rows = await db
    .select({ editType: assessmentEdits.editType })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  return rows.filter(row => row.editType !== 'initial_state').length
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

describe('a save without an edit', () => {
  it('leaves the revision alone when the content is the same', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    const warn = vi.spyOn(app.log, 'warn')

    const res = await put(sam, assessmentId, makeState({ '0.1': answer('een') }, { createdAt: '2026-02-02T00:00:00Z' }), 1)

    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ currentVersion: 1, latestVersion: 1 })
    expect((await stored(assessmentId)).cachedState.metadata.createdAt).toBe('2026-02-02T00:00:00Z')
    expect(warn).not.toHaveBeenCalled()
  })

  // The app sends the URN of the definition it runs, so a newer definition
  // changes the URN of a stored assessment on the next save. The list of edits
  // names fields by URN but does not compare it. The hash does cover it.
  // The page that makes an assessment sends no state, and the form saves the
  // URN it runs with. Until an assessment began with the URN of its type, the
  // first of those saves met a stored state without one.
  it.each([
    ['is made now', false],
    ['holds an empty object from before', true],
  ])('makes no version when it brings the first URN to an assessment that %s', async (_, fromBefore) => {
    const { sam, project } = await ownedProject()
    let assessmentId: string
    if (fromBefore) {
      assessmentId = (await createAssessment(project.id, sam.id, { cachedState: {} })).id
      await db.insert(assessmentVersions).values({
        assessmentInstanceId: assessmentId, version: 1, createdBy: sam.id, closedAt: new Date(), contentHash: versionHash({}),
      })
    } else {
      assessmentId = (await create(sam, project.id, undefined)).json().id
    }
    const versionsBefore = await db.select().from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    const warn = vi.spyOn(app.log, 'warn')

    const res = await put(sam, assessmentId, makeState(), 1)

    expect(res.statusCode).toBe(200)
    expect(res.json().currentVersion).toBe(1)
    expect(await db.select().from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, assessmentId))).toEqual(versionsBefore)
    expect((await stored(assessmentId)).cachedState).toMatchObject({ metadata: { urn: URN }, answers: {} })
    expect(warn).not.toHaveBeenCalled()
  })

  it('raises the revision when it carries another version of the questionnaire, and records that in nobody\'s name', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('vertrouwelijk antwoord') })
    const warn = vi.spyOn(app.log, 'warn')
    serverHas('urn:nl:dpia:3.1')
    const renamed = makeState({ '0.1': answer('vertrouwelijk antwoord') }, { urn: 'urn:nl:dpia:3.1' })

    const res = await put(sam, assessmentId, renamed, 1)

    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ currentVersion: 2 })
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 2, cachedState: renamed })
    expect(await editCount(assessmentId)).toBe(1)
    const listed = await app.inject({
      method: 'GET', url: `/api/v1/assessments/${assessmentId}/versions/2/edits`, headers: await headersFor(sam),
    })
    expect(listed.json()).toEqual([expect.objectContaining({
      editType: 'questionnaire_renewed', editedBy: null, editedByName: null, authors: [], oldValue: URN, newValue: 'urn:nl:dpia:3.1',
    })])
    expect(warn).not.toHaveBeenCalled()
  })

  it('does not take the assessment back to an earlier version of the questionnaire', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    const fromOldTab = (value: string) => makeState({ '0.1': answer(value) }, { urn: 'urn:nl:dpia:2.9' })

    expect((await put(sam, assessmentId, fromOldTab('een'), 1)).json()).toMatchObject({ currentVersion: 1 })
    expect((await put(sam, assessmentId, fromOldTab('twee'), 1)).json()).toMatchObject({ currentVersion: 2 })

    expect((await stored(assessmentId)).cachedState).toEqual(makeState({ '0.1': answer('twee') }))
    expect(await editCount(assessmentId)).toBe(1)
  })

  it('takes the assessment along when the page is from before the release', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    serverHas('urn:nl:dpia:3.1')

    expect((await put(sam, assessmentId, makeState({ '0.1': answer('twee') }), 1)).json()).toMatchObject({ currentVersion: 2 })

    expect((await stored(assessmentId)).cachedState).toEqual(makeState({ '0.1': answer('twee') }, { urn: 'urn:nl:dpia:3.1' }))
    expect(await editCount(assessmentId)).toBe(2)
  })

  it('does not take the assessment to a version of the questionnaire that this server does not have', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })

    const res = await put(sam, assessmentId, makeState({ '0.1': answer('twee') }, { urn: 'urn:nl:dpia:99.0' }), 1)

    expect(res.json()).toMatchObject({ currentVersion: 2 })
    expect((await stored(assessmentId)).cachedState).toEqual(makeState({ '0.1': answer('twee') }))
    expect(await editCount(assessmentId)).toBe(1)
  })

  it('is checked against the revision like any save that changes content', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    serverHas('urn:nl:dpia:3.1')
    const renamed = makeState({ '0.1': answer('een') }, { urn: 'urn:nl:dpia:3.1' })
    expect((await put(sam, assessmentId, renamed, 1)).statusCode).toBe(200)

    serverHas('urn:nl:dpia:3.2')
    const stale = await put(sam, assessmentId, makeState({ '0.1': answer('een') }, { urn: 'urn:nl:dpia:3.2' }), 1)

    expect(stale.statusCode).toBe(409)
    expect((await stored(assessmentId)).cachedState).toEqual(renamed)
  })

  // Which rows are empty depends on the place an answer is held in. The
  // comparison of edits names an answer without its place, the hash lists the
  // rows that hold none.
  it('raises the revision when an answer moves into its row, which the edits do not see', async () => {
    const { sam, assessmentId } = await newAssessment({})
    const besideItsRow = makeState({ '2.1': [{ _index: 0 }, { _index: 1 }], '2.1.1[1]': answer('een') })
    await db.update(assessmentInstances).set({ cachedState: besideItsRow }).where(eq(assessmentInstances.id, assessmentId))
    const warn = vi.spyOn(app.log, 'warn')
    const inItsRow = makeState({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': answer('een') }] })
    expect(versionHash(inItsRow)).not.toBe(versionHash(besideItsRow))

    const res = await put(sam, assessmentId, inItsRow, 1)

    expect(res.json()).toMatchObject({ currentVersion: 2 })
    expect(await editCount(assessmentId)).toBe(0)
    expect(warn).toHaveBeenCalledWith(
      { assessmentId, urnChanged: false },
      'Save changes the content without an edit to record',
    )
  })

  // Stored before rows with the same number were refused. They are read as
  // one row, so an answer that only the earlier of them held is seen to go.
  it('records the answer that goes with the earlier of two stored rows of the same number', async () => {
    const { sam, assessmentId } = await newAssessment({})
    const twice = makeState({ '2.1': [{ _index: 1, '2.1.1': answer('een') }, { _index: 1, '2.1.2': answer('twee') }] })
    await db.update(assessmentInstances).set({ cachedState: twice }).where(eq(assessmentInstances.id, assessmentId))
    const warn = vi.spyOn(app.log, 'warn')
    const error = vi.spyOn(app.log, 'error')

    const res = await put(sam, assessmentId, makeState({ '2.1': [{ _index: 1, '2.1.2': answer('twee') }] }), 1)

    expect(res.json()).toMatchObject({ currentVersion: 2 })
    expect(await editCount(assessmentId)).toBe(1)
    expect(warn).not.toHaveBeenCalledWith(expect.anything(), 'Save changes the content without an edit to record')
    expect(error).not.toHaveBeenCalled()
  })
})

// A version is rebuilt from the edits of its saves. Which rows are empty
// depends on the place an answer is held in, and an edit names the answer
// without its place.
describe('a save whose edits do not rebuild what it stores', () => {
  it('is saved, and says so in the log without content', async () => {
    const { sam, assessmentId } = await newAssessment({})
    const warn = vi.spyOn(app.log, 'warn')
    const besideItsRow = makeState({ '2.1': [{ _index: 0 }, { _index: 1 }], '2.1.1[1]': answer('vertrouwelijk antwoord') })

    const res = await put(sam, assessmentId, besideItsRow, 1)

    expect(res.statusCode).toBe(200)
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 2, cachedState: besideItsRow })
    expect(warn).toHaveBeenCalledWith({ assessmentId }, 'Save has edits that do not rebuild its content')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('vertrouwelijk')
  })

  it('stays out of the log for a save the editor sends', async () => {
    const { sam, assessmentId } = await newAssessment({})
    const warn = vi.spyOn(app.log, 'warn')
    const inItsRow = makeState({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': answer('een') }], '0.1': answer('twee') })

    expect((await put(sam, assessmentId, inItsRow, 1)).statusCode).toBe(200)
    expect((await put(sam, assessmentId, makeState({ '2.1': [{ _index: 0, '2.1.1': answer('drie') }] }), 2)).statusCode).toBe(200)

    expect(await editCount(assessmentId)).toBe(5)
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('the check of a save against its edits', () => {
  async function editsOf(assessmentId: string) {
    return db
      .select({ fieldId: assessmentEdits.fieldId, editType: assessmentEdits.editType, newValue: assessmentEdits.newValue })
      .from(assessmentEdits)
      .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  }

  it('leaves the state and the edits that are stored as the save sent them', async () => {
    const { sam, assessmentId } = await newAssessment({})
    const warn = vi.spyOn(app.log, 'warn')
    const emptyGroup = makeState({ '2.1': [], '2.1.1[1]': answer('een') })

    const res = await put(sam, assessmentId, emptyGroup, 1)

    expect(res.statusCode).toBe(200)
    expect((await stored(assessmentId)).cachedState).toEqual(storedForm(emptyGroup))
    // A document has no place for a group without rows, so with the document
    // in the lead there is nothing to record of it.
    const ofGroup = (await editsOf(assessmentId)).filter(edit => edit.fieldId === `${URN}?=task_id=2.1`)
    expect(ofGroup).toEqual(config.documentLeads ? [] : [{ fieldId: `${URN}?=task_id=2.1`, editType: 'answer_change', newValue: [] }])
    expect(warn).not.toHaveBeenCalled()
  })

  it('is left out for a state with more rows than it replays in a few milliseconds, and the log says so', async () => {
    const rows = (first: string) => Array.from({ length: 5000 }, (_, index) => ({ _index: index, '2.1.1': answer(index === 0 ? first : 'rij') }))
    const { sam, assessmentId } = await newAssessment({ '2.1': rows('een') })
    const info = vi.spyOn(app.log, 'info')
    const warn = vi.spyOn(app.log, 'warn')

    const res = await put(sam, assessmentId, makeState({ '2.1': rows('twee') }), 1)

    expect(res.statusCode).toBe(200)
    expect((await stored(assessmentId)).currentVersion).toBe(2)
    expect(info).toHaveBeenCalledWith(
      { assessmentId, edits: 1, bytes: Number(res.raw.req.headers['content-length']) },
      'Save is too large to check against its edits',
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it('is left out for a body of more than 4 MB', async () => {
    const { sam, assessmentId } = await newAssessment({})
    const info = vi.spyOn(app.log, 'info')
    const large = makeState({ '0.1': answer('a'.repeat(4 * 1024 * 1024)) })

    const res = await put(sam, assessmentId, large, 1)

    expect(res.statusCode).toBe(200)
    const [details, message] = info.mock.calls.find(call => call[1] === 'Save is too large to check against its edits')!
    expect(details).toMatchObject({ assessmentId, edits: 1 })
    expect((details as unknown as { bytes: number }).bytes).toBeGreaterThan(4 * 1024 * 1024)
    expect(message).not.toContain('aaaa')
  })

  it('runs for a body just under that size', async () => {
    const { sam, assessmentId } = await newAssessment({})
    const info = vi.spyOn(app.log, 'info')

    const res = await put(sam, assessmentId, makeState({ '0.1': answer('a'.repeat(4 * 1024 * 1024 - 1024)) }), 1)

    expect(res.statusCode).toBe(200)
    expect(info).not.toHaveBeenCalledWith(expect.anything(), 'Save is too large to check against its edits')
  })

  it('does not stop a save over a stored state that it cannot replay, and the log says so without content', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('vertrouwelijk antwoord') })
    // A row from before the state was validated on its way in.
    await db.update(assessmentInstances)
      .set({ cachedState: { ...makeState({ '0.1': answer('vertrouwelijk antwoord') }), metadata: 'vertrouwelijke tekst' } })
      .where(eq(assessmentInstances.id, assessmentId))
    const warn = vi.spyOn(app.log, 'warn')
    const completed = makeState({ '0.1': answer('vertrouwelijk antwoord') }, { completedTasks: ['0'] })

    const res = await put(sam, assessmentId, completed, 1)

    expect(res.statusCode).toBe(200)
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 2, cachedState: completed })
    expect(warn).toHaveBeenCalledWith(
      { assessmentId, edits: 1, bytes: Number(res.raw.req.headers['content-length']), error: 'TypeError' },
      'Save could not be checked against its edits',
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('vertrouwelijk')
  })
})

describe('a group with two rows of the same number', () => {
  const twice = { '2.1': [{ _index: 0, '2.1.1': answer('een') }, { _index: 0, '2.1.1': answer('twee') }] }

  it('is refused on a save, and nothing is stored', async () => {
    const { sam, assessmentId } = await newAssessment({ '0.1': answer('een') })
    const warn = vi.spyOn(app.log, 'warn')

    const res = await put(sam, assessmentId, makeState(twice), 1)

    expect(res.statusCode).toBe(400)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.json().detail).toBe('Assessmentgegevens voldoen niet aan het verwachte formaat.')
    expect(await stored(assessmentId)).toMatchObject({ currentVersion: 1, cachedState: makeState({ '0.1': answer('een') }) })
    expect(warn).toHaveBeenCalledWith(
      { errors: 'data/answers/2.1 must NOT have rows with the same _index' },
      'Assessment state rejected: schema validation failed',
    )
  })

  it('is refused when an assessment is made from it', async () => {
    const { sam, project } = await ownedProject()

    const res = await create(sam, project.id, makeState(twice))

    expect(res.statusCode).toBe(400)
    expect(await db.select({ id: assessmentInstances.id }).from(assessmentInstances)).toEqual([])
  })
})
