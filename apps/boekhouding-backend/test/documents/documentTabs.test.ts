// Pages of two people that write in one document over the API against Postgres,
// while requests and answers get lost and an older page or a restore saves the
// whole assessment in between. After every step the document and the stored
// state say the same, nothing that somebody typed is lost or there twice, and
// no row is left of one that went.
import * as fc from 'fast-check'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { asc, eq, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { addInstance, readAnswer, setText, type AssessmentState } from '@overheid-assessment/sync'
import { settingsFrom } from '../../../../packages/assessment-sync/test/helpers/property.js'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentInstances, assessmentVersions } from '../../src/db/schema.js'
import { catchUp } from '../../src/documents/documentCodec.js'
import { inFirstRows } from '../../src/documents/firstRows.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { validateState } from '../../src/utils/validateState.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { open } from '../helpers/documentClient.js'
import { addMember, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, headersFor, put, stateOf, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import {
  AROUND,
  aroundIn,
  charactersIn,
  charactersInTexts,
  markerIn,
  NESTED,
  newCharacter,
  ROWS,
  rowsIn,
  startCharacters,
  Tab,
  type Change,
  type Loss,
} from '../helpers/tabs.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

const START = stateOf({
  '1.1': answer('een tekst om in te werken'),
  [ROWS]: [
    { _index: 0, '16.1.1': answer('de eerste rij') },
    { _index: 3, '16.1.1': answer('een andere rij'), '16.1.3': answer('keuze 0') },
  ],
  [AROUND]: [{ _index: 0 }, { _index: 3 }, { _index: 8 }],
  // Row 8 is in the first one, and the one with number 8 has none.
  [NESTED]: [
    { _index: 0, '6.1.1.1': answer('keuze 1') },
    { _index: 3 },
    { _index: 5, '6.1': 3, '6.1.1.1': answer('keuze 2') },
    { _index: 8, '6.1': 0, '6.1.1.1': answer('keuze 0') },
  ],
})
// The answer of row 3 in a second place. A save leaves only one, but a state
// that was stored before that can have both.
const COPY = '16.1.1[3]'

const servers = {} as Record<'leads' | 'alsoLeads' | 'follows' | 'without', FastifyInstance>
type Server = keyof typeof servers

beforeAll(async () => {
  servers.leads = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
  servers.alsoLeads = await buildApp({ logger: false, documentsEnabled: true, documentLeads: true })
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
})

// Two people for each run, as there is a limit to the requests of one person.
async function people(): Promise<{ sam: SeededUser; noor: SeededUser; projectId: string }> {
  const sam = await createUser({ displayName: 'Sam' })
  const noor = await createUser({ displayName: 'Noor' })
  const projectId = (await createProject(sam.id)).id
  // Both owners, because a version of one's own takes that role.
  for (const { id } of [sam, noor]) await addMember(projectId, id, 'owner')
  return { sam, noor, projectId }
}

const at = fc.nat(9_999)
const tab = fc.nat(9)
const loss = fc.oneof(
  { weight: 6, arbitrary: fc.constant<Loss>('nothing') },
  { weight: 4, arbitrary: fc.constantFrom<Loss>('request', 'answer', 'nothing, and it is sent twice') },
)
const saver = fc.constantFrom<Server>('leads', 'alsoLeads', 'follows', 'without')

const step = fc.oneof(
  { weight: 20, arbitrary: fc.record({ does: fc.constant('types' as const), tab, at }) },
  { weight: 8, arbitrary: fc.record({ does: fc.constantFrom('erases' as const, 'chooses' as const, 'removes a row' as const), tab, at }) },
  { weight: 12, arbitrary: fc.record({ does: fc.constant('sends' as const), tab, loss }) },
  { weight: 4, arbitrary: fc.record({ does: fc.constant('pulls' as const), tab }) },
  { weight: 10, arbitrary: fc.record({ does: fc.constant('relays' as const), tab, to: tab }) },
  { weight: 4, arbitrary: fc.record({ does: fc.constantFrom('adds a row' as const, 'fills in' as const), tab, at, loss }) },
  { weight: 4, arbitrary: fc.record({ does: fc.constant('all send at the same moment' as const), saves: fc.boolean(), at }) },
  { weight: 3, arbitrary: fc.record({ does: fc.constantFrom('reloads' as const, 'is duplicated' as const), tab, loss }) },
  { weight: 3, arbitrary: fc.record({ does: fc.constant('saves the whole assessment' as const), at, server: saver, opens: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ does: fc.constant('restores a version' as const), at, server: saver }) },
  { weight: 1, arbitrary: fc.record({ does: fc.constantFrom('loses the stored document' as const, 'writes a value under a text' as const) }) },
  { weight: 2, arbitrary: fc.record({ does: fc.constant('has an answer in two places' as const) }) },
)
type Step = typeof step extends fc.Arbitrary<infer S> ? S : never

const rowsOf = (state: AssessmentState, group: string) => (state.answers[group] ?? []) as { _index: number }[]

/** What is stored now, after a look at whether it all says the same. */
async function look(assessmentId: string) {
  const { cachedState, currentVersion } = await storedAssessment(assessmentId)
  expect(validateState(cachedState).valid).toBe(true)
  const document = (await storedDocument(assessmentId))!
  const { isUpToDate, revision } = document
  // Behind only after a save by a server without documents.
  if (revision === currentVersion) expect(isUpToDate).toBe(true)
  // What the next request finds.
  const { doc } = catchUp(document, cachedState) as { doc: Y.Doc }

  const characters = charactersIn(JSON.stringify(cachedState.answers))
  expect(new Set(characters).size, 'a character stands there twice').toBe(characters.length)

  const versions = await db
    .select()
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version))
  for (const { version, contentHash, contentUrn } of versions) {
    if (contentHash !== null) expect(versionHash(await rebuildState(assessmentId, version), contentUrn), `version ${version}`).toBe(contentHash)
  }
  const latest = versions.at(-1)!.version
  expect(versionHash(await rebuildState(assessmentId, latest)), 'the last version').toBe(versionHash(cachedState))

  // The document has the answers of first rows in those rows, a rebuilt version need not.
  const placed = inFirstRows(cachedState) as AssessmentState
  expect(looseIn(doc).filter(({ address }) => address.endsWith('[0]'))).toEqual([])
  const rows = new Set([ROWS, AROUND, NESTED].flatMap(group => rowsOf(placed, group).map(({ _index }) => `${group}[${_index}]`)))
  return { cachedState, placed, currentVersion, isBehind: revision !== currentVersion, doc, characters, rows, latest }
}
type Stored = Awaited<ReturnType<typeof look>>

