// Integration test for the log line of a query that Postgres refuses: it has to
// name the cause without repeating what was in the query.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { buildApp } from '../src/app.js'
import { db, queryClient } from '../src/db/connection.js'
import { projects } from '../src/db/schema.js'

const VALUE = 'Vertrouwelijke tekst'

let app: FastifyInstance
let lines: string[]

beforeAll(async () => {
  app = await buildApp({ logStream: { write: (line) => { lines.push(line) } } })

  app.get('/__test/foreign-key', async () =>
    db.insert(projects).values({ name: VALUE, createdBy: randomUUID() }))
  app.get('/__test/not-null', async () =>
    db.insert(projects).values({ name: VALUE, createdBy: null as unknown as string }))
  app.get('/__test/cast', async () => db.execute(sql`select ${VALUE}::integer`))
  app.get('/__test/transaction', async () =>
    db.transaction((tx) => tx.insert(projects).values({ name: VALUE, createdBy: randomUUID() })))
  app.get('/__test/driver', async () => queryClient`select ${VALUE}::integer`)
  app.get('/__test/request-log', async (request) => {
    const error = await db.execute(sql`select ${VALUE}::integer`).catch((err: unknown) => err)
    request.log.warn({ err: error, step: 'cast' })
    return {}
  })

  await app.ready()
})

afterAll(async () => {
  await app.close()
})

beforeEach(() => {
  lines = []
})

async function logOf(url: string) {
  const response = await app.inject({ method: 'GET', url })
  const entry = lines.map((line) => JSON.parse(line)).find(({ level }) => level >= 40)
  return { response, entry, output: lines.join('') }
}

describe('log line of a failed query', () => {
  it.each([
    ['foreign-key', { code: '23503', table_name: 'projects', constraint_name: 'projects_created_by_users_id_fk' }],
    ['not-null', { code: '23502', table_name: 'projects', column_name: 'created_by' }],
    ['cast', { code: '22P02' }],
    ['transaction', { code: '23503', table_name: 'projects' }],
    ['driver', { code: '22P02' }],
  ])('names the cause and leaves the values out (%s)', async (route, cause) => {
    const { response, entry, output } = await logOf(`/__test/${route}`)

    expect(response.statusCode).toBe(500)
    expect(response.json().detail).toBe('Er is een onverwachte fout opgetreden.')
    expect(output).not.toContain(VALUE)
    expect(entry.msg).toBe(`Failed query: PostgresError ${cause.code}`)
    expect(entry.err).toMatchObject(cause)
    expect(entry.err.query).toMatch(/^(insert into "projects"|select \$1::integer)/)
    expect(entry.err.stack).toMatch(/\n {4}at /)
  })

  it('does the same for an error in the fields of a request log line', async () => {
    const { entry, output } = await logOf('/__test/request-log')

    expect(output).not.toContain(VALUE)
    expect(entry).toMatchObject({ step: 'cast', msg: 'Failed query: PostgresError 22P02', err: { code: '22P02' } })
  })
})
