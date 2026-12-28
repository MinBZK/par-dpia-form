// A state can name an answer of a row twice: inside the row and under a loose
// key, or in the rows of two groups. Readers that pick differently let an
// answer change without a line in the history. The server keeps one copy of
// what it is sent, so the history, a rebuilt version and a reload hold the
// same answers.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { asc, eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { config } from '../../src/config.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { flattenGroupedAnswers } from '../../../../packages/assessment-core/src/utils/groupedAnswers'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, type SeededUser } from '../helpers/fixtures.js'

let app: FastifyInstance
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'
const FIRST = `${URN}?=task_id=2.1.1&task_index=0`

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

function makeState(answers: Record<string, unknown> = {}) {
  return {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN },
    answers,
  }
}

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

async function create(user: SeededUser, projectId: string, answers: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/assessments`,
    headers: await headersFor(user),
    payload: { assessmentType: 'dpia', state: makeState(answers) },
  })
}

async function team(answers: Record<string, unknown> = {}) {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const noor = await createUser({ displayName: 'Noor de Vries' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  await addMember(project.id, noor.id, 'editor')
  const res = await create(sam, project.id, answers)
  expect(res.statusCode).toBe(201)
  return { sam, noor, assessmentId: res.json().id as string }
}

async function stored(assessmentId: string) {
  const [row] = await db
    .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  return row as { currentVersion: number; cachedState: any }
}

// Saves with the revision the server holds.
async function save(user: SeededUser, assessmentId: string, answers: Record<string, unknown>) {
  const { currentVersion } = await stored(assessmentId)
  const res = await app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state: makeState(answers), expectedVersion: currentVersion },
  })
  expect(res.statusCode).toBe(200)
  return res.json()
}

async function editsOf(assessmentId: string) {
  const rows = await db
    .select({
      fieldId: assessmentEdits.fieldId,
      editType: assessmentEdits.editType,
      oldValue: assessmentEdits.oldValue,
      newValue: assessmentEdits.newValue,
    })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version), asc(assessmentEdits.editedAt))
  return rows.filter(row => row.editType !== 'initial_state')
}

// What someone who opens the assessment gets on screen, and in an export.
const onScreen = (state: any) => ({ ...flattenGroupedAnswers(state.answers) })

// The places a state holds each answer in: a loose key or a row of a group.
function placesOf(state: any) {
  const places: Record<string, string[]> = {}
  for (const [key, value] of Object.entries<any>(state.answers)) {
    if (!Array.isArray(value)) {
      (places[key] ??= []).push('loose')
      continue
    }
    for (const row of value) {
      for (const childKey of Object.keys(row)) {
        if (childKey !== '_index') (places[`${childKey}[${row._index}]`] ??= []).push(key)
      }
    }
  }
  return places
}

async function expectOneReading(assessmentId: string) {
  const { cachedState } = await stored(assessmentId)
  for (const [id, places] of Object.entries(placesOf(cachedState))) expect(places, id).toHaveLength(1)

  const [{ version }] = await db
    .select({ version: assessmentVersions.version })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version))
    .then(rows => rows.slice(-1))
  const rebuilt: any = await rebuildState(assessmentId, version)
  expect(onScreen(rebuilt)).toEqual(onScreen(cachedState))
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

describe('a save that names an answer inside its row and under a loose key', () => {
  it('keeps the row and records nothing when the row is what it was', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    const before = await stored(assessmentId)
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
      '2.1.1[0]': answer('Ongezien gewijzigd'),
    })

    const after = await stored(assessmentId)
    expect(await editsOf(assessmentId)).toEqual(edits)
    expect(after.cachedState.answers).toEqual({ '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    expect(onScreen(after.cachedState)).toEqual({ '2.1.1[0]': answer('E-mailadres') })
    expect(after.currentVersion).toBe(before.currentVersion)
    await expectOneReading(assessmentId)
  })

  it('keeps the row when the stored state held the answer under its loose key', async () => {
    // A restored version leaves a first-row answer under its loose key.
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1.1[0]': answer('E-mailadres') })
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
      '2.1.1[0]': answer('Ongezien gewijzigd'),
    })

    expect(await editsOf(assessmentId)).toEqual(edits)
    expect(onScreen((await stored(assessmentId)).cachedState)).toEqual({ '2.1.1[0]': answer('E-mailadres') })
    await expectOneReading(assessmentId)
  })

  it('records the change of the row under the name of who saved it', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('Telefoon') }],
      '2.1.1[0]': answer('Ongezien gewijzigd'),
    })

    expect((await editsOf(assessmentId)).slice(edits.length)).toEqual([
      { fieldId: FIRST, editType: 'answer_change', oldValue: answer('E-mailadres'), newValue: answer('Telefoon') },
    ])
    expect(onScreen((await stored(assessmentId)).cachedState)).toEqual({ '2.1.1[0]': answer('Telefoon') })
    await expectOneReading(assessmentId)
  })

  it('says in the log which copy it left out, without the answer', async () => {
    const { sam, assessmentId } = await team()
    const warn = vi.spyOn(app.log, 'warn')

    await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
      '2.1.1[0]': answer('Ongezien gewijzigd'),
    })

    const lines = warn.mock.calls.map(call => JSON.stringify(call))
    expect(lines.some(line => line.includes('2.1.1[0]'))).toBe(true)
    expect(lines.some(line => line.includes('Ongezien gewijzigd'))).toBe(false)
    warn.mockRestore()
  })

  // A state can hold tens of thousands of copies, and a line in the log that
  // names each of them is hundreds of kilobytes.
  it('says in the log how many copies it left out, and where the first twenty of them were', async () => {
    const { sam, assessmentId } = await team()
    const warn = vi.spyOn(app.log, 'warn')
    const rows = Array.from({ length: 25 }, (_, index) => ({ _index: index, '2.1.1': answer(`rij ${index}`) }))
    const loose = Object.fromEntries(rows.map(row => [`2.1.1[${row._index}]`, answer('los')]))

    await save(sam, assessmentId, { '2.1': rows, ...loose })

    expect(warn.mock.calls.filter(call => call[1] === 'Assessment state held an answer more than once')).toEqual([
      [{ assessmentId, repeated: 25, places: rows.slice(0, 20).map(row => `2.1.1[${row._index}]`) }, 'Assessment state held an answer more than once'],
    ])
    warn.mockRestore()
  })

  it('says the same in the log when an assessment is made from such a state', async () => {
    const { sam } = await team()
    const [{ id: projectId }] = await db.select({ id: assessmentInstances.projectId }).from(assessmentInstances)
    const warn = vi.spyOn(app.log, 'warn')
    const rows = Array.from({ length: 21 }, (_, index) => ({ _index: index, '2.1.1': answer(`rij ${index}`) }))
    const loose = Object.fromEntries(rows.map(row => [`2.1.1[${row._index}]`, answer('los')]))

    expect((await create(sam, projectId, { '2.1': rows, ...loose })).statusCode).toBe(201)

    expect(warn.mock.calls.filter(call => call[1] === 'Initial assessment state held an answer more than once')).toEqual([
      [{ repeated: 21, places: rows.slice(0, 20).map(row => `2.1.1[${row._index}]`) }, 'Initial assessment state held an answer more than once'],
    ])
    warn.mockRestore()
  })
})

describe('a save that names an answer in the rows of two groups', () => {
  it('keeps the copy in the group nearest to the answer and records what changed', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    const edits = await editsOf(assessmentId)

    // In the order of the keys as sent, the shorter group comes last.
    await save(noor, assessmentId, {
      '2.10': [{ _index: 0, '2.1.1': answer('Uit een andere groep') }],
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
    })

    expect((await editsOf(assessmentId)).slice(edits.length)).toEqual([
      { fieldId: FIRST, editType: 'answer_change', oldValue: answer('E-mailadres'), newValue: answer('Uit een andere groep') },
    ])
    const { cachedState } = await stored(assessmentId)
    const [filled, empty] = [[{ _index: 0, '2.1.1': answer('Uit een andere groep') }], [{ _index: 0 }]]
    // A document in the lead has the answer of a first row in that row.
    expect(cachedState.answers).toEqual(config.documentLeads ? { '2.1': filled, '2.10': empty } : { '2.1': empty, '2.10': filled })
    await expectOneReading(assessmentId)
  })
})

// A row that comes or goes as a whole is one line in the history, with the
// answers of the row in it. An answer of that row that the other state holds
// somewhere else is not explained by that line.
describe('a save that moves an answer out of its row or into it while the row goes or comes', () => {
  const SECOND = `${URN}?=task_id=2.1.1&task_index=1`
  const firstRow = { _index: 0, '2.1.1': answer('E-mailadres') }

  it('records the new answer when the row goes and a loose key takes it over', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [firstRow, { _index: 1, '2.1.1': answer('Telefoon') }] })
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, { '2.1': [firstRow], '2.1.1[1]': answer('Ongezien gewijzigd') })

    const recorded = (await editsOf(assessmentId)).slice(edits.length)
    expect(recorded).toContainEqual(
      { fieldId: SECOND, editType: 'answer_change', oldValue: answer('Telefoon'), newValue: answer('Ongezien gewijzigd') },
    )
    expect(onScreen((await stored(assessmentId)).cachedState)).toEqual({
      '2.1.1[0]': answer('E-mailadres'),
      '2.1.1[1]': answer('Ongezien gewijzigd'),
    })
    await expectOneReading(assessmentId)
  })

  it('keeps the answer in a rebuilt version when the row goes and a loose key holds the same answer', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [firstRow, { _index: 1, '2.1.1': answer('Telefoon') }] })

    await save(noor, assessmentId, { '2.1': [firstRow], '2.1.1[1]': answer('Telefoon') })

    await expectOneReading(assessmentId)
  })

  it('records the change when the row comes with an answer that a loose key held', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [firstRow], '2.1.1[1]': answer('Telefoon') })
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, { '2.1': [firstRow, { _index: 1, '2.1.1': answer('Ongezien gewijzigd') }] })

    const recorded = (await editsOf(assessmentId)).slice(edits.length)
    expect(recorded).toContainEqual(
      { fieldId: SECOND, editType: 'answer_change', oldValue: answer('Telefoon'), newValue: answer('Ongezien gewijzigd') },
    )
    await expectOneReading(assessmentId)
  })

  it('holds the answers of a row that comes in a rebuilt version, when the history had that row already', async () => {
    // The assessment starts with the group, so a rebuilt version has its rows
    // to write a loose answer in before the row comes as a whole.
    const { noor, assessmentId } = await team({ '2.1': [firstRow] })
    await save(noor, assessmentId, { '2.1': [firstRow], '2.1.2[1]': answer('Medewerkers') })

    await save(noor, assessmentId, {
      '2.1': [firstRow, { _index: 1, '2.1.1': answer('Ongezien gewijzigd'), '2.1.2': answer('Medewerkers') }],
    })

    expect(onScreen((await stored(assessmentId)).cachedState)).toEqual({
      '2.1.1[0]': answer('E-mailadres'),
      '2.1.1[1]': answer('Ongezien gewijzigd'),
      '2.1.2[1]': answer('Medewerkers'),
    })
    await expectOneReading(assessmentId)
  })

  it('records the change when one row goes and the row of another group comes with its answer', async () => {
    const { sam, noor, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [firstRow, { _index: 1, '2.1.1': answer('Telefoon') }] })
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, {
      '2.1': [firstRow],
      '2.10': [{ _index: 0 }, { _index: 1, '2.1.1': answer('Ongezien gewijzigd') }],
    })

    const recorded = (await editsOf(assessmentId)).slice(edits.length)
    expect(recorded).toContainEqual(
      { fieldId: SECOND, editType: 'answer_change', oldValue: answer('Telefoon'), newValue: answer('Ongezien gewijzigd') },
    )
    await expectOneReading(assessmentId)
  })
})

describe('an assessment made from a state that names an answer twice', () => {
  it('starts with the copy in the row, in the state and in its first version', async () => {
    const { assessmentId } = await team({
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
      '2.1.1[0]': answer('Ongezien gewijzigd'),
    })

    const { cachedState } = await stored(assessmentId)
    expect(cachedState.answers).toEqual({ '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    await expectOneReading(assessmentId)
  })
})

describe('a stored state from before, with an answer in its row and under a loose key', () => {
  async function withBothCopies() {
    const context = await team()
    await save(context.sam, context.assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('In de rij') }],
    })
    const { cachedState } = await stored(context.assessmentId)
    cachedState.answers['2.1.1[0]'] = answer('Los, van eerder')
    await db
      .update(assessmentInstances)
      .set({ cachedState })
      .where(eq(assessmentInstances.id, context.assessmentId))
    return context
  }

  it('loses the loose copy on the next save, without a line in the history', async () => {
    const { noor, assessmentId } = await withBothCopies()
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('In de rij') }],
      '0.1': answer('Iets anders'),
    })

    expect((await editsOf(assessmentId)).slice(edits.length).map(edit => edit.fieldId)).toEqual([`${URN}?=task_id=0.1`])
    await expectOneReading(assessmentId)
  })

  it('has the answer of the row as the old value of a change', async () => {
    const { noor, assessmentId } = await withBothCopies()
    const edits = await editsOf(assessmentId)

    await save(noor, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('Nieuw') }] })

    expect((await editsOf(assessmentId)).slice(edits.length)).toEqual([
      { fieldId: FIRST, editType: 'answer_change', oldValue: answer('In de rij'), newValue: answer('Nieuw') },
    ])
    await expectOneReading(assessmentId)
  })
})
