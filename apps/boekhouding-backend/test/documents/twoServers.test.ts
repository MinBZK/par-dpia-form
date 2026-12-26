// Two servers on one database, as during a rolling deploy and with more than
// one pod. A server without documents stands for a pod that has them turned
// off, or that runs the release before them. Runs once more with the document
// in the lead on one server and not on the other, see vitest.config.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { asc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import postgres from 'postgres'
import * as Y from 'yjs'
import { buildApp } from '../../src/app.js'
import { config } from '../../src/config.js'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentEdits, assessmentVersions } from '../../src/db/schema.js'
import { rebuildState } from '../../src/utils/rebuildState.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { answer, headersFor, put, stateOf, storedAssessment, storedDocument } from '../helpers/savesClient.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'

let on: FastifyInstance
let alsoOn: FastifyInstance
let off: FastifyInstance
let sam: SeededUser
let noor: SeededUser
let projectId: string

beforeAll(async () => {
  on = await buildApp({ logger: false, documentsEnabled: true })
  alsoOn = await buildApp({ logger: false, documentsEnabled: true, documentLeads: false })
  off = await buildApp({ logger: false, documentsEnabled: false })
  await Promise.all([on.ready(), alsoOn.ready(), off.ready()])
})

afterAll(async () => {
  await Promise.all([on.close(), alsoOn.close(), off.close()])
  await getJwks().close()
})

beforeEach(async () => {
  vi.restoreAllMocks()
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  sam = await createUser({ displayName: 'Sam' })
  noor = await createUser({ displayName: 'Noor' })
  projectId = (await createProject(sam.id)).id
  await addMember(projectId, sam.id, 'owner')
  await addMember(projectId, noor.id, 'editor')
})

const start = stateOf({ '1.1': answer('Een voorstel') })
const newAssessment = async (state: unknown = start) => (await createAssessment(projectId, sam.id, { cachedState: state })).id

/** Holds the row of the assessment while the requests line up for it, in this order. */
async function inLine(assessmentId: string, requests: (() => ReturnType<typeof put>)[]) {
  const holder = postgres(process.env.DATABASE_SERVER_FULL!, { max: 1 })
  try {
    // Wrapped in an object: an array of promises that is returned as it is
    // would be awaited before the commit, and the requests wait for that.
    const { pending } = await holder.begin(async (lock) => {
      await lock`select 1 from assessment_instances where id = ${assessmentId} for update`
      const sent: ReturnType<typeof put>[] = []
      for (const request of requests) {
        sent.push(request())
        await expect.poll(async () => {
          const [{ waiting }] = await db.execute<{ waiting: number }>(
            sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          )
          return waiting
        }, { timeout: 10_000 }).toBe(sent.length)
      }
      return { pending: sent }
    })
    return await Promise.all(pending)
  } finally {
    await holder.end()
  }
}

