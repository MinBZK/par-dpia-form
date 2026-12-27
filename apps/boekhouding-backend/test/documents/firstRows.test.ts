// An answer of a first row that a state holds outside that row, as a version
// that was rebuilt does, and where a browser finds it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { and, asc, eq, isNotNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { answerText, applyStateToDoc, readAnswer, removeInstance, setText, setValue, type AssessmentState } from '@overheid-assessment/sync'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentEdits, assessmentVersions } from '../../src/db/schema.js'
import { inFirstRows } from '../../src/documents/firstRows.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { base64, bytesOf, call, open, positionOf, replicaOf, updateOf, type Replica } from '../helpers/documentClient.js'
import { addMember, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, headersFor, put, stateOf, storedAssessment, storedDocument, URN } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

const IAMA = 'urn:nl:iama:2.0'

describe('a state with an answer of a first row outside that row', () => {
  const placed = (answers: Record<string, unknown>, urn = URN) => {
    const state = stateOf(answers, {}, urn)
    const result = inFirstRows(state) as typeof state
    expect(versionHash(result)).toBe(versionHash(state))
    expect(inFirstRows(result)).toBe(result)
    return result.answers
  }

  it.each([
    ['a group', { '16.1.1[0]': answer('A') }, { '16.1': [{ _index: 0, '16.1.1': answer('A') }] }],
    [
      'a group with rows, in their order',
      { '16.1': [{ _index: 3, '16.1.1': answer('B') }], '16.1.1[0]': answer('A') },
      { '16.1': [{ _index: 0, '16.1.1': answer('A') }, { _index: 3, '16.1.1': answer('B') }] },
    ],
    [
      'a row with other answers',
      { '16.1.1[0]': answer('A'), '16.1': [{ _index: 0, '16.1.3': answer('Hoog') }] },
      { '16.1': [{ _index: 0, '16.1.3': answer('Hoog'), '16.1.1': answer('A') }] },
    ],
    [
      'a group in another one',
      { '6.1': [{ _index: 0 }, { _index: 4 }], '6.1.1': [{ _index: 4 }], '6.1.1.1[0]': answer('A') },
      { '6.1': [{ _index: 0 }, { _index: 4 }], '6.1.1': [{ _index: 0, '6.1.1.1': answer('A') }, { _index: 4 }] },
    ],
    [
      'a row in another one than the first, which it stays in',
      { '6.1': [{ _index: 4 }], '3.1': [{ _index: 4 }], '6.1.1': [{ _index: 0, '6.1': 4 }], '6.1.1.1[0]': answer('A') },
      { '6.1': [{ _index: 4 }], '3.1': [{ _index: 4 }], '6.1.1': [{ _index: 0, '6.1': 4, '6.1.1.1': answer('A') }] },
    ],
    [
      'a repeatable question, which is a row itself',
      { '5.1.1[0]': answer('A'), '3.1': [{ _index: 0 }] },
      { '3.1': [{ _index: 0 }], '5.1': [{ _index: 0, '5.1.1': answer('A') }], '5.1.1': [{ _index: 0 }] },
    ],
    [
      'a question that follows the first row of a processing without other rows',
      { '3.1': [{ _index: 0 }, { _index: 4 }], '6.1.1': [{ _index: 4 }], '7.1.1[0]': answer('A') },
      { '3.1': [{ _index: 0 }, { _index: 4 }], '6.1.1': [{ _index: 4 }], '7.1': [{ _index: 0, '7.1.1': answer('A') }], '7.1.1': [{ _index: 0 }] },
    ],
    [
      'a processing that is loose itself, next to another one',
      { '3.1': [{ _index: 4 }], '3.1.1[0]': answer('Werving'), '5.1.1[0]': answer('A') },
      {
        '3.1': [{ _index: 0, '3.1.1': answer('Werving') }, { _index: 4 }],
        '5.1': [{ _index: 0, '5.1.1': answer('A') }],
        '5.1.1': [{ _index: 0 }],
      },
    ],
    [
      'a repeatable question that has the row',
      { '5.1.1[0]': answer('A'), '5.1.1': [{ _index: 0 }, { _index: 1, '5.1': 0 }] },
      { '5.1.1': [{ _index: 0 }, { _index: 1, '5.1': 0 }], '5.1': [{ _index: 0, '5.1.1': answer('A') }] },
    ],
  ])('has it in the row, for %s', (_what, answers, expected) => {
    expect(placed(answers)).toEqual(expected)
  })

  it('has it in the row of an image of an IAMA', () => {
    expect(placed({ '3.1.1.afbeeldingen.afbeelding[0]': answer('A') }, IAMA))
      .toEqual({ '3.1.1.afbeeldingen': [{ _index: 0, '3.1.1.afbeeldingen.afbeelding': answer('A') }] })
  })

  it('keeps the answer in the row when there are more, whatever comes first', () => {
    const inRow = [{ _index: 0, '2.1.1': answer('In de rij') }]
    const other = [{ _index: 0, '2.1.1': answer('Elders'), '16.1.1': answer('B') }]
    expect(placed({ '2.1.1[0]': answer('Los'), '1.2': other, '2.1': inRow }))
      .toEqual({ '1.2': [{ _index: 0 }], '16.1': [{ _index: 0, '16.1.1': answer('B') }], '2.1': inRow })
    expect(placed({ '2.1': inRow, '1.2': other, '2.1.1[0]': answer('Los') }))
      .toEqual({ '1.2': [{ _index: 0 }], '16.1': [{ _index: 0, '16.1.1': answer('B') }], '2.1': inRow })
  })

  it('has the answer in the row when it stands under the name of its question too', () => {
    expect(placed({ '2.1.1': [{ _index: 0, '2.1.1': answer('A') }] }))
      .toEqual({ '2.1.1': [{ _index: 0 }], '2.1': [{ _index: 0, '2.1.1': answer('A') }] })
  })

  it('takes the answer from the row of another group before a loose one', () => {
    expect(placed({ '2.1.1[0]': answer('Los'), '16.1': [{ _index: 0, '2.1.1': answer('Elders') }] }))
      .toEqual({ '16.1': [{ _index: 0 }], '2.1': [{ _index: 0, '2.1.1': answer('Elders') }] })
  })

  it.each([
    ['in its row', stateOf({ '16.1': [{ _index: 0, '16.1.1': answer('A') }] })],
    ['of a later row', stateOf({ '16.1.1[2]': answer('A'), '16.1': [{ _index: 1, '2.1.1': answer('B') }] })],
    ['that is the row itself', stateOf({ '1.actiepunten.tekst[0]': answer('A') }, {}, IAMA)],
    ['in a processing that is gone', stateOf({ '3.1': [{ _index: 4 }], '5.1.1[0]': answer('A') })],
    ['in a group whose processing is gone', stateOf({ '3.1': [{ _index: 4 }], '6.1': [{ _index: 4 }], '6.1.1.1[0]': answer('A') })],
    ['that follows a row that went', stateOf({ '6.1.1': [{ _index: 2, '6.1': 0 }], '7.1.1[0]': answer('A') })],
    ['in a row whose own processing is gone', stateOf({ '6.1.1': [{ _index: 0, '6.1': 7 }], '6.1.1.1[0]': answer('A') })],
    ['of a group whose name holds an answer', stateOf({ '16.1': answer('Oud'), '16.1.1[0]': answer('A') })],
    ['to a question that is not in the list', stateOf({ '99.1.1[0]': answer('A') })],
    ['without a value', stateOf({ '16.1.1[0]': 'A', '16.1': [null] })],
    ['in a list that is not known', stateOf({ '16.1.1[0]': answer('A') }, {}, 'urn:nl:anders:1.0')],
  ])('comes back as it is for an answer %s', (_what, state) => {
    expect(inFirstRows(state)).toBe(state)
  })

  it.each([[null], [undefined], ['text'], [{}], [{ metadata: { urn: URN } }], [{ metadata: { urn: URN }, answers: [] }]])(
    'comes back as it is when it is %j', (state) => { expect(inFirstRows(state)).toBe(state) },
  )

  it('keeps what is no row, and a name that means something else in JavaScript', () => {
    const state = JSON.parse(JSON.stringify(stateOf({ '16.1': [null], '16.1.1[0]': answer('A') })).replace('"16.1.1[0]"', '"__proto__":{"value":1},"16.1.1[0]"'))
    const { answers } = inFirstRows(state) as { answers: Record<string, unknown> }
    expect(Object.keys(answers).sort()).toEqual(['16.1', '__proto__'])
    expect(answers['16.1']).toEqual([{ _index: 0, '16.1.1': answer('A') }, null])
  })
})