const sorted = (items: Iterable<string | number>) => [...items].sort()

/** What a step stored. */
interface Outcome {
  changes?: Change[]
  characters?: string[]
  /** What the server itself did for it. */
  did?: (doc: Y.Doc) => void
  /** The changes came in at the same moment, in an order that nobody knows. */
  atOnce?: boolean
}

/** The rows of a document, without the ones in a row that is gone. */
function rowsKept(doc: Y.Doc): Set<string> {
  const around = rowsIn(doc, AROUND)
  return new Set([
    ...rowsIn(doc, ROWS).map(row => `${ROWS}[${row}]`),
    ...around.map(row => `${AROUND}[${row}]`),
    ...rowsIn(doc, NESTED).filter(row => around.includes(aroundIn(doc, row))).map(row => `${NESTED}[${row}]`),
  ])
}

/**
 * The rows without a marker that a form shows because there is no other, and
 * that hold an answer. Under the number of a row that was in another one, that
 * is the answer of the row that went.
 */
function firstRowsWritten(doc: Y.Doc): string[] {
  const nested = rowsIn(doc, NESTED).map(row => aroundIn(doc, row))
  const shown = [
    ...(rowsIn(doc, ROWS).length === 0 ? [`${ROWS}[0]`] : []),
    ...rowsIn(doc, AROUND).filter(row => !nested.includes(row)).map(row => `${NESTED}[${row}]`)
      .filter(row => !doc.getMap('answers')._map.has(`${row}/6.1`)),
  ]
  const fields = ['16.1.1', '16.1.2', '16.1.3', '6.1.1.1']
  return shown.filter(row => fields.some(field => readAnswer(doc, `${row}/${field}`) !== undefined))
}

/** The values in these rows. */
function valuesIn(doc: Y.Doc, rows: ReadonlySet<string>): Record<string, unknown> {
  const addresses = [...doc.getMap('answers').keys()].filter(address => rows.has(address.split('/')[0]))
  return Object.fromEntries(addresses.sort().flatMap((address) => {
    const held = readAnswer(doc, address)
    return held?.kind === 'value' ? [[address, held.value]] : []
  }))
}

/** Answers outside their row, each with their place in it. */
const looseIn = (doc: Y.Doc) => [...doc.getMap('answers').keys()].flatMap((address) => {
  const [, task, group, row] = /^((.+)\.\d+)\[(\d+)\]$/.exec(address) ?? []
  return task === undefined ? [] : [{ address, inRow: `${group}[${row}]/${task}` }]
})

