// The time of an edit says when it was stored, so that a rebuild replays the
// edits of a version in the order in which they were.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { asc, count, eq, sql } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { assessmentEditAuthors, assessmentEdits, assessmentInstances, assessmentVersions } from '../src/db/schema.js'
import { compareContent, lockRevision, storeContent } from '../src/utils/contentWrite.js'
import { rebuildState } from '../src/utils/rebuildState.js'
import { editAuthors, versionAuthorNames } from '../src/utils/versionAuthors.js'
import { versionHash } from '../src/utils/versionHash.js'
import type { Transaction } from '../src/utils/versionClosing.js'
import { createAssessment, createProject, createUser, type SeededUser } from './helpers/fixtures.js'
import { answer, stateOf } from './helpers/savesClient.js'
import { getJwks } from './helpers/testContext.js'
import { truncateAll } from './helpers/testDb.js'

const log = { info() {}, warn() {}, error() {} } as never
const START = stateOf({ '0.1': answer('begin') })

let sam: SeededUser
let noor: SeededUser
let assessmentId: string

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  const { id: projectId } = await createProject(sam.id)
  assessmentId = (await createAssessment(projectId, sam.id, { cachedState: START })).id
  const [{ id }] = await db.insert(assessmentVersions).values({ assessmentInstanceId: assessmentId, version: 1, createdBy: sam.id, closedAt: sql`now()` }).returning()
  await db.insert(assessmentEdits).values({ assessmentVersionId: id, fieldId: '__initial__', editType: 'initial_state', newValue: START, editedBy: sam.id })
})

afterAll(async () => {
  await getJwks().close()
})

