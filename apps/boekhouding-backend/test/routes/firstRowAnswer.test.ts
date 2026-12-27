// The first row of a group exists without anyone adding it. What someone
// writes in it is content like any other answer: the save records it, raises
// the revision, and a version rebuilt from the edits holds it.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { asc, eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, type SeededUser } from '../helpers/fixtures.js'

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
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

async function team() {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const noor = await createUser({ displayName: 'Noor de Vries' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  await addMember(project.id, noor.id, 'editor')
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: makeState() },
  })
  expect(res.statusCode).toBe(201)
  return { sam, noor, assessmentId: res.json().id as string }
}

async function put(
  user: SeededUser,
  assessmentId: string,
  state: unknown,
  expectedVersion: number,
  extra: Record<string, unknown> = {},
) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload: { state, expectedVersion, ...extra },
  })
}

async function stored(assessmentId: string) {
  const [row] = await db
    .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  return row as { currentVersion: number; cachedState: any }
}

// Saves with the revision the server holds, so a test reads as a row of saves.
async function save(
  user: SeededUser,
  assessmentId: string,
  answers: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  const { currentVersion } = await stored(assessmentId)
  const res = await put(user, assessmentId, makeState(answers), currentVersion, extra)
  expect(res.statusCode).toBe(200)
  return res.json()
}

async function editsOf(assessmentId: string) {
  const rows = await db
    .select({
      version: assessmentVersions.version,
      fieldId: assessmentEdits.fieldId,
      editType: assessmentEdits.editType,
      newValue: assessmentEdits.newValue,
    })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version), asc(assessmentEdits.editedAt))
  return rows.filter(row => row.editType !== 'initial_state')
}

async function latestVersion(assessmentId: string) {
  const rows = await db
    .select({ version: assessmentVersions.version })
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  return Math.max(...rows.map(row => row.version))
}

// Every filled answer by the id the history names it with. A state holds an
// answer of a row inside that row or under a loose key, and never both ways.
function answersById(state: any) {
  const byId: Record<string, unknown> = {}
  for (const [key, value] of Object.entries<any>(state.answers ?? {})) {
    if (!Array.isArray(value)) {
      byId[key] = value
      continue
    }
    for (const row of value) {
      for (const [childKey, child] of Object.entries(row)) {
        if (childKey === '_index') continue
        const id = `${childKey}[${row._index}]`
        expect(byId).not.toHaveProperty([id])
        byId[id] = child
      }
    }
  }
  return byId
}

async function expectRebuildHoldsTheStoredAnswers(assessmentId: string) {
  const { cachedState } = await stored(assessmentId)
  const rebuilt = await rebuildState(assessmentId, await latestVersion(assessmentId))
  expect(answersById(rebuilt)).toEqual(answersById(cachedState))
}

const FIRST = `${URN}?=task_id=2.1.1&task_index=0`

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

describe('a first answer in the first row of a group', () => {
  it('is recorded and raises the revision', async () => {
    const { sam, assessmentId } = await team()

    const saved = await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
    })

    expect(saved.currentVersion).toBe(2)
    expect(await editsOf(assessmentId)).toEqual([
      { version: 2, fieldId: FIRST, editType: 'answer_change', newValue: answer('E-mailadres') },
    ])
    await expectRebuildHoldsTheStoredAnswers(assessmentId)
  })

  it('cannot be saved over by a colleague who has not seen it', async () => {
    const { sam, noor, assessmentId } = await team()

    // Both have revision 1 open. Sam writes in the first row of a group.
    const first = await put(sam, assessmentId, makeState({
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
    }), 1)
    expect(first.statusCode).toBe(200)

    // Noor saves something else from the state she opened.
    const second = await put(noor, assessmentId, makeState({ '0.1': answer('Van Noor') }), 1)

    expect(second.statusCode).toBe(409)
    expect(second.json().currentVersion).toBe(2)
    const { cachedState } = await stored(assessmentId)
    expect(cachedState.answers['2.1']).toEqual([{ _index: 0, '2.1.1': answer('E-mailadres') }])
    expect(cachedState.answers['0.1']).toBeUndefined()
  })
})