/** What a form shows and changes: the address in the document, and how a page writes there. */
const FIELDS = [
  ['a group', 'dpia', URN, '16.1[0]/16.1.1', setText],
  ['a group in another one', 'dpia', URN, '6.1.1[0]/6.1.1.1', setValue],
  ['a question that follows a group in another one', 'dpia', URN, '7.1[0]/7.1.1', setText],
  ['a repeatable question', 'dpia', URN, '5.1[0]/5.1.1', setText],
  ['an image of an IAMA', 'iama', IAMA, '3.1.1.afbeeldingen[0]/3.1.1.afbeeldingen.afbeelding', setValue],
] as const

const servers = {} as Record<'leads' | 'follows' | 'without', FastifyInstance>
let sam: SeededUser
let noor: SeededUser
let projectId: string
let id: string

beforeAll(async () => {
  servers.leads = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
  servers.follows = await buildApp({ logger: false, documentsEnabled: true, documentLeads: false })
  servers.without = await buildApp({ logger: false, documentsEnabled: false })
  await Promise.all(Object.values(servers).map(server => server.ready()))
})

afterAll(async () => {
  await Promise.all(Object.values(servers).map(server => server.close()))
  await getJwks().close()
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
  await addMember(projectId, noor.id, 'editor')
})

async function make(assessmentType: string, state: unknown) {
  const res = await servers.leads.inject({
    method: 'POST', url: `/api/v1/projects/${projectId}/assessments`, headers: await headersFor(sam), payload: { assessmentType, state },
  })
  expect(res.statusCode).toBe(201)
  id = res.json().id
}