describe('two servers that write documents', () => {
  it('two saves on the same revision: one wins, and the document is that of the winner', async () => {
    const id = await newAssessment()
    await put(on, sam, id, { state: start, expectedVersion: 1 })

    const texts = ['Een voorstel van Sam', 'Een voorstel van Noor']
    const saves = await Promise.all([
      put(on, sam, id, { state: stateOf({ '1.1': answer(texts[0]) }), expectedVersion: 1 }),
      put(alsoOn, noor, id, { state: stateOf({ '1.1': answer(texts[1]) }), expectedVersion: 1 }),
    ])
    expect(saves.map(res => res.statusCode).sort()).toEqual([200, 409])

    const document = await storedDocument(id)
    expect(document).toMatchObject({ generation: 1, revision: 2, isUpToDate: true })
    expect(document?.held.answers['1.1']).toEqual({ value: texts[saves.findIndex(res => res.statusCode === 200)] })
  })

  it('ten first saves at once make one document', async () => {
    const id = await newAssessment()
    const saves = await Promise.all(Array.from({ length: 10 }, (_, n) =>
      put(n % 2 ? on : alsoOn, n % 2 ? sam : noor, id, { state: stateOf({ '1.1': answer(`Voorstel ${n}`) }), expectedVersion: 1 })))
    expect(saves.map(res => res.statusCode).sort()).toEqual([200, ...Array(9).fill(409)])
    expect(await db.select().from(assessmentDocuments)).toHaveLength(1)
    expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 2, isUpToDate: true })
  })

  it('a save that waited for another one goes on from the document that one stored', async () => {
    const id = await newAssessment()
    const prescan = { _prescanAnswers: { '0.2': answer('Uit de pre-scan') } }
    // The first changes no answer and leaves the revision alone, so the second is not refused.
    const saves = await inLine(id, [
      () => put(on, sam, id, { state: { ...start, ...prescan }, expectedVersion: 1 }),
      () => put(alsoOn, noor, id, { state: stateOf({ '1.1': answer('Een beter voorstel') }), expectedVersion: 1 }),
    ])
    expect(saves.map(res => res.statusCode)).toEqual([200, 200])

    const document = await storedDocument(id)
    expect(document).toMatchObject({ generation: 1, revision: 2, isUpToDate: true })
    // What the first one wrote is part of the history of the document.
    const history = [...document!.doc.getMap('prescan')._map.keys()]
    expect(history).toEqual(['0.2'])
    expect(document?.held._prescanAnswers).toBeUndefined()
  })

  it('of two saves in line that change no answer, the second goes on from what the first stored', async () => {
    const id = await newAssessment()
    await put(on, sam, id, { state: start, expectedVersion: 1 })
    const saves = await inLine(id, [
      () => put(on, sam, id, { state: { ...start, _prescanAnswers: { '0.2': answer('Van Sam') } }, expectedVersion: 1 }),
      () => put(alsoOn, noor, id, { state: { ...start, _prescanAnswers: { '1.4.2': answer('Van Noor') } }, expectedVersion: 1 }),
    ])
    expect(saves.map(res => res.statusCode)).toEqual([200, 200])

    const document = await storedDocument(id)
    expect(document).toMatchObject({ generation: 1, revision: 1, isUpToDate: true })
    // The answer that the second one took away again is part of the history.
    expect([...document!.doc.getMap('prescan')._map.keys()].sort()).toEqual(['0.2', '1.4.2'])
  })

  it('a save next to a delete, a closing or a description leaves no document behind that is wrong', async () => {
    for (let round = 0; round < 5; round++) {
      const id = await newAssessment()
      await put(on, sam, id, { state: stateOf({ '1.1': answer('Een beter voorstel') }), expectedVersion: 1 })
      const url = `/api/v1/assessments/${id}`
      const headers = await headersFor(sam)
      const next = { state: stateOf({ '1.1': answer(`Voorstel ${round}`) }), expectedVersion: 2 }

      const [saved, closed, described] = await Promise.all([
        put(alsoOn, noor, id, next),
        on.inject({ method: 'POST', url: `${url}/versions/_close`, headers }),
        on.inject({ method: 'PATCH', url: `${url}/versions/2`, headers, payload: { changeDescription: 'Voor de FG' } }),
      ])
      expect([saved, closed, described].map(res => res.statusCode)).toEqual([200, 200, 200])
      expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: 3, isUpToDate: true })

      const [last, deleted] = await Promise.all([
        put(alsoOn, noor, id, { state: stateOf({ '1.1': answer('Net te laat') }), expectedVersion: 3 }),
        on.inject({ method: 'DELETE', url, headers }),
      ])
      expect([200, 404, 409]).toContain(last.statusCode)
      expect(deleted.statusCode).toBe(204)
      expect(await db.select().from(assessmentDocuments)).toEqual([])
    }
  })
})