describe('a version rebuilt from the edits', () => {
  it('holds a first-row answer once after the row got company and the answer changed', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 1, '2.1.1': answer('Telefoon') }],
    })
    await expectRebuildHoldsTheStoredAnswers(assessmentId)
    // With rows to hold it, the answer is in its row as the stored state has it.
    expect(((await rebuildState(assessmentId, await latestVersion(assessmentId))) as any).answers)
      .toEqual((await stored(assessmentId)).cachedState.answers)

    await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('Adres') }, { _index: 1, '2.1.1': answer('Telefoon') }],
    })
    await expectRebuildHoldsTheStoredAnswers(assessmentId)

    await save(sam, assessmentId, {
      '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': answer('Telefoon') }],
    })
    await expectRebuildHoldsTheStoredAnswers(assessmentId)
    const rebuilt: any = await rebuildState(assessmentId, await latestVersion(assessmentId))
    expect(answersById(rebuilt)).toEqual({ '2.1.1[1]': answer('Telefoon') })
  })

  it('drops the answers of a first row that is removed', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') }],
    })
    await save(sam, assessmentId, {
      '2.1': [
        { _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') },
        { _index: 1, '2.1.1': answer('Telefoon') },
      ],
      // An answer with index 0 of another group stays where it is.
      '2.10': [{ _index: 0, '2.10.1': answer('Andere groep') }],
    })

    await save(sam, assessmentId, {
      '2.1': [{ _index: 1, '2.1.1': answer('Telefoon') }],
      '2.10': [{ _index: 0, '2.10.1': answer('Andere groep') }],
    })

    await expectRebuildHoldsTheStoredAnswers(assessmentId)
    const rebuilt: any = await rebuildState(assessmentId, await latestVersion(assessmentId))
    expect(answersById(rebuilt)).toEqual({
      '2.1.1[1]': answer('Telefoon'),
      '2.10.1[0]': answer('Andere groep'),
    })
  })

  it('holds the answers of the only row until they are emptied', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })

    // In a version of its own: within one, the two are one run and one row.
    await save(sam, assessmentId, { '0.1': answer('Naam') }, { newVersion: true })

    const [first, ...second] = (await editsOf(assessmentId)).map(edit => [edit.editType, edit.fieldId, edit.newValue])
    expect(first).toEqual(['answer_change', FIRST, answer('E-mailadres')])
    expect(second).toHaveLength(2)
    expect(second).toContainEqual(['answer_change', FIRST, null])
    expect(second).toContainEqual(['answer_change', `${URN}?=task_id=0.1`, answer('Naam')])
    await expectRebuildHoldsTheStoredAnswers(assessmentId)
  })
})

// The first row gets no edit when it comes. The answer to a question that is a
// row itself is then the sign that it is there.
describe('a version with rows that are answers', () => {
  const POINT = '1.actiepunten.tekst'
  const twoPoints = { [POINT]: [{ _index: 0 }, { _index: 1 }], [`${POINT}[0]`]: answer('Eerste'), [`${POINT}[1]`]: answer('Tweede') }
  const twoPurposes = {
    '5.1': [{ _index: 0, '5.1.1': answer('Eerste') }, { _index: 1, '5.1.1': answer('Tweede') }],
    '5.1.1': [{ _index: 0 }, { _index: 1, '5.1': 0 }],
  }
  const rebuilt = async (assessmentId: string) => ((await rebuildState(assessmentId, await latestVersion(assessmentId))) as any).answers

  it.each([['1.actiepunten.tekst', twoPoints], ['5.1.1', twoPurposes]])('names the first row too when there are more, for question %s', async (_question, answers) => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, answers)
    expect(await rebuilt(assessmentId)).toEqual(answers)
  })

  it('does not name it as long as it is the only one, or once it is gone', async () => {
    const { sam, assessmentId } = await team()
    const first = { [`${POINT}[0]`]: answer('Eerste') }
    await save(sam, assessmentId, first)
    expect(await rebuilt(assessmentId)).toEqual(first)

    await save(sam, assessmentId, twoPoints)
    const second = { [POINT]: [{ _index: 1 }], [`${POINT}[1]`]: answer('Tweede') }
    await save(sam, assessmentId, second)
    expect(await rebuilt(assessmentId)).toEqual(second)
  })
})