async function tab(user = noor): Promise<Replica> {
  const res = await open(servers.leads, user, id)
  expect(res.statusCode).toBe(200)
  return replicaOf(res.json())
}

async function sync(page: Replica, change?: (doc: Y.Doc) => void, user = noor) {
  const update = change && base64(updateOf(page.doc, change))
  const res = await call(servers.leads, user, id, '_sync', { ...positionOf(page), ...(update && { update }) })
  expect(res.json()).not.toHaveProperty('reason')
  expect(res.statusCode).toBe(200)
  Y.applyUpdate(page.doc, bytesOf(res.json().update))
  page.seq = res.json().seq
  return res.json()
}

async function save(server: keyof typeof servers, state: unknown) {
  const { currentVersion } = await storedAssessment(id)
  const res = await put(servers[server], sam, id, { state, expectedVersion: currentVersion, newVersion: true, changeDescription: 'Hersteld' })
  expect(res.statusCode).toBe(200)
}

const versionsOf = () => db.select().from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, id)).orderBy(asc(assessmentVersions.version))
const editsOf = () => db.select({ edit: assessmentEdits.id }).from(assessmentEdits)
  .innerJoin(assessmentVersions, eq(assessmentEdits.assessmentVersionId, assessmentVersions.id)).where(eq(assessmentVersions.assessmentInstanceId, id))

/** Every version is still what its hash says, and the last one what is stored. */
async function expectHistoryHolds() {
  const hashed = await db.select().from(assessmentVersions)
    .where(and(eq(assessmentVersions.assessmentInstanceId, id), isNotNull(assessmentVersions.contentHash)))
  for (const { version, contentHash } of hashed) expect(versionHash(await rebuildState(id, version)), `version ${version}`).toBe(contentHash)
  const last = (await versionsOf()).at(-1)!.version
  expect(versionHash(await rebuildState(id, last))).toBe(versionHash((await storedAssessment(id)).cachedState))
}

/** As the history has the version in which somebody filled this in, and nothing else. */
async function filledIn(type: string, urn: string, address: string, write: typeof setText | typeof setValue) {
  await make(type, stateOf({}, {}, urn))
  await sync(await tab(), doc => write(doc, address, 'Het eerste'))
  const { version } = (await versionsOf()).at(-1)!
  const old = await rebuildState(id, version) as AssessmentState
  const [group, field] = address.split('[0]/')
  expect(Object.keys(old.answers)).toEqual([`${field}[0]`])
  await save('leads', stateOf({ '1': answer('Later') }, {}, urn))
  return { old, group, field }
}

describe.each(FIELDS)('after a restore of the first answer in %s', (_what, type, urn, address, write) => {
  it.each(['leads', 'follows', 'without'] as const)('a page finds it in its row, when the server that restores it %s', async (server) => {
    const { old, group, field } = await filledIn(type, urn, address, write)
    await save(server, old)
    const before = { versions: await versionsOf(), edits: (await editsOf()).length }

    const page = await tab()

    expect(readAnswer(page.doc, address)).toMatchObject({ value: 'Het eerste' })
    expect(readAnswer(page.doc, `${field}[0]`)).toBeUndefined()
    expect(before).toEqual({ versions: await versionsOf(), edits: (await editsOf()).length })
    expect(versionHash((await storedAssessment(id)).cachedState)).toBe(versionHash(old))
    await expectHistoryHolds()

    // One more letter, as somebody types it at the end.
    await sync(page, (doc) => {
      if (write === setText) answerText(doc, address).insert('Het eerste'.length, '!')
      else write(doc, address, 'Het eerste!')
    })
    const { answers } = (await storedAssessment(id)).cachedState
    expect(answers[group]).toMatchObject([{ _index: 0, [field]: { value: 'Het eerste!' } }])
    expect(answers).not.toHaveProperty([`${field}[0]`])
    expect((await storedDocument(id))!.isUpToDate).toBe(true)
    await expectHistoryHolds()
  })

  it('a page that was open gets it in its row', async () => {
    const { old, field } = await filledIn(type, urn, address, write)
    const page = await tab()
    await save('leads', old)

    await sync(page)

    expect(readAnswer(page.doc, address)).toMatchObject({ value: 'Het eerste' })
    expect(readAnswer(page.doc, `${field}[0]`)).toBeUndefined()
    expect(Y.encodeStateVector(page.doc)).toEqual(Y.encodeStateVector((await storedDocument(id))!.doc))
  })
})

