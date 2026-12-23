// A client that leaves gets no answer, so its read of a version does no
// further work. A client can only leave over a real connection.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { getEventListeners } from 'node:events'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { PgDialect } from 'drizzle-orm/pg-core'
import { eq } from 'drizzle-orm'
import { buildApp } from '../../src/app.js'
import { db } from '../../src/db/connection.js'
import { assessmentEdits, assessmentVersions } from '../../src/db/schema.js'
import { requireAssessmentAccess } from '../../src/middleware/assessmentAccess.js'
import { rebuildLimits } from '../../src/utils/rebuildState.js'
import { clearRebuildCache } from '../../src/utils/rebuildStateCache.js'
import { giveRebuildTurn, rebuildTurns, takeRebuildTurn } from '../../src/utils/rebuildTurns.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, addMember, type SeededUser } from '../helpers/fixtures.js'

// The access check is the real one. A test holds its answer back.
vi.mock('../../src/middleware/assessmentAccess.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/middleware/assessmentAccess.js')>()
  return { ...real, requireAssessmentAccess: vi.fn(real.requireAssessmentAccess) }
})

let app: FastifyInstance
let address: string
// The read of a version that the server handles now, and whether its handler
// is done.
let read: FastifyRequest | undefined
let handled = false
const jwks = getJwks()

const URN = 'urn:nl:dpia:3.0'
const OUTPUT_SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await jwks.signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