describe('restoring a version whose group has more rows', () => {
  it('records nothing when the content is what is stored already', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 1 }],
    })
    const running = await latestVersion(assessmentId)
    const before = await editsOf(assessmentId)

    const rebuilt: any = await rebuildState(assessmentId, running)
    const { currentVersion } = await stored(assessmentId)
    const restore = await put(sam, assessmentId, makeState(rebuilt.answers), currentVersion, {
      changeDescription: `Hersteld naar versie ${running}`,
      newVersion: true,
    })

    expect(restore.statusCode).toBe(200)
    expect(await editsOf(assessmentId)).toEqual(before)
    await expectRebuildHoldsTheStoredAnswers(assessmentId)
  })
})

describe('restoring a version with a first-row answer', () => {
  // The history sends the rebuilt state back as it is, and the editor then
  // saves the same answers inside their row again.
  it('records only what really changed, on the restore and on the save after it', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] })
    const withFirstRow = await latestVersion(assessmentId)
    await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
      '0.1': answer('Later erbij'),
    }, { newVersion: true })
    const before = (await editsOf(assessmentId)).length

    const rebuilt: any = await rebuildState(assessmentId, withFirstRow)
    expect(rebuilt.answers).toEqual({ '2.1.1[0]': answer('E-mailadres') })
    const { currentVersion } = await stored(assessmentId)
    const restore = await put(sam, assessmentId, makeState(rebuilt.answers), currentVersion, {
      changeDescription: `Hersteld naar versie ${withFirstRow}`,
      newVersion: true,
    })
    expect(restore.statusCode).toBe(200)

    const afterRestore = await editsOf(assessmentId)
    expect(afterRestore.slice(before).map(edit => [edit.fieldId, edit.newValue])).toEqual([
      [`${URN}?=task_id=0.1`, null],
    ])
    await expectRebuildHoldsTheStoredAnswers(assessmentId)

    await save(sam, assessmentId, {
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }],
      '0.2': answer('Na het herstel'),
    })

    expect((await editsOf(assessmentId)).slice(afterRestore.length).map(edit => [edit.fieldId, edit.newValue])).toEqual([
      [`${URN}?=task_id=0.2`, answer('Na het herstel')],
    ])
    await expectRebuildHoldsTheStoredAnswers(assessmentId)
  })
})