describe('a document that holds an answer of a first row outside that row', () => {
  const loose = stateOf({ '16.1.1[0]': answer('Het eerste') })

  // As it was stored before the server put such an answer in its row.
  beforeEach(async () => {
    await make('dpia', stateOf({}))
    await save('without', loose)
    await tab()
    const { state, generation } = (await storedDocument(id))!
    const doc = new Y.Doc()
    Y.applyUpdate(doc, state)
    doc.clientID = generation
    applyStateToDoc(doc, loose as unknown as AssessmentState, { isText: task => task === '16.1.1' })
    await db.update(assessmentDocuments).set({ state: Y.encodeStateAsUpdate(doc) })
    expect(readAnswer((await storedDocument(id))!.doc, '16.1.1[0]')).toMatchObject({ value: 'Het eerste' })
  })

  it('has it in the row once somebody opens it, and only the document changes', async () => {
    const before = [await storedAssessment(id), await versionsOf(), (await editsOf()).length]
    const page = await tab()
    expect(readAnswer(page.doc, '16.1[0]/16.1.1')).toMatchObject({ value: 'Het eerste' })
    expect(readAnswer(page.doc, '16.1.1[0]')).toBeUndefined()
    expect(await storedAssessment(id)).toEqual(before[0])
    expect([await versionsOf(), (await editsOf()).length]).toEqual(before.slice(1))
    const { seq } = (await storedDocument(id))!
    await tab()
    expect((await storedDocument(id))!.seq).toBe(seq)
  })

  it('has it in the row once somebody writes something else, which is all that the history names', async () => {
    const { doc, lineage, generation, seq } = (await storedDocument(id))!
    const page = replicaOf({ lineage: `${lineage}.${generation}`, seq, state: base64(Y.encodeStateAsUpdate(doc)) })
    const edits = (await editsOf()).length
    expect((await sync(page, doc => setText(doc, '18', 'Elders'))).dropped).toEqual([])
    expect((await editsOf()).length).toBe(edits + 1)
    expect((await storedAssessment(id)).cachedState.answers['16.1']).toMatchObject([{ '16.1.1': answer('Het eerste') }])
    expect(readAnswer(page.doc, '16.1[0]/16.1.1')).toMatchObject({ value: 'Het eerste' })
    await expectHistoryHolds()
  })

  it('keeps its history when that row goes later', async () => {
    const page = await tab()
    const res = await call(servers.leads, noor, id, 'rows', { ...positionOf(page), requestId: crypto.randomUUID(), group: '16.1' })
    expect(res.statusCode).toBe(200)
    Y.applyUpdate(page.doc, bytesOf(res.json().update))
    await sync(page, doc => removeInstance(doc, '16.1', 0))
    expect(Object.keys((await storedAssessment(id)).cachedState.answers)).toEqual(['16.1'])
    await expectHistoryHolds()
  })
})

it('a first row of another processing comes back in that one after a restore', async () => {
  const processings = { '3.1': [{ _index: 0 }, { _index: 4 }], '6.1': [{ _index: 0 }, { _index: 4 }] }
  await make('dpia', stateOf(processings))
  await save('without', stateOf({ ...processings, '6.1.1': [{ _index: 0, '6.1': 4, '6.1.1.1': answer('De afdeling') }] }))
  const old = await rebuildState(id, (await versionsOf()).at(-1)!.version)
  await save('leads', stateOf(processings))
  await save('leads', old)
  const { doc } = await tab()
  expect(readAnswer(doc, '6.1.1[0]/6.1.1.1')).toMatchObject({ value: 'De afdeling' })
  expect(readAnswer(doc, '6.1.1[0]/6.1')).toMatchObject({ raw: 4 })
  await expectHistoryHolds()
})