/** What was stored, with this in it and nothing else. */
function expectAfter(before: Stored, now: Stored, { changes = [], characters = [], did, atOnce = false }: Outcome) {
  const merged = new Y.Doc()
  Y.applyUpdate(merged, Y.encodeStateAsUpdate(before.doc))
  merged.clientID = before.doc.clientID
  for (const { update } of changes) Y.applyUpdate(merged, update)
  if (did) merged.transact(() => { did(merged) })
  const first = firstRowsWritten(merged).filter(row => !atOnce || now.rows.has(row))
  for (const row of first) merged.getMap('instances').set(row, true)

  const rows = rowsKept(merged)
  expect(sorted(now.rows)).toEqual(sorted(rows))

  // Of a row that went and came back, the order of the requests says what is in it.
  const same = new Set([...rows].filter(row => !(atOnce && first.includes(row))
    && (!before.rows.has(row) || isDeepStrictEqual(markerIn(before.doc, row), markerIn(now.doc, row)))))
  expect(valuesIn(now.doc, same)).toEqual(valuesIn(merged, same))
  // An answer that is written in its row stands nowhere else any more.
  const replaced = looseIn(before.doc).filter(({ inRow }) => !isDeepStrictEqual(readAnswer(before.doc, inRow), readAnswer(merged, inRow)))
  for (const { address } of replaced) expect(readAnswer(now.doc, address)).toBeUndefined()
  const gone = new Set(replaced.flatMap(({ address }) => charactersIn(JSON.stringify(readAnswer(before.doc, address)))))

  const isSame = (row: number | undefined) => row === undefined || same.has(`${ROWS}[${row}]`)
  const charactersOf = ({ placed }: Stored) => charactersIn(JSON.stringify({
    ...placed.answers, [ROWS]: rowsOf(placed, ROWS).filter(({ _index }) => isSame(_index)),
  }))
  // A page can take away the row that it typed in, all in one request.
  const held = new Set(charactersInTexts(merged))
  const typed = changes.flatMap(({ typed }) => (typed && isSame(typed.row) && held.has(typed.character) ? [typed.character] : []))
  expect(sorted(charactersOf(now))).toEqual(sorted([...charactersOf(before).filter(character => !gone.has(character)), ...typed, ...characters]))
}

/** The state as a page that works without the document sends it, after one more character. */
function typedInState(state: AssessmentState, at: number): { state: unknown; character: string } {
  const character = newCharacter()
  const { value } = state.answers['1.1'] as { value: string }
  const from = at % (value.length + 1)
  return { character, state: { ...state, answers: { ...state.answers, '1.1': answer(value.slice(0, from) + character + value.slice(from)) } } }
}