/** Stores an answer on whatever revision the assessment is, as a request does that names none. */
async function store(tx: Transaction, { id: userId }: SeededUser, value: string, field = '0.1') {
  const [{ revision, held }] = await tx
    .select({ revision: assessmentInstances.currentVersion, held: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
    .for('update')
  const write = { assessmentId, userId, revision }
  await lockRevision(tx, write)
  await storeContent(tx, write, compareContent(held, stateOf({ ...held.answers, [field]: answer(value) }), { assessmentId, userId, bytes: NaN, log }))
}

const editsOf = (version: number) => db
  .select({ id: assessmentEdits.id, value: sql<string>`${assessmentEdits.newValue} ->> 'value'`, at: sql<string>`${assessmentEdits.editedAt}::text` })
  .from(assessmentEdits)
  .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
  .where(eq(assessmentVersions.version, version))
  .orderBy(asc(assessmentEdits.editedAt), asc(assessmentEdits.id))

async function expectInOrder(values: string[]) {
  const edits = await editsOf(2)
  expect(edits.map(({ value }) => value)).toEqual(values)
  expect(new Set(edits.map(({ at }) => at)).size).toBe(values.length)
  expect(versionHash(await rebuildState(assessmentId, 2))).toBe(versionHash(stateOf({ '0.1': answer(values.at(-1)) })))
}

it('the edits of a save have one time, also when it has a lot of them', async () => {
  const state = (value: string) => stateOf({
    '2.1': Array.from({ length: 4_000 }, (_, _index) => ({ _index, ...Object.fromEntries([1, 2, 3, 4].map(n => [`2.1.${n}`, answer(value)])) })),
  })
  await db.update(assessmentInstances).set({ cachedState: state('eerst') })
  await db.transaction(async (tx) => {
    const write = { assessmentId, userId: sam.id, revision: 1 }
    await storeContent(tx, write, compareContent(state('eerst'), state('dan'), { ...write, bytes: NaN, log }))
  })
  const edits = await editsOf(2)
  expect(edits).toHaveLength(16_000)
  expect(new Set(edits.map(({ at }) => at)).size).toBe(1)
})

describe('the edits of a version have the order in which they were stored', () => {
  it('when one transaction stores the work of several people', async () => {
    const values = Array.from({ length: 12 }, (_, n) => `keer ${n}`)
    await db.transaction(async (tx) => {
      for (const [n, value] of values.entries()) await store(tx, n % 2 ? noor : sam, value)
    })
    await expectInOrder(values)
  })

  it('when a transaction that began first is stored last', async () => {
    await db.transaction(tx => store(tx, sam, 'eerst'))
    await db.transaction(async (early) => {
      await early.execute(sql`select 1`)
      await db.transaction(tx => store(tx, noor, 'dan'))
      await store(early, sam, 'als laatste')
    })
    await expectInOrder(['eerst', 'dan', 'als laatste'])
  })

  it('when the clock goes back', async () => {
    await db.transaction(tx => store(tx, sam, 'eerst'))
    await db.update(assessmentEdits).set({ editedAt: sql`now() + interval '1 hour'` })
    await db.transaction(tx => store(tx, noor, 'dan'))
    await db.transaction(tx => store(tx, sam, 'als laatste'))
    await expectInOrder(['eerst', 'dan', 'als laatste'])
  })

  it('with a server of an earlier release beside this one, which writes the start of its transaction', async () => {
    const earlier = async (value: string) => db.transaction(async (tx) => {
      const [{ id }] = await tx.select({ id: assessmentVersions.id }).from(assessmentVersions).where(eq(assessmentVersions.version, 2))
      const fieldId = 'urn:nl:dpia:3.0?=task_id=0.1'
      await tx.insert(assessmentEdits).values({ assessmentVersionId: id, fieldId, oldValue: null, newValue: answer(value), editedBy: noor.id })
      await tx.update(assessmentInstances).set({ cachedState: stateOf({ '0.1': answer(value) }), currentVersion: sql`current_version + 1` })
    })
    await db.transaction(tx => store(tx, sam, 'hier'))
    await earlier('daar')
    await db.transaction(tx => store(tx, sam, 'hier weer'))
    await earlier('en daar weer')
    await expectInOrder(['hier', 'daar', 'hier weer', 'en daar weer'])
  })
})

describe('people who type in one text', () => {
  const TEXT = '2.3'
  const together = () => db
    .select({
      value: sql<string>`${assessmentEdits.newValue} ->> 'value'`,
      names: sql<string[]>`(select json_agg(author ->> 'displayName') from json_array_elements(${editAuthors}) author)`,
      joinedLater: sql<boolean>`(select bool_and(joined_at > ${assessmentEdits.editedAt}) from assessment_edit_authors where assessment_edit_id = ${assessmentEdits.id})`,
      ofVersion: versionAuthorNames,
    })
    .from(assessmentEdits)
    .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id))
    .where(eq(assessmentVersions.version, 2))
    .orderBy(asc(assessmentEdits.editedAt))

  it('are both named when one transaction stores the work of both', async () => {
    await db.transaction(async (tx) => {
      await store(tx, sam, 'Wij leggen vast', TEXT)
      await store(tx, noor, 'Wij leggen vast wie', TEXT)
      await store(tx, sam, 'Wij leggen vast wie er belt', TEXT)
    })
    expect(await together()).toEqual([{ value: 'Wij leggen vast wie er belt', names: ['Sam', 'Noor'], joinedLater: true, ofVersion: ['Sam', 'Noor'] }])
  })

  it('are both named in every row of a save with a lot of them', async () => {
    const rows = 22_000
    const state = (value: string) => stateOf({ '5.1': Array.from({ length: rows }, (_, _index) => ({ _index, '5.1.1': answer(value) })) })
    const values = ['Wij leggen', 'Wij leggen vast', 'Wij leggen vast wie']
    await db.update(assessmentInstances).set({ cachedState: state(values[0]) })
    await db.transaction(async (tx) => {
      for (const [n, { id: userId }] of [sam, noor].entries()) {
        const change = compareContent(state(values[n]), state(values[n + 1]), { assessmentId, userId, bytes: NaN, log })
        await storeContent(tx, { assessmentId, userId, revision: n + 1 }, change)
      }
    })
    const held = await db
      .select({ value: sql`${assessmentEdits.newValue} ->> 'value'`, began: assessmentEdits.editedBy, joined: assessmentEditAuthors.userId, count: count() })
      .from(assessmentEdits)
      .leftJoin(assessmentEditAuthors, eq(assessmentEditAuthors.assessmentEditId, assessmentEdits.id))
      .where(eq(assessmentEdits.editType, 'answer_change'))
      .groupBy(sql`1`, assessmentEdits.editedBy, assessmentEditAuthors.userId)
    expect(held).toEqual([{ value: values[2], began: sam.id, joined: noor.id, count: rows }])
  })

  // Noor comes first by name, so her place shows that her time is the later one.
  it('are named in the order in which they came when the clock went back', async () => {
    await db.transaction(tx => store(tx, sam, 'Wij leggen vast', TEXT))
    await db.update(assessmentVersions).set({ createdBy: noor.id, createdAt: sql`now() + interval '2 hours'` }).where(eq(assessmentVersions.version, 2))
    await db.update(assessmentEdits).set({ editedAt: sql`now() + interval '1 hour'` }).where(eq(assessmentEdits.editType, 'answer_change'))
    await db.transaction(tx => store(tx, noor, 'Wij leggen vast wie', TEXT))
    expect(await together()).toEqual([{ value: 'Wij leggen vast wie', names: ['Sam', 'Noor'], joinedLater: true, ofVersion: ['Sam', 'Noor'] }])
  })

  it('have a row each when a minute lies between them, also with an edit that lies ahead of the clock', async () => {
    await db.transaction(tx => store(tx, sam, 'Wij leggen vast', TEXT))
    await db.update(assessmentEdits)
      .set({ editedAt: sql`now() + interval '1 hour'`, continuedAt: sql`now() - interval '61 seconds'` })
      .where(eq(assessmentEdits.editType, 'answer_change'))
    await db.transaction(tx => store(tx, noor, 'Wij leggen vast wie', TEXT))
    expect((await together()).map(({ value, names }) => [value, names])).toEqual([['Wij leggen vast', ['Sam']], ['Wij leggen vast wie', ['Noor']]])
  })
})