// A question can become a repeatable group after it was answered, and the
// other way round. The answer that goes or comes then is content like any
// other, whatever rows take its key.
describe('a key that changes between a plain answer and rows', () => {
  const KEY = `${URN}?=task_id=2.1`

  it('records both saves when an empty first row takes the key of an answer and an answer takes it back', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': answer('x') })

    // Each in a version of its own: within one, they are one run and one row.
    const toRows = await save(sam, assessmentId, { '2.1': [{ _index: 0 }] }, { newVersion: true })
    expect(toRows.currentVersion).toBe(3)
    await expectRebuildHoldsTheStoredAnswers(assessmentId)

    const toPlain = await save(sam, assessmentId, { '2.1': answer('y') }, { newVersion: true })
    expect(toPlain.currentVersion).toBe(4)
    await expectRebuildHoldsTheStoredAnswers(assessmentId)

    expect((await editsOf(assessmentId)).map(edit => [edit.editType, edit.fieldId, edit.newValue])).toEqual([
      ['answer_change', KEY, answer('x')],
      ['answer_change', KEY, null],
      ['answer_change', KEY, answer('y')],
    ])
  })

  it('rebuilds the rows that took the key of an answer, and the answer that took it back', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1': answer('x') })
    const rows = [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 1, '2.1.1': answer('Telefoon') }]

    await save(sam, assessmentId, { '2.1': rows })
    expect((await rebuildState(assessmentId, await latestVersion(assessmentId)) as any).answers).toEqual({ '2.1': rows })

    await save(sam, assessmentId, { '2.1': answer('y') })
    expect((await rebuildState(assessmentId, await latestVersion(assessmentId)) as any).answers).toEqual({ '2.1': answer('y') })
    expect((await editsOf(assessmentId)).slice(-3).map(edit => [edit.editType, edit.fieldId]).sort()).toEqual([
      ['answer_change', KEY],
      ['answer_change', `${URN}?=task_id=2.1.1&task_index=0`],
      ['instance_removed', `${URN}?=task_id=2.1&task_index=1`],
    ])
  })

  // Only an import or a call of the API puts rows under such a key.
  it('rebuilds the rows that took the key an answer of a row was held under', async () => {
    const { sam, assessmentId } = await team()
    await save(sam, assessmentId, { '2.1.1[1]': answer('los') })
    const rows = [{ _index: 1, '2.1.1.1': answer('in de rij') }]

    await save(sam, assessmentId, { '2.1.1[1]': rows })
    expect((await rebuildState(assessmentId, await latestVersion(assessmentId)) as any).answers).toEqual({ '2.1.1[1]': rows })

    await save(sam, assessmentId, { '2.1.1[1]': answer('weer los') })
    expect((await rebuildState(assessmentId, await latestVersion(assessmentId)) as any).answers).toEqual({ '2.1.1[1]': answer('weer los') })
  })
})

// A state can hold an answer of a row in two places, and a save from before
// answers were compared by their id recorded each place on its own. A version
// that is restored from such a history leaves the answer under a loose key,
// and the save after it moves the answer back into its row.
describe('a history in which a save names an answer for both places that held it', () => {
  async function record(by: SeededUser, assessmentId: string, version: number, edits: Array<[string, string, unknown, unknown]>, at: Date) {
    const [row] = await db.insert(assessmentVersions).values({ assessmentInstanceId: assessmentId, version, createdBy: by.id }).returning()
    await db.insert(assessmentEdits).values(edits.map(([editType, key, oldValue, newValue]) => ({
      assessmentVersionId: row.id,
      fieldId: `${URN}?=task_id=${key}`,
      editType,
      oldValue: oldValue as never,
      newValue: newValue as never,
      editedBy: by.id,
      editedAt: at,
    })))
  }

  it('rebuilds the answer that came back into its row with the row', async () => {
    const { sam, assessmentId } = await team()
    const twee = answer('twee')
    await record(sam, assessmentId, 2, [['answer_change', '5.1.1&task_index=0', null, twee]], new Date('2026-01-02T10:00:00Z'))
    await record(sam, assessmentId, 3, [['instance_added', '5.1&task_index=1', null, null]], new Date('2026-01-02T10:01:00Z'))
    await record(sam, assessmentId, 4, [
      ['instance_removed', '5.1&task_index=0', { '5.1.1': twee }, null],
      ['answer_change', '5.1.1&task_index=0', null, twee],
    ], new Date('2026-01-02T10:02:00Z'))
    await record(sam, assessmentId, 5, [
      ['answer_change', '5.1.1&task_index=0', twee, null],
      ['instance_added', '5.1&task_index=0', null, { '5.1.1': twee }],
      ['answer_change', '0.1', null, answer('nog iets')],
    ], new Date('2026-01-02T10:03:00Z'))

    expect((await rebuildState(assessmentId, 5) as any).answers).toEqual({
      '0.1': answer('nog iets'),
      '5.1': [{ _index: 0, '5.1.1': twee }, { _index: 1 }],
    })
  })
})
