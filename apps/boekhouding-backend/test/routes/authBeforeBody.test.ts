// The login is checked before a request body is read, and after the rate limit.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { buildApp } from '../../src/app.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser } from '../helpers/fixtures.js'

const ID = '00000000-0000-4000-8000-000000000000'
const WRITE_ROUTES = [
  ['POST', '/api/v1/projects'],
  ['PUT', `/api/v1/projects/${ID}`],
  ['POST', `/api/v1/projects/${ID}/assessments`],
  ['POST', `/api/v1/projects/${ID}/members`],
  ['PUT', `/api/v1/projects/${ID}/members/${ID}`],
  ['PUT', `/api/v1/assessments/${ID}`],
  ['PATCH', `/api/v1/assessments/${ID}/versions/1`],
  ['POST', `/api/v1/assessments/${ID}/comments`],
  ['PATCH', `/api/v1/assessments/${ID}/comments/${ID}`],
] as const

let app: FastifyInstance
const jwks = getJwks()

beforeAll(async () => {
  app = await buildApp({ logger: false })
  await app.listen({ port: 0, host: '127.0.0.1' })
})

afterAll(async () => {
  await app.close()
  await jwks.close()
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
})

// Malformed JSON tells the two orders apart: a parsed body answers 400.
function sendMalformed(method: 'POST' | 'PUT' | 'PATCH', url: string, headers: Record<string, string> = {}) {
  return app.inject({ method, url, headers: { 'content-type': 'application/json', ...headers }, payload: '{"state":' })
}

describe('login before body', () => {
  it.each(WRITE_ROUTES)('%s %s answers 401 without reading the body', async (method, url) => {
    const res = await sendMalformed(method, url)
    expect(res.statusCode).toBe(401)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['x-ratelimit-remaining']).toBeDefined()
  })

  it('still reads the body of a logged-in user', async () => {
    const user = await createUser()
    const token = await jwks.signToken({ sub: user.oidcSub, email: user.email })
    const res = await sendMalformed('PUT', `/api/v1/assessments/${ID}`, { authorization: `Bearer ${token}` })
    expect(res.statusCode).toBe(400)
  })

  it('answers over a real connection while the announced body never arrives', async () => {
    const { port } = app.server.address() as AddressInfo
    const statusLine = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write([
          `PUT /api/v1/assessments/${ID} HTTP/1.1`,
          'Host: localhost',
          'Content-Type: application/json',
          'Content-Length: 1000',
          '', '',
        ].join('\r\n'))
      })
      socket.setTimeout(5000, () => socket.destroy(new Error('no answer before the body')))
      socket.once('data', (data) => {
        resolve(data.toString().split('\r\n')[0])
        socket.destroy()
      })
      socket.once('error', reject)
    })
    expect(statusLine).toBe('HTTP/1.1 401 Unauthorized')
  })
})
