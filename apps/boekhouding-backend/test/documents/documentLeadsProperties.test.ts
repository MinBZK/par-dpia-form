// Work sessions played over the API against Postgres, by servers with the
// document in the lead and older ones beside them. After a save by a server that
// writes documents, the document and the stored state say the same. The history
// is the one that a server without documents writes.
import * as fc from 'fast-check'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { asc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { OUTPUT_SCHEMA_URL, stateFromDoc, type AssessmentState } from '@overheid-assessment/sync'
import { normalForm } from '../../../../packages/assessment-sync/test/helpers/normalForm.js'
import { settingsFrom } from '../../../../packages/assessment-sync/test/helpers/property.js'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentEdits, assessmentVersions } from '../../src/db/schema.js'
import { syncState } from '../../src/documents/documentCodec.js'
import { inFirstRows } from '../../src/documents/firstRows.js'
import { dropRepeatedAnswers } from '../../src/utils/answersById.js'
import { ASSESSMENT_TYPE_URNS } from '../../src/utils/normalizeCreateState.js'
import { withUrn } from '../../src/utils/questionnaireVersion.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { addMember, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { AT, headersFor, put, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import { savedState } from '../helpers/savedState.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { SHAPES, workSession, type Shape } from '../helpers/workSessions.js'

const servers = {} as Record<'leads' | 'alsoLeads' | 'follows' | 'without', FastifyInstance>
let people: SeededUser[]
let projectId: string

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

let warnings: unknown[][]

beforeEach(async () => {
  warnings = []
  for (const server of Object.values(servers)) {
    vi.spyOn(server.log, 'warn').mockImplementation((...call: unknown[]) => { warnings.push(call) })
  }
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  people = [await createUser({ displayName: 'Sam' }), await createUser({ displayName: 'Noor' }), await createUser({ displayName: 'Milan' })]
  projectId = (await createProject(people[0].id)).id
  // Owners, because a version of one's own takes that role.
  for (const person of people) await addMember(projectId, person.id, 'owner')
})

afterEach(() => {
  expect(warnings.filter(([, line]) => String(line).startsWith('Document:'))).toEqual([])
  vi.restoreAllMocks()
})

type Server = keyof typeof servers
interface Step { by: number; opens: boolean; state: AssessmentState }