describe('a server without documents next to one that writes them', () => {
  const rows = [
    { _index: 0, '2.1.1': answer('E-mailadres') },
    { _index: 1, '2.1.1': answer('Telefoonnummer') },
  ]
  const prescan = { _prescanAnswers: { '0.2': answer('Uit de pre-scan') } }
  // The state of every save, and whether it changes any answer.
  const saves: [state: unknown, changes: boolean][] = [
    [stateOf({ '1.1': answer('Een voorstel van Sam') }), true],
    [stateOf({ '1.1': answer('Een voorstel van Sam en Noor') }), true],
    [stateOf({ '1.1': answer('Een voorstel van Sam en Noor'), '2.1': rows }), true],
    [stateOf({ '1.1': answer('Een voorstel van Sam en Noor'), '2.1': rows }, prescan), false],
    [stateOf({ '1.1': answer('Een voorstel van Noor'), '2.1': rows }, prescan), true],
    [stateOf({ '1.1': answer('Een voorstel van Noor'), '2.1': [rows[1]] }, prescan), true],
    [stateOf({ '1.1': answer('Een voorstel van Noor'), '2.1': [rows[1]] }), false],
    [{ ...stateOf({ '2.1': [rows[1]] }), metadata: { ...start.metadata, completedTasks: ['1'] } }, true],
    [stateOf({ '1.1': answer('Een voorstel van Sam'), '2.1': rows }), true],
  ]

  async function run(servers: FastifyInstance[], assessmentId: string, after: (server: FastifyInstance) => Promise<void>) {
    let revision = 1
    for (const [n, [state, changes]] of saves.entries()) {
      const server = servers[n % servers.length]
      const res = await put(server, n % 2 ? noor : sam, assessmentId, { state, expectedVersion: revision })
      expect(res.statusCode).toBe(200)
      if (changes) revision++
      expect((await storedAssessment(assessmentId)).currentVersion).toBe(revision)
      await after(server)
    }
  }

  async function history(assessmentId: string) {
    const edits = await db
      .select({
        version: assessmentVersions.version, fieldId: assessmentEdits.fieldId, editType: assessmentEdits.editType,
        editedBy: assessmentEdits.editedBy, oldValue: assessmentEdits.oldValue, newValue: assessmentEdits.newValue,
      })
      .from(assessmentEdits)
      .innerJoin(assessmentVersions, eq(assessmentVersions.id, assessmentEdits.assessmentVersionId))
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
      .orderBy(asc(assessmentVersions.version), asc(assessmentEdits.editedAt), asc(assessmentEdits.fieldId))
    const versions = await db
      .select({ version: assessmentVersions.version, contentHash: assessmentVersions.contentHash, description: assessmentVersions.changeDescription })
      .from(assessmentVersions)
      .where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
      .orderBy(asc(assessmentVersions.version))
    return { edits, versions }
  }

  // behind: what the log says at each save that finds the document behind. A
  // save that changes no answer does not raise the revision, and only a
  // document in the lead is held next to the stored state itself.
  it.each([
    ['starts', () => [on, off], config.documentLeads ? [1, 0, 1, 1] : [1, 1, 1]],
    ['comes second', () => [off, on], config.documentLeads ? [1, 1, 0] : [1, 1]],
    ['takes one save in three', () => [off, off, on], [1, 1]],
  ])('the document catches up at every save of a server that writes them, when that one %s', async (_name, servers, behind) => {
    const id = await newAssessment()
    const info = vi.spyOn(on.log, 'info')
    await run(servers(), id, async (server) => {
      if (server === off) return
      const { currentVersion } = await storedAssessment(id)
      expect(await storedDocument(id)).toMatchObject({ generation: 1, revision: currentVersion, isUpToDate: true })
    })
    expect(info.mock.calls.filter(([, line]) => line === 'Document: was behind the stored state').map(([fields]) => fields))
      .toEqual(behind.map(revisions => ({ assessmentId: id, behind: revisions })))
  })

  it('writes the history that a server without documents writes', async () => {
    const mixed = await newAssessment()
    const old = await newAssessment()
    await run([on, off, on], mixed, async () => {})
    await run([off], old, async () => {})

    const ofMixed = await history(mixed)
    expect(ofMixed).toEqual(await history(old))
    expect(ofMixed.edits.length).toBeGreaterThan(6)

    const latest = ofMixed.versions.at(-1)!.version
    const [ofBoth, ofOld] = await Promise.all([mixed, old].map(async (id) => {
      const { cachedState } = await storedAssessment(id)
      return { stored: versionHash(cachedState), rebuilt: versionHash(await rebuildState(id, latest)) }
    }))
    expect(ofBoth).toEqual(ofOld)
  })
})

describe('the bytes of a document', () => {
  it('stay on one client id, whichever server wrote them', async () => {
    const id = await newAssessment()
    for (let revision = 1; revision <= 6; revision++) {
      const res = await put([on, alsoOn][revision % 2], sam, id, { state: stateOf({ '1.1': answer(`Voorstel ${revision}`) }), expectedVersion: revision })
      expect(res.statusCode).toBe(200)
    }
    const [{ state }] = await db.select().from(assessmentDocuments)
    expect([...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(state)).keys()]).toEqual([1])
  })
})