async function run(steps: Step[]) {
  startCharacters()
  const { sam, noor, projectId } = await people()
  const created = await servers.leads.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: START },
  })
  const id: string = created.json().id
  const tabs = [new Tab(servers.leads, sam, id), new Tab(servers.leads, noor, id), new Tab(servers.alsoLeads, sam, id)]
  for (const page of tabs) await page.open()
  const tabAt = (n: number) => tabs[n % tabs.length]
  const rowsGiven = new Map<string, number>()

  let before = await look(id)
  const save = (server: Server, user: SeededUser, state: unknown, more = {}) =>
    put(servers[server], user, id, { state, expectedVersion: before.currentVersion, ...more })

  // Gives back nothing for a save of the whole assessment, which is compared here.
  const play = async (step: Step): Promise<Outcome | undefined> => {
    switch (step.does) {
      case 'types':
        tabAt(step.tab).typeSomewhere(step.at)
        return {}
      case 'erases':
        tabAt(step.tab).erase(step.at)
        return {}
      case 'chooses':
        tabAt(step.tab).choose(step.at)
        return {}
      case 'removes a row':
        tabAt(step.tab).removeRow(step.at)
        return {}
      case 'relays':
        tabAt(step.tab).relayTo(tabAt(step.to))
        return {}
      case 'pulls':
        await tabAt(step.tab).pull()
        return {}
      case 'sends': return { changes: await tabAt(step.tab).send(step.loss) }
      case 'reloads': return { changes: await tabAt(step.tab).reload(step.loss) }
      case 'is duplicated':
        if (tabs.length < 6) tabs.push(await tabAt(step.tab).duplicate())
        return {}
      case 'adds a row': {
        const added = await tabAt(step.tab).addRow(randomUUID(), step.at, step.loss)
        if (added === undefined) return {}
        const { requestId, group, parent, index } = added
        const earlier = rowsGiven.get(requestId)
        if (earlier !== undefined) {
          expect(index).toBe(before.rows.has(`${group}[${earlier}]`) ? earlier : undefined)
          return {}
        }
        if (parent !== undefined && !before.rows.has(`${AROUND}[${parent}]`)) {
          expect(index).toBeUndefined()
          return {}
        }
        expect(rowsIn(before.doc, group)).not.toContain(index)
        expect([...rowsGiven.values()]).not.toContain(index)
        rowsGiven.set(requestId, index!)
        return {
          did(doc) {
            const isEmpty = !rowsIn(doc, group).some(row => parent === undefined || aroundIn(doc, row) === parent)
            if (isEmpty) addInstance(doc, group, parent ?? 0)
            if (parent !== undefined) doc.getMap('answers').set(`${NESTED}[${index}]/6.1`, { r: parent })
            addInstance(doc, group, index!)
          },
        }
      }
      case 'fills in': {
        const filled = await tabAt(step.tab).fill(step.at, step.loss)
        return filled ? { characters: [filled.character], did(doc) { setText(doc, filled.address, filled.character) } } : {}
      }
      case 'all send at the same moment': {
        const { state, character } = typedInState(before.cachedState, step.at)
        const [saved, ...sent] = await Promise.all([
          step.saves ? save('alsoLeads', noor, state) : undefined,
          ...tabs.map(page => page.send('nothing')),
        ])
        // The save is of what was there before, so it goes first or not at all.
        if (saved) expect([200, 409]).toContain(saved.statusCode)
        return { changes: sent.flat(), characters: saved?.statusCode === 200 ? [character] : [], atOnce: true }
      }
      case 'saves the whole assessment': {
        const { state } = typedInState(before.cachedState, step.at)
        expect((await save(step.server, noor, state, step.opens && { newVersion: true })).statusCode).toBe(200)
        expect(versionHash((await storedAssessment(id)).cachedState)).toBe(versionHash(state))
        return undefined
      }
      case 'restores a version': {
        const state = await rebuildState(id, 1 + step.at % before.latest)
        const res = await save(step.server, noor, state, { newVersion: true, changeDescription: 'Hersteld' })
        expect(res.statusCode).toBe(200)
        expect(versionHash((await storedAssessment(id)).cachedState)).toBe(versionHash(state))
        return undefined
      }
      case 'writes a value under a text': {
        const page = new Tab(servers.leads, sam, id)
        await page.open()
        expect(await page.hideUnderText()).toBe(422)
        return {}
      }
      case 'has an answer in two places': {
        const { cachedState } = before
        if (!before.rows.has(`${ROWS}[3]`)) return {}
        await db
          .update(assessmentInstances)
          .set({ cachedState: { ...cachedState, answers: { ...cachedState.answers, [COPY]: answer('van elders') } } })
          .where(eq(assessmentInstances.id, id))
        return undefined
      }
      case 'loses the stored document':
        await db.update(assessmentDocuments).set({ state: sql`'\\x01'::bytea` }).where(eq(assessmentDocuments.assessmentInstanceId, id))
        expect((await open(servers.leads, sam, id)).statusCode).toBe(200)
        return {}
    }
  }

  for (const step of steps) {
    const outcome = await play(step)
    const now = await look(id)
    if (outcome !== undefined) expectAfter(before, now, outcome)
    before = now
  }

  // Everything arrives in the end, also what waited for the work of somebody else.
  let startedOver = false
  while (tabs.some(({ waiting }) => waiting.length > 0)) {
    let isStuck = true
    for (const page of tabs) {
      const waited = page.waiting
      const changes = await page.send('nothing')
      if (page.waiting !== waited) isStuck = false
      const now = await look(id)
      expectAfter(before, now, { changes })
      before = now
    }
    if (!isStuck) continue
    // Pages that build on unstored work of each other wait for each other, and start over after a while.
    const isAhead = tabs.some(({ relayed }) => relayed.some(({ isStored }) => !isStored))
    expect(isAhead && !startedOver, 'a page has something that the server does not take').toBe(true)
    startedOver = true
    const opened = await Promise.all(tabs.map(page => page.fetch()))
    tabs.forEach((page, n) => { page.show(opened[n], true) })
  }
  // What a server without documents saved last comes along with the next open, not with a pull.
  expect((await open(servers.leads, sam, id)).statusCode).toBe(200)
  for (const page of tabs) {
    await page.pull()
    await page.pull()
    expect(page.page.doc.store.pendingStructs).toBeNull()
    expect(sorted(charactersInTexts(page.page.doc))).toEqual(sorted(before.characters))
  }
}

const { seed, numRuns } = settingsFrom(process.env)

it('stores everything once, whatever gets lost and whoever saves in between', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 60, maxLength: 120 }), run),
    { seed, numRuns: Math.ceil(numRuns / 10) },
  )
}, 1_200 * numRuns)