async function create(server: Server, state: unknown): Promise<string> {
  const res = await servers[server].inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/assessments`,
    headers: await headersFor(people[0]),
    payload: { assessmentType: 'dpia', state },
  })
  expect(res.statusCode).toBe(201)
  return res.json().id
}

/** The state as the document has it, with the answers of first rows in those rows. */
const placed = (state: unknown) => normalForm(inFirstRows(state) as AssessmentState)

/** The document holds the stored state, and writing that state into it changes nothing. */
async function expectSame(assessmentId: string) {
  const { cachedState, currentVersion } = await storedAssessment(assessmentId)
  const document = (await storedDocument(assessmentId))!
  expect(document.revision).toBe(currentVersion)
  expect(versionHash(document.held)).toBe(versionHash(cachedState))
  expect(stateFromDoc(document.doc, { previous: inFirstRows(cachedState) as AssessmentState })).toEqual(placed(cachedState))
  expect(syncState(document, cachedState).kind).toBe('unchanged')
}

async function play(steps: Step[], serverOf: (n: number) => Server, start: unknown, after: (server: Server, id: string, n: number) => Promise<void>) {
  const id = await create(serverOf(0), start)
  await after(serverOf(0), id, -1)
  for (const [n, { by, opens, state }] of steps.entries()) {
    const { currentVersion } = await storedAssessment(id)
    const server = serverOf(n + 1)
    const res = await put(servers[server], people[by], id, { state, expectedVersion: currentVersion, ...(opens && { newVersion: true }) })
    expect(res.statusCode).toBe(200)
    await after(server, id, n)
  }
  return id
}

async function historyOf(assessmentId: string) {
  const versions = await db
    .select()
    .from(assessmentVersions)
    .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
    .orderBy(asc(assessmentVersions.version))
  return Promise.all(versions.map(async ({ id, version, createdBy, contentHash, contentUrn }) => ({
    version, createdBy, contentHash, contentUrn,
    edits: (await db
      .select({
        fieldId: assessmentEdits.fieldId, editType: assessmentEdits.editType, editedBy: assessmentEdits.editedBy,
        oldValue: assessmentEdits.oldValue, newValue: assessmentEdits.newValue,
      })
      .from(assessmentEdits)
      .where(eq(assessmentEdits.assessmentVersionId, id))
      .orderBy(asc(assessmentEdits.editedAt), asc(assessmentEdits.fieldId), asc(assessmentEdits.editType)))
      .map(edit => (edit.editType === 'initial_state' ? { ...edit, newValue: normalForm(edit.newValue as AssessmentState) } : edit)),
  })))
}

const isAnswer = (item: any): boolean => typeof item === 'object' && item !== null && 'value' in item

/** The state with who changed each answer and when, as a browser sends it. */
function stamped(state: any, previous: any, by: number, n: number): any {
  if (isAnswer(state)) {
    return isAnswer(previous) && JSON.stringify(previous.value) === JSON.stringify(state.value)
      ? previous
      : { ...state, lastEditedAt: new Date(Date.parse(AT) + n * 1000).toISOString(), lastEditedBy: people[by].displayName }
  }
  if (Array.isArray(state)) {
    return state.map(row => stamped(row, Array.isArray(previous) ? previous.find((other: any) => other._index === row._index) : undefined, by, n))
  }
  if (typeof state !== 'object' || state === null) return state
  return Object.fromEntries(Object.entries(state).map(([key, item]) => [key, stamped(item, previous?.[key], by, n)]))
}

/** The state for the version of the questionnaire that every save goes to. */
const renewed = <State extends AssessmentState>(state: State): State => withUrn(state, ASSESSMENT_TYPE_URNS.dpia)

function sessionOf(shape: Shape, seed: number, saves: number) {
  const session = workSession(shape, seed, saves, people.length)
  // With the answers of first rows in place, so that a server without documents
  // compares the same states. The states further down come as they are.
  const full = (state: any) => inFirstRows({ $schema: OUTPUT_SCHEMA_URL, ...state, metadata: { createdAt: AT, ...state.metadata } }) as any
  const start = full(session.start)
  let previous = start
  const steps: Step[] = session.saves.map(({ by, opens, state }, n) => {
    const next = full(state)
    previous = { ...next, answers: stamped(next.answers, previous.answers, by, n) }
    return { by, opens, state: previous }
  })
  return { start, steps }
}

// Which server takes which save. A document is behind after a save by a server
// without documents, until the next save by one that writes them.
const MIXES: [string, Server[]][] = [
  ['in the lead on both servers', ['leads', 'alsoLeads']],
  ['in the lead on one server and following on the other', ['leads', 'follows']],
  ['in the lead beside a server without documents', ['leads', 'without', 'alsoLeads']],
  ['and all of these at once', ['without', 'leads', 'follows', 'without', 'alsoLeads', 'follows']],
]

const { seed, numRuns } = settingsFrom(process.env)

describe.each(Object.entries(SHAPES))('sessions in %s', (_shape, shape) => {
  it.each(MIXES)('with the document %s', async (_mix, order) => {
    await fc.assert(
      fc.asyncProperty(fc.integer(), async (from) => {
        const { start, steps } = sessionOf(shape, from, 25)
        const mixed = await play(steps, n => order[n % order.length], start, async (server, id, n) => {
          // Creating an assessment makes no document unless it leads.
          if (server !== 'without' && (n >= 0 || server !== 'follows')) await expectSame(id)
          const { cachedState } = await storedAssessment(id)
          if (n >= 0) expect(normalForm(cachedState)).toEqual(normalForm(renewed(steps[n].state)))
        })
        const plain = await play(steps, () => 'without', start, async () => {})

        const history = await historyOf(mixed)
        expect(history).toEqual(await historyOf(plain))
        if (!shape.fromTheEditor) return
        for (const { version, contentHash, contentUrn } of history) {
          if (contentHash === null) continue
          expect(versionHash(await rebuildState(mixed, version), contentUrn), `version ${version}`).toBe(contentHash)
        }
      }),
      { seed, numRuns: Math.ceil(numRuns / 25) },
    )
  })
})

describe('any state the route takes', () => {
  const URNS = ['urn:nl:dpia:2.9', 'urn:nl:dpia:3.0', 'urn:nl:dpia:4.0']
  const saves = fc.array(
    fc.tuple(savedState, fc.constantFrom(...URNS)).map(([state, urn]) => withUrn(state, urn)),
    { minLength: 1, maxLength: 5 },
  )

  it('comes back from the document as it was saved, with every time and name', async () => {
    await fc.assert(
      fc.asyncProperty(saves, async (sent) => {
        const steps = sent.map(state => ({ by: 0, opens: false, state }))
        await play(steps, n => (n % 2 ? 'leads' : 'alsoLeads'), undefined, async (_server, id, n) => {
          await expectSame(id)
          if (n < 0) return
          const { note: _unknown, ...known } = dropRepeatedAnswers(renewed(sent[n])).state as AssessmentState & { note?: unknown }
          expect((await storedAssessment(id)).cachedState).toEqual(placed(known))
        })
        expect(await db.$count(assessmentDocuments)).toBeGreaterThan(0)
      }),
      { seed, numRuns: Math.ceil(numRuns / 4) },
    )
  })
})