// An assessment whose first version has five edits.
async function assessmentOfFiveEdits() {
  const sam = await createUser({ displayName: 'Sam van der Berg' })
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const made = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${project.id}/assessments`,
    headers: await headersFor(sam),
    payload: { assessmentType: 'dpia', state: { $schema: OUTPUT_SCHEMA_URL, metadata: { createdAt: '2026-01-01T00:00:00Z', urn: URN }, answers: {} } },
  })
  expect(made.statusCode).toBe(201)
  const assessmentId = made.json().id as string
  const [version] = await db.select({ id: assessmentVersions.id }).from(assessmentVersions).where(eq(assessmentVersions.assessmentInstanceId, assessmentId))
  await db.insert(assessmentEdits).values([1, 2, 3, 4].map(place => ({
    assessmentVersionId: version.id,
    fieldId: `${URN}?=task_id=0.${place}`,
    editType: 'answer_change',
    newValue: { value: `antwoord ${place}` },
    editedBy: sam.id,
    editedAt: new Date(2030, 0, 1, 0, 0, place),
  })))
  return { headers: await headersFor(sam), url: `${address}/api/v1/assessments/${assessmentId}/versions/1?includeState=true` }
}

// The fetches of the batches that the rebuilds from here on send. `before`
// runs before each is sent.
function batchesOfRebuilds(before: () => Promise<void>): string[] {
  const fetched: string[] = []
  const begin = db.transaction.bind(db)
  vi.spyOn(db, 'transaction').mockImplementation(((run: (tx: any) => unknown, config: never) => begin((tx: any) => {
    const execute = tx.execute.bind(tx)
    tx.execute = async (query: never) => {
      const statement = new PgDialect().sqlToQuery(query).sql.trim()
      if (statement.startsWith('fetch')) {
        fetched.push(statement)
        await before()
      }
      return execute(query)
    }
    return run(tx)
  }, config)) as never)
  return fetched
}

const within = { timeout: 10_000 }

beforeAll(async () => {
  app = await buildApp({ logger: false })
  app.addHook('preHandler', async (request) => {
    if (request.url.includes('/versions/')) read = request
  })
  app.addHook('onSend', async (request) => {
    if (request === read) handled = true
  })
  address = await app.listen({ port: 0, host: '127.0.0.1' })
})

afterAll(async () => {
  await app.close()
  await jwks.close()
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  clearRebuildCache()
  vi.restoreAllMocks()
  read = undefined
  handled = false
  vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
  vi.spyOn(rebuildLimits, 'batchEdits', 'get').mockReturnValue(2)
})

// A read waits for its turn from the moment it listens to its client.
const waitsForItsTurn = () => vi.waitFor(() => expect(getEventListeners(read!.signal, 'abort')).toHaveLength(1), within)

describe('the read of a version whose client leaves', () => {
  it('gives up its place while it waits for its turn: the turn that comes back is not spent on it', async () => {
    const { headers, url } = await assessmentOfFiveEdits()
    const client = new AbortController()
    const failed = vi.spyOn(app.log, 'error')
    await takeRebuildTurn('somebody else')
    const begun = vi.spyOn(db, 'transaction')
    const asked = fetch(url, { headers, signal: client.signal }).catch(error => error)
    await waitsForItsTurn()

    client.abort()
    expect((await asked).name).toBe('AbortError')
    await vi.waitFor(() => expect(read!.signal.aborted).toBe(true), within)
    giveRebuildTurn('somebody else')
    await new Promise(resolve => setTimeout(resolve, 50))

    expect(begun).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    // Nobody holds the turn.
    await takeRebuildTurn('somebody else')
    giveRebuildTurn('somebody else')
  })

  // The access check is the first thing a read asks the database. The test
  // does not look at the signal of the request itself: a look would make it.
  it('begins no rebuild when its client left before the database gave its first answer', async () => {
    const { headers, url } = await assessmentOfFiveEdits()
    const client = new AbortController()
    const failed = vi.spyOn(app.log, 'error')
    let answer!: () => void
    const held = new Promise<void>((resolve) => { answer = resolve })
    const check = vi.mocked(requireAssessmentAccess).getMockImplementation()!
    vi.mocked(requireAssessmentAccess).mockImplementationOnce((async (...args: Parameters<typeof check>) => {
      await held
      return check(...args)
    }) as typeof check)
    const begun = vi.spyOn(db, 'transaction')
    const asked = fetch(url, { headers, signal: client.signal }).catch(error => error)
    await vi.waitFor(() => expect(read).toBeDefined(), within)

    client.abort()
    expect((await asked).name).toBe('AbortError')
    await vi.waitFor(() => expect(read!.raw.destroyed).toBe(true), within)
    answer()
    await vi.waitFor(() => expect(handled).toBe(true), within)

    expect(begun).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
    // Nobody holds the turn.
    await takeRebuildTurn('somebody else')
    giveRebuildTurn('somebody else')
  })

  it('stops its rebuild before the next batch is read, and gives its turn back', async () => {
    const { headers, url } = await assessmentOfFiveEdits()
    const client = new AbortController()
    const failed = vi.spyOn(app.log, 'error')
    // The client leaves while the first of three batches is read.
    const fetched = batchesOfRebuilds(async () => {
      client.abort()
      await vi.waitFor(() => expect(read!.signal.aborted).toBe(true), within)
    })

    expect((await fetch(url, { headers, signal: client.signal }).catch(error => error)).name).toBe('AbortError')
    await vi.waitFor(() => expect(fetched).toHaveLength(1), within)
    await takeRebuildTurn('somebody else')
    giveRebuildTurn('somebody else')

    expect(fetched).toEqual(['fetch 2 from rebuild_edits'])
    expect(failed).not.toHaveBeenCalled()
  })
})

describe('the read of a version whose client stays', () => {
  it('is answered after it waited for its turn', async () => {
    const { headers, url } = await assessmentOfFiveEdits()
    await takeRebuildTurn('somebody else')
    const asked = fetch(url, { headers })
    await waitsForItsTurn()
    await new Promise(resolve => setTimeout(resolve, 100))

    giveRebuildTurn('somebody else')
    const res = await asked

    expect(res.status).toBe(200)
    expect(Object.keys((await res.json()).state.answers)).toHaveLength(4)
  })

  it('is answered when its rebuild took a while', async () => {
    const { headers, url } = await assessmentOfFiveEdits()
    const fetched = batchesOfRebuilds(() => new Promise(resolve => setTimeout(resolve, 60)))

    const res = await fetch(url, { headers })

    expect(res.status).toBe(200)
    expect(fetched).toHaveLength(3)
  })
})
