// The live module, tested from the outside: a real server on a real port, the
// real Hocuspocus provider over ws (and a bare TCP socket where a client has to
// misbehave), real tokens against the loopback JWKS and the test database.
// Nothing in the module is mocked.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi, type MockInstance } from 'vitest'
import { once } from 'node:events'
import { connect as connectTcp, type AddressInfo, type Socket } from 'node:net'
import { randomBytes, randomUUID } from 'node:crypto'
import { get, type IncomingHttpHeaders } from 'node:http'
import type { FastifyInstance } from 'fastify'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { Document, Hocuspocus } from '@hocuspocus/server'
import { eq } from 'drizzle-orm'
import postgres from 'postgres'
import WebSocket, { WebSocketServer, type ClientOptions } from 'ws'
import * as Y from 'yjs'
import { buildApp, API_VERSION, type BuildAppOptions } from '../../src/app.js'
import { config } from '../../src/config.js'
import { db } from '../../src/db/connection.js'
import { assessmentInstances, projectMembers, users } from '../../src/db/schema.js'
import {
  LIVE_PATH,
  LIVE_TIMINGS,
  LIVE_UNAUTHENTICATED_QUEUE,
  liveDisabled,
} from '../../src/live/liveServer.js'
import type { ProjectRole } from '../../src/middleware/projectAccess.js'
import { addMember, createAssessment, createProject, createUser, type SeededUser } from '../helpers/fixtures.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import type { TokenClaims } from '../helpers/testJwks.js'

// A timer is recognised by the stack it was created on, see trackTimers.
Error.stackTraceLimit = 50

// config.cors.origin when neither CORS_ORIGIN nor PUBLIC_HOST is set.
const ORIGIN = 'http://localhost:5174'
const DATABASE_URL = process.env.DATABASE_SERVER_FULL!

const jwks = getJwks()
const apps: FastifyInstance[] = []
const clients: Client[] = []
const sockets: WebSocket[] = []
const tcpSockets: Socket[] = []
const databaseClients: postgres.Sql[] = []
const locks: (() => Promise<void>)[] = []

// ---------------------------------------------------------------------------
// What every test is held to, whatever it is about.
// ---------------------------------------------------------------------------

interface LogLine {
  level: number
  msg: string
  [field: string]: unknown
}

// Everything pino wrote, at every level.
let log: LogLine[] = []
// What may never be in a log line or on the console: tokens, and who someone is.
let secrets = new Set<string>()
// Internal ids. They do not belong in a line of the live module.
let ids = new Set<string>()
// Timers of the live module and of Hocuspocus that are still pending, with the
// stack they were created on.
const liveTimers = new Map<unknown, string>()
let consoleError: MockInstance<typeof console.error>
let consoleWarn: MockInstance<typeof console.warn>
// Hocuspocus prints on the console on a few paths. A test that walks one says so.
let consoleExpected = false

const INFO = 30
const WARN = 40
const ERROR = 50

// The lines of the live module, without what pino adds itself.
function liveLog(): Record<string, unknown>[] {
  return log
    .filter(line => line.msg.startsWith('Live: '))
    .map(({ time: _time, pid: _pid, hostname: _hostname, ...line }) => line)
}

function closedLine(code: number, closedBy: 'server' | 'client' | 'dropped', loggedIn: boolean) {
  return { level: INFO, msg: 'Live: connection closed', code, closedBy, loggedIn, durationMs: expect.any(Number) }
}

// The module's timers are told apart by where they were created: in the module,
// or in Hocuspocus on its behalf. Counting every active timer in the process
// does not work, the database pool starts and stops its own all the time.
function trackTimers() {
  const real = {
    setTimeout: globalThis.setTimeout,
    setInterval: globalThis.setInterval,
    clearTimeout: globalThis.clearTimeout,
    clearInterval: globalThis.clearInterval,
  }
  const ownStack = () => {
    const { stack = '' } = new Error()
    return /\/src\/live\/|@hocuspocus\+server@/.test(stack) && !/\/(postgres|drizzle-orm|jose)@/.test(stack) ? stack : undefined
  }

  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const stack = ownStack()
    if (!stack) return real.setTimeout(callback, ms, ...args)
    const timer = real.setTimeout(() => {
      liveTimers.delete(timer)
      callback(...args)
    }, ms)
    liveTimers.set(timer, stack)
    return timer
  }) as typeof setTimeout)
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    const timer = real.setInterval(callback, ms, ...args)
    const stack = ownStack()
    if (stack) liveTimers.set(timer, stack)
    return timer
  }) as typeof setInterval)
  for (const clear of ['clearTimeout', 'clearInterval'] as const) {
    vi.spyOn(globalThis, clear).mockImplementation((timer) => {
      liveTimers.delete(timer)
      real[clear](timer)
    })
  }
}

function eventually<T>(assertion: () => T | Promise<T>, timeout = 5000): Promise<T> {
  return vi.waitFor(assertion, { timeout, interval: 10 })
}

// With nobody connected, the module holds its ping and its heartbeat and
// nothing else: no timer per connection, no open socket, no second listener.
async function nothingLeftBehind(app: FastifyInstance) {
  await eventually(async () => {
    expect([...liveTimers.values()]).toHaveLength(2)
    expect(await new Promise(resolve => app.server.getConnections((_err, count) => resolve(count)))).toBe(0)
  })
  expect(app.server.listenerCount('upgrade')).toBe(1)
}

beforeEach(async () => {
  await truncateAll(DATABASE_URL)
  log = []
  secrets = new Set()
  ids = new Set()
  consoleExpected = false
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  trackTimers()
})

afterEach(async () => {
  vi.useRealTimers()
  for (const client of clients.splice(0)) client.provider.destroy()
  for (const socket of sockets.splice(0)) socket.terminate()
  for (const socket of tcpSockets.splice(0)) socket.destroy()
  await Promise.all(apps.splice(0).map(app => app.close()))
  await Promise.all(locks.splice(0).map(release => release()))
  await Promise.all(databaseClients.splice(0).map(client => client.end()))

  const stacks = [...liveTimers.values()]
  liveTimers.clear()
  const printed = JSON.stringify([...consoleError.mock.calls, ...consoleWarn.mock.calls].flat().map(String))
  const consoleCalls = consoleError.mock.calls.length + consoleWarn.mock.calls.length
  vi.restoreAllMocks()

  // Nothing of the module outlives the app.
  expect(stacks).toEqual([])
  if (!consoleExpected) expect(consoleCalls).toBe(0)
  const written = JSON.stringify(log)
  for (const secret of secrets) {
    expect(written).not.toContain(secret)
    expect(printed).not.toContain(secret)
  }
  const ownLines = JSON.stringify(liveLog())
  for (const id of ids) expect(ownLines).not.toContain(id)
})

afterAll(async () => {
  await jwks.close()
})

// ---------------------------------------------------------------------------
// The app, the people and the assessments
// ---------------------------------------------------------------------------

async function startApp(live: BuildAppOptions['live'] = {}, options: Partial<BuildAppOptions> = {}) {
  const app = await buildApp({
    logger: { level: 'trace', stream: { write: (line: string) => { log.push(JSON.parse(line)) } } },
    ...options,
    live: { enabled: true, closeGraceMs: 200, ...live },
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  apps.push(app)
  const { port } = app.server.address() as AddressInfo
  return { app, port, url: `ws://127.0.0.1:${port}${LIVE_PATH}` }
}

async function person(displayName: string): Promise<SeededUser> {
  const user = await createUser({ displayName })
  for (const secret of [user.email, user.displayName, user.oidcSub]) secrets.add(secret)
  ids.add(user.id)
  return user
}

// Sam owns a project with one assessment in it.
async function scene() {
  const sam = await person('Sam de Vries')
  const project = await createProject(sam.id)
  await addMember(project.id, sam.id, 'owner')
  const assessment = await createAssessment(project.id, sam.id)
  ids.add(project.id).add(assessment.id)
  return { sam, project, assessment }
}

async function member(projectId: string, role: ProjectRole, displayName = 'Noor Bakker') {
  const user = await person(displayName)
  await addMember(projectId, user.id, role)
  return user
}

async function signToken(claims: Partial<TokenClaims> = {}) {
  const sub = claims.sub ?? randomUUID()
  const token = await jwks.signToken({ sub, email: `${sub}@example.com`, ...claims })
  const [, payload, signature] = token.split('.')
  secrets.add(token).add(payload).add(signature)
  return token
}

function tokenFor(user: SeededUser, claims: Partial<TokenClaims> = {}) {
  return signToken({ sub: user.oidcSub, email: user.email, name: user.displayName, ...claims })
}

function authorization(token: string) {
  return { authorization: `Bearer ${token}` }
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

interface ClientOptionsForTest {
  /** Extra request headers of the upgrade, X-Forwarded-For for one. */
  headers?: Record<string, string>
  ws?: ClientOptions
  /** Milliseconds before the provider reconnects. Without it, it never does within a test. */
  reconnectAfter?: number
  /** False: the provider itself sends no presence. */
  awareness?: boolean
  sessionAwareness?: boolean
  /** What the frontend does about awareness clocks around a reconnect. */
  frontendClockMeasures?: boolean
}

interface Client {
  provider: HocuspocusProvider
  /** One entry per successful login. */
  scopes: string[]
  /** The reason of every refused login. */
  refusals: string[]
  /** Every stateless message but the heartbeat. */
  signals: Record<string, unknown>[]
  heartbeats: number
  /** How every websocket of this client ended. */
  closes: { code: number; reason: string }[]
  /** Every websocket of this client, the current one last. */
  sockets: WebSocket[]
  socket: WebSocket
  /** The presence of everyone else, as this client has it. */
  others: () => unknown[]
}

type Token = string | (() => string | Promise<string>)

// A tab: the real provider, on a websocket that sends the Origin of the app.
function connect(url: string, documentName: string, token: Token, options: ClientOptionsForTest = {}): Client {
  const client = {
    scopes: [],
    refusals: [],
    signals: [],
    heartbeats: 0,
    closes: [],
    sockets: [],
    get socket() {
      return this.sockets.at(-1)!
    },
    others() {
      const { awareness, document } = this.provider
      return [...awareness!.getStates()].filter(([clientId]) => clientId !== document.clientID).map(([, state]) => state)
    },
  } as unknown as Client

  class TabSocket extends WebSocket {
    constructor(address: string) {
      super(address, { origin: ORIGIN, headers: options.headers, ...options.ws })
      client.sockets.push(this)
      this.on('close', (code, reason) => client.closes.push({ code, reason: reason.toString() }))
    }
  }

  client.provider = new HocuspocusProvider({
    url,
    name: documentName,
    token,
    WebSocketPolyfill: TabSocket,
    delay: options.reconnectAfter ?? 600_000,
    // The retry library refuses a delay under its minimum.
    minDelay: 0,
    sessionAwareness: options.sessionAwareness ?? false,
    ...(options.awareness === false && { awareness: null }),
    onAuthenticated: ({ scope }) => client.scopes.push(scope),
    onAuthenticationFailed: ({ reason }) => client.refusals.push(reason),
    onStateless: ({ payload }) => {
      const signal = JSON.parse(payload)
      if (signal.type === 'heartbeat') client.heartbeats += 1
      else client.signals.push(signal)
    },
  })
  if (options.frontendClockMeasures) {
    const { awareness, document } = client.provider
    // A state with a higher clock after each login, and no memory of the
    // clocks of the others after a close.
    client.provider.on('authenticated', () => awareness!.setLocalState(awareness!.getLocalState()))
    client.provider.on('close', () => {
      for (const clientId of [...awareness!.meta.keys()]) {
        if (clientId !== document.clientID) awareness!.meta.delete(clientId)
      }
    })
  }
  clients.push(client)
  return client
}

// A tab that is logged in and has had its `session` signal.
async function logIn(url: string, documentName: string, token: Token, options?: ClientOptionsForTest): Promise<Client> {
  const client = connect(url, documentName, token, options)
  await eventually(() => {
    expect(client.refusals).toEqual([])
    expect(client.scopes).toHaveLength(1)
    expect(client.signals).toHaveLength(1)
  })
  return client
}

// A tab whose login was refused.
async function refused(url: string, documentName: string, token: Token, options?: ClientOptionsForTest): Promise<Client> {
  const client = connect(url, documentName, token, options)
  await eventually(() => expect(client.refusals).toHaveLength(1))
  expect(client.scopes).toEqual([])
  return client
}

async function closed(client: Client, count = 1) {
  await eventually(() => expect(client.closes).toHaveLength(count))
  return client.closes.at(-1)!
}

// The server has handled everything this client sent so far: it answers a sync
// step only after the messages before it.
async function handledEverythingFrom(client: Client) {
  client.provider.forceSync()
  await eventually(() => expect(client.provider.hasUnsyncedChanges).toBe(false))
}

// Bytes of the Hocuspocus protocol, for what the provider itself never sends.
function varUint(value: number): number[] {
  const bytes: number[] = []
  let rest = value
  while (rest > 127) {
    bytes.push(128 | (rest & 127))
    rest = Math.floor(rest / 128)
  }
  return [...bytes, rest]
}

function varString(value: string): number[] {
  const utf8 = Buffer.from(value)
  return [...varUint(utf8.length), ...utf8]
}

const MESSAGE = { sync: 0, awareness: 1, auth: 2, queryAwareness: 3, stateless: 5, broadcastStateless: 6, close: 7 }

function frame(documentName: string, type: number, ...rest: number[][]) {
  return Buffer.from([...varString(documentName), ...varUint(type), ...rest.flat()])
}

function authFrame(documentName: string, token: string) {
  return frame(documentName, MESSAGE.auth, varUint(0), varString(token))
}

// An awareness update as a client encodes it: who, their clock and their state.
function awarenessFrame(documentName: string, entries: [clientId: number, clock: number, state: unknown][]) {
  const update = [
    ...varUint(entries.length),
    ...entries.flatMap(([clientId, clock, state]) => [...varUint(clientId), ...varUint(clock), ...varString(JSON.stringify(state))]),
  ]
  return frame(documentName, MESSAGE.awareness, varUint(update.length), update)
}

// Send several frames so that they arrive in one piece: ws then hands them to
// the server one right after the other, before anything else can happen.
function inOneSegment(socket: WebSocket, frames: (Buffer | string)[]) {
  const { _socket: tcp } = socket as unknown as { _socket: Socket }
  tcp.cork()
  for (const data of frames) socket.send(data)
  tcp.uncork()
}

async function openSocket(url: string, options: ClientOptions = {}) {
  const socket = new WebSocket(url, { origin: ORIGIN, ...options })
  sockets.push(socket)
  await once(socket, 'open')
  return socket
}

async function nextClose(socket: WebSocket): Promise<{ code: number; reason: string }> {
  const [code, reason] = await once(socket, 'close') as [number, Buffer]
  return { code, reason: reason.toString() }
}

interface Refusal {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

function refusedUpgrade(url: string, options: ClientOptions = { origin: ORIGIN }): Promise<Refusal> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options)
    sockets.push(socket)
    socket.on('open', () => reject(new Error('the upgrade was accepted')))
    socket.on('error', reject)
    socket.on('unexpected-response', (_request, response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { body += chunk })
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }))
    })
  })
}

function upgradeRequest(headers: string[] = [`Origin: ${ORIGIN}`], path: string = LIVE_PATH) {
  return [
    `GET ${path} HTTP/1.1`,
    'Host: 127.0.0.1',
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`,
    ...headers,
    '',
    '',
  ].join('\r\n')
}

function openTcp(port: number): Socket {
  const socket = connectTcp(port, '127.0.0.1')
  // A server that cuts the connection can surface here as ECONNRESET.
  socket.on('error', () => {})
  tcpSockets.push(socket)
  return socket
}

// Everything the server sends until it closes the connection itself.
async function tcpExchange(port: number, request: string): Promise<string> {
  const socket = openTcp(port)
  const chunks: Buffer[] = []
  socket.on('data', chunk => chunks.push(chunk))
  socket.write(request)
  await once(socket, 'end')
  return Buffer.concat(chunks).toString('utf8')
}

// A websocket client that completes the handshake and then never says a word:
// no pong, no close frame.
async function openSilentClient(port: number): Promise<Socket> {
  const socket = openTcp(port)
  socket.write(upgradeRequest())
  const [head] = await once(socket, 'data') as [Buffer]
  expect(head.toString('latin1')).toMatch(/^HTTP\/1\.1 101 /)
  return socket
}

// For a client on a bare TCP socket: one binary frame, masked with zeroes, that
// is no Hocuspocus message.
const UNREADABLE_FRAME = Buffer.from([0x82, 0x81, 0, 0, 0, 0, 0x80])

// A close frame as the server puts it on the line.
function closeFrame(code: number, reason: string) {
  return Buffer.concat([Buffer.from([0x88, 2 + Buffer.byteLength(reason), code >> 8, code & 0xff]), Buffer.from(reason)])
}

// An HTTP/1.1 request that asks to continue as cleartext HTTP/2, the way
// `curl --http2` sends it.
function h2cRequest(port: number, path: string): Promise<Refusal> {
  return new Promise((resolve, reject) => {
    get({
      port,
      host: '127.0.0.1',
      path,
      agent: false,
      headers: { Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c', 'HTTP2-Settings': 'AAMAAABkAAQAoAAAAAIAAAAA' },
    }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { body += chunk })
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }))
    }).on('error', reject)
  })
}

// ---------------------------------------------------------------------------

describe('flag off', () => {
  it('attaches nothing: an upgrade request is an ordinary request that Fastify answers with 404', async () => {
    const { app, url } = await startApp({ enabled: false })
    expect(app.server.listenerCount('upgrade')).toBe(0)
    expect(app.live).toBe(liveDisabled)

    const refusal = await refusedUpgrade(url)
    expect(refusal.status).toBe(404)
    expect(JSON.parse(refusal.body)).toMatchObject({ statusCode: 404, error: 'Not Found' })
    // Set by the onSend hook: the request went through Fastify.
    expect(refusal.headers['api-version']).toBe(API_VERSION)
    expect(liveLog()).toEqual([])
  })

  it('leaves the routes that report an access change as they were', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { app } = await startApp({ enabled: false })
    const headers = authorization(await tokenFor(sam))
    const members = `/api/v1/projects/${project.id}/members`

    const invited = await app.inject({ method: 'POST', url: members, headers, payload: { email: 'nieuw@example.com', role: 'viewer' } })
    expect(invited.statusCode).toBe(201)
    const changed = await app.inject({ method: 'PUT', url: `${members}/${noor.id}`, headers, payload: { role: 'editor' } })
    expect(changed.statusCode).toBe(200)
    expect((await app.inject({ method: 'DELETE', url: `${members}/${noor.id}`, headers })).statusCode).toBe(204)
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/assessments/${assessment.id}`, headers })).statusCode).toBe(204)
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/projects/${project.id}`, headers })).statusCode).toBe(204)
    expect(liveLog()).toEqual([])
  })

  it('leaves the save and the comment routes as they were', async () => {
    const { sam, assessment } = await scene()
    const { app } = await startApp({ enabled: false })
    const token = await tokenFor(sam)
    const headers = authorization(token)
    const comments = `/api/v1/assessments/${assessment.id}/comments`

    const answer = await save(app, assessment.id, token, { state: stateWith({ '1.1': 'een' }), expectedVersion: 1 })
    expect(answer.json()).toMatchObject({ currentVersion: 2 })
    const created = await app.inject({ method: 'POST', url: comments, headers, payload: { fieldId: '2.1', body: 'Klopt dit?' } })
    expect(created.statusCode).toBe(201)
    const comment = `${comments}/${created.json().id}`
    expect((await app.inject({ method: 'PATCH', url: comment, headers, payload: { body: 'Klopt dit nog?' } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'PATCH', url: comment, headers, payload: { resolvedAt: new Date().toISOString() } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'DELETE', url: comment, headers })).statusCode).toBe(204)
    expect(liveLog()).toEqual([])
  })
})

describe('requests that ask for another upgrade than a websocket', () => {
  it('leaves a cleartext HTTP/2 upgrade to Fastify, exactly as with the flag off', async () => {
    const answers: Refusal[] = []
    for (const enabled of [false, true]) {
      const { port } = await startApp({ enabled })
      const answer = await h2cRequest(port, '/api/health')
      delete answer.headers.date
      answers.push(answer)
    }

    expect(answers[1]).toEqual(answers[0])
    expect(answers[1].status).toBe(200)
    expect(answers[1].headers['api-version']).toBe(API_VERSION)
    expect(JSON.parse(answers[1].body)).toMatchObject({ status: 'ok' })
  })

  it('takes a websocket upgrade whatever the case of the header value', async () => {
    const { port } = await startApp()
    const socket = openTcp(port)
    socket.write(upgradeRequest().replace('Upgrade: websocket', 'Upgrade: WebSocket'))
    const [head] = await once(socket, 'data') as [Buffer]
    expect(head.toString('latin1')).toMatch(/^HTTP\/1\.1 101 /)
  })
})

describe('upgrade requests that are refused', () => {
  it.each([
    `${LIVE_PATH}/`,
    `${LIVE_PATH}/proef`,
    '/api/v1/live2',
    '/api/health',
    '/',
  ])('answers 404 on %s', async (path) => {
    const { port } = await startApp()
    const refusal = await refusedUpgrade(`ws://127.0.0.1:${port}${path}`)
    expect(refusal.status).toBe(404)
    expect(refusal.headers['content-type']).toBe('application/problem+json')
    expect(JSON.parse(refusal.body)).toEqual({
      type: 'https://httpproblems.com/http-status/404',
      title: 'Niet gevonden',
      status: 404,
      detail: 'Deze route bestaat niet.',
      instance: path,
    })
  })

  it('refuses a query string, so a token can never be passed in the URL, and does not log the request', async () => {
    const { url } = await startApp()
    const token = await signToken()
    const refusal = await refusedUpgrade(`${url}?token=${token}`)
    expect(refusal.status).toBe(404)
    // The afterEach looks for the token in everything that was logged.
    expect(log.map(line => line.msg)).toEqual([expect.stringMatching(/^Server listening/)])
  })

  it('closes the connection after the answer', async () => {
    const { port } = await startApp()
    const answer = await tcpExchange(port, upgradeRequest([`Origin: ${ORIGIN}`], '/api/v1/elders'))
    const [head, body] = answer.split('\r\n\r\n')
    expect(head.split('\r\n')).toEqual([
      'HTTP/1.1 404 Not Found',
      'Content-Type: application/problem+json',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Cache-Control: no-store',
      `API-Version: ${API_VERSION}`,
      'Connection: close',
    ])
    expect(JSON.parse(body).status).toBe(404)
  })

  it('answers 403 problem+json when the Origin header is missing, and logs it', async () => {
    const { url } = await startApp()

    const refusal = await refusedUpgrade(url, {})
    expect(refusal.status).toBe(403)
    expect(refusal.headers['content-type']).toBe('application/problem+json')
    expect(refusal.headers['cache-control']).toBe('no-store')
    expect(refusal.headers['api-version']).toBe(API_VERSION)
    expect(JSON.parse(refusal.body)).toEqual({
      type: 'https://httpproblems.com/http-status/403',
      title: 'Geen toegang',
      status: 403,
      detail: 'Vanaf deze herkomst is geen live-verbinding toegestaan.',
      instance: LIVE_PATH,
    })
    expect(liveLog()).toEqual([{ level: WARN, msg: 'Live: upgrade refused, origin not allowed', allowed: [ORIGIN] }])
  })

  it.each([
    'https://kwaadaardig.example',
    'http://localhost:5175',
    'https://localhost:5174',
    `${ORIGIN}/`,
    'null',
  ])('answers 403 for the foreign origin %s', async (origin) => {
    const { url } = await startApp()

    const refusal = await refusedUpgrade(url, { origin })
    expect(refusal.status).toBe(403)
    expect(liveLog()).toEqual([{ level: WARN, msg: 'Live: upgrade refused, origin not allowed', origin, allowed: [ORIGIN] }])
  })

  it('logs at most 200 characters of a refused origin', async () => {
    const { url } = await startApp()

    const refusal = await refusedUpgrade(url, { origin: `https://${'a'.repeat(500)}.example` })
    expect(refusal.status).toBe(403)
    expect(liveLog()[0].origin).toBe(`https://${'a'.repeat(192)}`)
  })

  it('accepts every configured origin, with or without a trailing slash in the configuration', async () => {
    const { url } = await startApp({ allowedOrigins: ['https://een.example/', 'https://twee.example'] })

    await openSocket(url, { origin: 'https://een.example' })
    await openSocket(url, { origin: 'https://twee.example' })
    expect((await refusedUpgrade(url, { origin: 'https://drie.example' })).status).toBe(403)
    expect(liveLog()).toEqual([{
      level: WARN,
      msg: 'Live: upgrade refused, origin not allowed',
      origin: 'https://drie.example',
      allowed: ['https://een.example', 'https://twee.example'],
    }])
    expect((await refusedUpgrade(url)).status).toBe(403)
  })

  it('survives a connection that breaks while it is being refused', async () => {
    const { app, port, url } = await startApp()
    // Registered after the module's own listener, so it runs after the refusal
    // was written. Without an error listener on the socket this destroy would
    // surface as an uncaught exception.
    app.server.once('upgrade', (_request, socket) => {
      socket.destroy(new Error('verbinding verbroken'))
    })
    const socket = openTcp(port)
    socket.resume()
    socket.write(upgradeRequest([]))
    await once(socket, 'close')

    expect((await refusedUpgrade(url, {})).status).toBe(403)
  })

  it('leaves a malformed handshake to the websocket library', async () => {
    const { port } = await startApp()
    const answer = await tcpExchange(port, upgradeRequest([`Origin: ${ORIGIN}`, 'Sec-WebSocket-Version: 12']))
    expect(answer).toMatch(/^HTTP\/1\.1 400 /)
  })
})

describe('login', () => {
  it.each<ProjectRole>(['viewer', 'commenter', 'editor', 'owner'])(
    'lets a %s in, read-only, tells the tab who it is and logs nothing',
    async (role) => {
      const { sam, project, assessment } = await scene()
      const user = role === 'owner' ? sam : await member(project.id, role)
      const { url } = await startApp()

      const client = await logIn(url, assessment.id, await tokenFor(user))
      expect(client.scopes).toEqual(['readonly'])
      expect(client.signals).toEqual([{ type: 'session', userId: user.id, role }])
      expect(client.provider.authorizedScope).toBe('readonly')
      expect(liveLog()).toEqual([])
    },
  )

  it('negotiates no compression, although the client offers it', async () => {
    const { url } = await startApp()
    const socket = await openSocket(url, { perMessageDeflate: true })
    expect(socket.extensions).toBe('')
  })

  it.each<[string, Partial<TokenClaims> | string]>([
    ['a string that is no token', 'geen-token'],
    ['an empty token', ''],
    ['an expired token', { expiresIn: '1 minute ago' }],
    ['a token without an expiry', { expiresIn: null }],
    ['a token from another issuer', { iss: 'https://ander.example/realms/x' }],
    ['a token signed with another algorithm', { alg: 'PS256' }],
    ['an ID token', { typ: 'ID' }],
    ['a token for another client', { azp: 'andere-client' }],
  ])('refuses %s as unauthenticated, without a query, and leaves the socket open', async (_label, claims) => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const select = vi.spyOn(db, 'select')

    const client = await refused(url, assessment.id, typeof claims === 'string' ? claims : await tokenFor(sam, claims))
    expect(client.refusals).toEqual(['unauthenticated'])
    expect(select).not.toHaveBeenCalled()
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'unauthenticated', cause: 'token' }])
    expect(client.socket.readyState).toBe(WebSocket.OPEN)
  })

  it('creates no account and claims no invitation: someone the REST API has never seen is refused', async () => {
    const { project, assessment } = await scene()
    // Invited by e-mail address, never logged in: the REST API would bind this
    // row to the first token with that address.
    const [invited] = await db
      .insert(users)
      .values({ email: 'uitgenodigd@example.com', displayName: 'Uitgenodigd' })
      .returning()
    await addMember(project.id, invited.id, 'editor')
    const { url } = await startApp()
    const writes = (['insert', 'update', 'delete', 'transaction'] as const).map(method => vi.spyOn(db, method))
    const before = await db.select().from(users)

    const token = await signToken({ sub: `nieuw-${randomUUID()}`, email: 'uitgenodigd@example.com' })
    const client = await refused(url, assessment.id, token)
    expect(client.refusals).toEqual(['forbidden'])
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'no-account' }])
    for (const write of writes) expect(write).not.toHaveBeenCalled()
    expect(await db.select().from(users)).toEqual(before)
  })

  it('gives one and the same refusal to someone without a role, for an assessment that is gone and for one that never was', async () => {
    const { sam, assessment } = await scene()
    const stranger = await person('Vreemde Vogel')
    const elsewhere = await createProject(stranger.id)
    await addMember(elsewhere.id, stranger.id, 'owner')
    const deleted = await createAssessment(elsewhere.id, stranger.id)
    await db.delete(assessmentInstances).where(eq(assessmentInstances.id, deleted.id))
    const { url } = await startApp()

    const answers = [
      await refused(url, assessment.id, await tokenFor(stranger)),
      await refused(url, deleted.id, await tokenFor(stranger)),
      await refused(url, randomUUID(), await tokenFor(sam)),
    ]
    for (const client of answers) expect(client.refusals).toEqual(['forbidden'])
    expect(liveLog()).toEqual(Array(3).fill({ level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'no-access' }))
  })

  it('lets a refused tab log in again on the same socket', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const tokens = [await tokenFor(sam, { expiresIn: '1 minute ago' }), await tokenFor(sam)]

    const client = await refused(url, assessment.id, () => tokens.shift()!)
    await client.provider.authenticate()
    await eventually(() => expect(client.scopes).toEqual(['readonly']))
    expect(client.sockets).toHaveLength(1)
    expect(client.signals).toEqual([{ type: 'session', userId: sam.id, role: 'owner' }])
  })

  it('closes the socket after three refused logins, and not before the third refusal has left', async () => {
    const { assessment } = await scene()
    const { url } = await startApp()

    const client = await refused(url, assessment.id, 'geen-token')
    await client.provider.authenticate()
    await eventually(() => expect(client.refusals).toHaveLength(2))
    expect(client.socket.readyState).toBe(WebSocket.OPEN)
    await client.provider.authenticate()

    expect(await closed(client)).toEqual({ code: 1008, reason: 'Te vaak geweigerd' })
    expect(client.refusals).toEqual(['unauthenticated', 'unauthenticated', 'unauthenticated'])
    await eventually(() => expect(liveLog()).toEqual([
      ...Array(3).fill({ level: INFO, msg: 'Live: login refused', reason: 'unauthenticated', cause: 'token' }),
      closedLine(1008, 'server', false),
    ]))
  })

  it('closes with 4408 when no login arrives before the deadline', async () => {
    const { url } = await startApp({ authTimeoutMs: 150 })
    const opened = Date.now()
    const socket = await openSocket(url)

    expect(await nextClose(socket)).toEqual({ code: 4408, reason: 'Niet op tijd ingelogd' })
    expect(Date.now() - opened).toBeGreaterThanOrEqual(140)
    await eventually(() => expect(liveLog()).toEqual([closedLine(4408, 'server', false)]))
  })

  it('holds a refused login to the same deadline, and no longer applies it after a login', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp({ authTimeoutMs: 150 })

    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const knocking = await refused(url, assessment.id, 'geen-token')
    expect(await closed(knocking)).toEqual({ code: 4408, reason: 'Niet op tijd ingelogd' })
    expect(client.closes).toEqual([])
    expect(client.socket.readyState).toBe(WebSocket.OPEN)
  })

  it('ends only the connection whose account lookup fails, and logs what kind of failure it was and nothing of the query', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const bystander = await logIn(url, assessment.id, await tokenFor(sam))
    // Postgres refuses a NUL in a text parameter: a real query that really fails.
    const sub = `geheim-${randomUUID()}`
    secrets.add(sub)

    const client = connect(url, assessment.id, await signToken({ sub: `${sub}\u0000`, email: 'geheim-adres@example.com', name: 'Geheime Naam' }))
    secrets.add('geheim-adres').add('Geheime Naam')
    expect(await closed(client)).toEqual({ code: 1011, reason: 'Interne fout' })
    await eventually(() => expect(liveLog()).toEqual([
      { level: ERROR, msg: 'Live: login failed', error: 'DrizzleQueryError', cause: 'PostgresError', code: '22021' },
      closedLine(1011, 'server', false),
    ]))

    expect(bystander.closes).toEqual([])
    await handledEverythingFrom(bystander)
    const projects = await app.inject({ url: '/api/v1/projects', headers: authorization(await tokenFor(sam)) })
    expect(projects.statusCode).toBe(200)
  })

  it.each<[string, unknown, Record<string, unknown>]>([
    ['an error without a cause or a code', new Error('SELECT geheim'), { error: 'Error' }],
    ['a cause that is no error', new TypeError('geheim', { cause: 'geheim' }), { error: 'TypeError' }],
    ['a code that is no string', Object.assign(new RangeError('geheim'), { code: 42 }), { error: 'RangeError' }],
    ['something that is no error at all', 'geheim', { error: 'string' }],
  ])('logs %s by its kind alone', async (_label, failure, kind) => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    secrets.add('geheim')
    vi.spyOn(db, 'select').mockImplementationOnce(() => {
      throw failure
    })

    const client = connect(url, assessment.id, await tokenFor(sam))
    expect(await closed(client)).toEqual({ code: 1011, reason: 'Interne fout' })
    expect(liveLog()[0]).toEqual({ level: ERROR, msg: 'Live: login failed', ...kind })
  })
})

describe('one document per socket', () => {
  it.each<[string, (id: string) => string]>([
    ['a name that is no id', () => 'geen-uuid'],
    ['an id in upper case', id => id.toUpperCase()],
    ['an empty name', () => ''],
    ['an id with something after it', id => `${id}/x`],
  ])('refuses %s without a query and without a word on the console', async (_label, name) => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const select = vi.spyOn(db, 'select')

    const client = await refused(url, name(assessment.id), await tokenFor(sam))
    expect(client.refusals).toEqual(['forbidden'])
    expect(select).not.toHaveBeenCalled()
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'document-name' }])
  })

  it('refuses the name a provider with session awareness uses', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()

    const client = await refused(url, assessment.id, await tokenFor(sam), { sessionAwareness: true })
    expect(client.refusals).toEqual(['forbidden'])
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'document-name' }])
  })

  it('serves the first document a socket names, and refuses a second one', async () => {
    const { sam, project, assessment } = await scene()
    const second = await createAssessment(project.id, sam.id)
    ids.add(second.id)
    const { url } = await startApp()
    const select = vi.spyOn(db, 'select')

    const client = await logIn(url, assessment.id, await tokenFor(sam))
    expect(select).toHaveBeenCalledTimes(2)
    const refusals: string[] = []
    const other = new HocuspocusProvider({
      websocketProvider: client.provider.configuration.websocketProvider,
      name: second.id,
      token: await tokenFor(sam),
      onAuthenticationFailed: ({ reason }) => refusals.push(reason),
    })
    other.attach()
    await eventually(() => expect(refusals).toEqual(['forbidden']))
    other.destroy()

    expect(select).toHaveBeenCalledTimes(2)
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'document-name' }])
    await handledEverythingFrom(client)
  })

  it('drops what is sent for another document, and closes after three logins for one', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const other = randomUUID()

    // Arrives as one piece: the socket is still open when the fourth is read.
    inOneSegment(client.socket, [
      awarenessFrame(other, [[1, 1, { section: '1' }]]),
      authFrame(other, 'x'),
      authFrame(other, 'x'),
      authFrame(other, 'x'),
      authFrame(other, 'x'),
    ])
    expect(await closed(client)).toEqual({ code: 1008, reason: 'Te vaak geweigerd' })
    await eventually(() => expect(liveLog()).toEqual([
      ...Array(4).fill({ level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'document-name' }),
      closedLine(1008, 'server', true),
    ]))
  })
})

describe('what a connection can do', () => {
  it('answers the sync steps a provider sends by itself, and takes none of them for an attempt to write', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    for (let round = 0; round < 3; round += 1) await handledEverythingFrom(client)
    expect(client.provider.synced).toBe(true)
    expect(client.closes).toEqual([])
    expect(liveLog()).toEqual([])

    client.provider.destroy()
    await eventually(() => expect(liveLog()).toEqual([closedLine(1005, 'client', true)]))
    await nothingLeftBehind(app)
  })

  it.each<ProjectRole>(['editor', 'owner'])('applies nothing a %s writes to the document, and says so', async (role) => {
    const { sam, project, assessment } = await scene()
    const writer = role === 'owner' ? sam : await member(project.id, role)
    const { url } = await startApp()
    const reader = await logIn(url, assessment.id, await tokenFor(await member(project.id, 'viewer', 'Lezer')))
    const client = await logIn(url, assessment.id, await tokenFor(writer))

    client.provider.document.getMap('antwoorden').set('2.1', 'geschreven')
    // A sync step carries the same change once more.
    client.provider.forceSync()
    // The server handles the frames of one socket in order: once the reader
    // sees this position, the change before it has been dealt with.
    client.provider.awareness!.setLocalState({ section: '2' })
    await eventually(() => expect(reader.others()).toMatchObject([{ section: '2' }]))

    expect(reader.provider.document.getMap('antwoorden').size).toBe(0)
    expect(client.provider.hasUnsyncedChanges).toBe(true)
    const late = await logIn(url, assessment.id, await tokenFor(sam))
    await handledEverythingFrom(late)
    expect(late.provider.document.getMap('antwoorden').size).toBe(0)
    expect(Y.encodeStateAsUpdate(late.provider.document)).toEqual(Y.encodeStateAsUpdate(new Y.Doc()))
    expect(client.closes).toEqual([])
    expect(liveLog()).toEqual([])
  })

  it('ignores a stateless message from a client and a text frame', async () => {
    const { sam, project, assessment } = await scene()
    const { url } = await startApp()
    const colleague = await logIn(url, assessment.id, await tokenFor(await member(project.id, 'editor')))
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    client.provider.sendStateless(JSON.stringify({ type: 'changed', revision: 99 }))
    client.socket.send('{"type":"changed"}')
    await handledEverythingFrom(client)
    await handledEverythingFrom(colleague)

    expect(colleague.signals).toHaveLength(1)
    expect(client.signals).toHaveLength(1)
    expect(client.closes).toEqual([])
    expect(liveLog()).toEqual([])
  })

  // Hocuspocus has no handler for these. It would print a line on the console
  // for each, with the connection left open to send the next.
  it.each<[string, (name: string) => Buffer]>([
    ['a sync status', name => frame(name, 8, varUint(1))],
    ['a ping of the protocol', name => frame(name, 9)],
    ['a pong of the protocol', name => frame(name, 10)],
    ['a message type that does not exist', name => frame(name, 4242)],
    ['an auth frame that says permission denied', name => frame(name, MESSAGE.auth, varUint(1), varString('forbidden'))],
    ['an auth frame that says authenticated', name => frame(name, MESSAGE.auth, varUint(2), varString('read-write'))],
    ['an auth frame that stops after its type', name => frame(name, MESSAGE.auth)],
  ])('drops %s without a word, before the login and after it', async (_label, unhandled) => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const select = vi.spyOn(db, 'select')

    // Before the login: not kept for later, and not taken for a login.
    const early = await openSocket(url)
    const received: string[] = []
    early.on('message', (data: Buffer) => received.push(data.toString('latin1')))
    for (let sent = 0; sent < 2 * LIVE_UNAUTHENTICATED_QUEUE.messages; sent += 1) early.send(unhandled(assessment.id))
    await wait(100)
    expect(received).toEqual([])
    expect(select).not.toHaveBeenCalled()
    early.send(authFrame(assessment.id, await tokenFor(sam)))
    await eventually(() => expect(received.join('')).toContain('"type":"session"'))

    const client = await logIn(url, assessment.id, await tokenFor(sam))
    for (let sent = 0; sent < 5; sent += 1) client.socket.send(unhandled(assessment.id))
    await handledEverythingFrom(client)
    expect(client.signals).toHaveLength(1)
    expect(client.closes).toEqual([])
    expect(early.readyState).toBe(WebSocket.OPEN)
    expect(liveLog()).toEqual([])

    early.close()
    client.provider.destroy()
    await nothingLeftBehind(app)
  })

  it('ends the connection of a client that tries to broadcast, with a real close, and passes nothing on', async () => {
    consoleExpected = true
    const { sam, project, assessment } = await scene()
    const { app, url } = await startApp()
    const colleague = await logIn(url, assessment.id, await tokenFor(await member(project.id, 'editor')))
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    client.socket.send(frame(assessment.id, MESSAGE.broadcastStateless, varString(JSON.stringify({ type: 'changed' }))))
    expect(await closed(client)).toEqual({ code: 1000, reason: 'Verbinding beëindigd' })
    await handledEverythingFrom(colleague)
    expect(colleague.signals).toHaveLength(1)
    await eventually(() => expect(liveLog()).toEqual([closedLine(1000, 'server', true)]))

    colleague.provider.destroy()
    await nothingLeftBehind(app)
  })

  it('closes the websocket of a tab that says goodbye to its document only', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp({ maxConnectionsPerUser: 1 })
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    client.socket.send(frame(assessment.id, MESSAGE.close))
    expect(await closed(client)).toEqual({ code: 1000, reason: 'Verbinding beëindigd' })
    // Its place is free again.
    await logIn(url, assessment.id, await tokenFor(sam))
    expect(liveLog()).toEqual([closedLine(1000, 'server', true)])
    clients.at(-1)!.provider.destroy()
    await nothingLeftBehind(app)
  })

  it.each<[string, Buffer]>([
    ['an empty frame', Buffer.alloc(0)],
    ['a frame that ends in the middle of a number', Buffer.from([0x80])],
    ['a frame that promises a longer name than it has', Buffer.from([0x05, 0x61])],
    ['a name without a message type', Buffer.from(varString(randomUUID()))],
  ])('closes with 1008 on %s', async (_label, data) => {
    const { app, url } = await startApp()
    const socket = await openSocket(url)

    socket.send(data)
    expect(await nextClose(socket)).toEqual({ code: 1008, reason: 'Ongeldig bericht' })
    await eventually(() => expect(liveLog()).toEqual([closedLine(1008, 'server', false)]))
    await nothingLeftBehind(app)
  })

  it('handles nothing that arrives after it decided to close', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const select = vi.spyOn(db, 'select')
    const socket = await openSocket(url)

    inOneSegment(socket, [Buffer.from([0x80]), authFrame(assessment.id, await tokenFor(sam)), 'tekst'])
    expect(await nextClose(socket)).toEqual({ code: 1008, reason: 'Ongeldig bericht' })
    expect(select).not.toHaveBeenCalled()
    await eventually(() => expect(liveLog()).toEqual([closedLine(1008, 'server', false)]))
  })

  it('keeps what a tab sends ahead of its login, up to the size of the queue', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const socket = await openSocket(url)
    const received: string[] = []
    socket.on('message', (data: Buffer) => received.push(data.toString('latin1')))

    for (let sent = 0; sent < LIVE_UNAUTHENTICATED_QUEUE.messages; sent += 1) {
      socket.send(awarenessFrame(assessment.id, [[7, sent + 1, { section: '1' }]]))
    }
    socket.send(authFrame(assessment.id, await tokenFor(sam)))
    await eventually(() => expect(received.join('')).toContain('"type":"session"'))
    expect(socket.readyState).toBe(WebSocket.OPEN)
    expect(liveLog()).toEqual([])
  })

  it('closes a socket that sends more than that before it logs in', async () => {
    consoleExpected = true
    const { assessment } = await scene()
    const { app, url } = await startApp()
    const socket = await openSocket(url)

    for (let sent = 0; sent <= LIVE_UNAUTHENTICATED_QUEUE.messages; sent += 1) {
      socket.send(awarenessFrame(assessment.id, [[7, sent + 1, { section: '1' }]]))
    }
    expect(await nextClose(socket)).toEqual({ code: 4205, reason: 'Reset Connection' })
    await eventually(() => expect(liveLog()).toEqual([closedLine(4205, 'server', false)]))
    expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('unauthenticated message queue length limit exceeded'))
    await nothingLeftBehind(app)
  })

  it('closes a socket whose queue grows over its size in bytes', async () => {
    consoleExpected = true
    const { assessment } = await scene()
    const { url } = await startApp()
    const socket = await openSocket(url)

    const filler = 'x'.repeat(LIVE_UNAUTHENTICATED_QUEUE.bytes / 2)
    socket.send(awarenessFrame(assessment.id, [[7, 1, { filler }]]))
    socket.send(awarenessFrame(assessment.id, [[7, 2, { filler }]]))
    expect(await nextClose(socket)).toEqual({ code: 4205, reason: 'Reset Connection' })
    expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('unauthenticated message queue size limit exceeded'))
  })
})

describe('presence', () => {
  it('shows two people to each other, each under the name the backend knows', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { url } = await startApp()
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    const noorsTab = await logIn(url, assessment.id, await tokenFor(noor))

    samsTab.provider.awareness!.setLocalState({ namespace: 'dpia', section: '2', field: '2.1.3[0]' })
    noorsTab.provider.awareness!.setLocalState({ namespace: 'prescan', section: '1', field: null })
    await eventually(() => {
      expect(noorsTab.others()).toEqual([
        { user: { id: sam.id, name: 'Sam de Vries' }, namespace: 'dpia', section: '2', field: '2.1.3[0]' },
      ])
      expect(samsTab.others()).toEqual([
        { user: { id: noor.id, name: 'Noor Bakker' }, namespace: 'prescan', section: '1', field: null },
      ])
    })
    // A tab does not get its own state back as the backend rewrote it.
    expect(samsTab.provider.awareness!.getLocalState()).toEqual({ namespace: 'dpia', section: '2', field: '2.1.3[0]' })
    expect(liveLog()).toEqual([])
  })

  it('replaces a forged person, drops unknown keys and empties a position of the wrong shape', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const { url } = await startApp()
    const noorsTab = await logIn(url, assessment.id, await tokenFor(noor))
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))

    samsTab.provider.awareness!.setLocalState({
      user: { id: noor.id, name: 'Noor Bakker', role: 'owner' },
      namespace: 'aiia',
      section: 'constructor',
      field: '<img src=x onerror=alert(1)>',
      cursor: { anchor: 4, head: 9 },
      color: '#ff0000',
    })
    await eventually(() => expect(noorsTab.others()).toEqual([
      { user: { id: sam.id, name: 'Sam de Vries' }, namespace: null, section: null, field: null },
    ]))
  })

  it('shows who is there to someone who joins later', async () => {
    const { sam, project, assessment } = await scene()
    const { url } = await startApp()
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    samsTab.provider.awareness!.setLocalState({ namespace: 'iama', section: '1.0', field: '2.2A' })
    await handledEverythingFrom(samsTab)

    const late = await logIn(url, assessment.id, await tokenFor(await member(project.id, 'commenter')))
    await eventually(() => expect(late.others()).toEqual([
      { user: { id: sam.id, name: 'Sam de Vries' }, namespace: 'iama', section: '1.0', field: '2.2A' },
    ]))
  })

  it('ignores a state and a removal for the client id of a colleague, and does not disturb what that colleague sends next', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const mallory = await member(project.id, 'viewer', 'Mallory Kwaad')
    const { url } = await startApp()
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    const noorsTab = await logIn(url, assessment.id, await tokenFor(noor))
    const mallorysTab = await logIn(url, assessment.id, await tokenFor(mallory))
    noorsTab.provider.awareness!.setLocalState({ section: '2' })
    await eventually(() => expect(samsTab.others()).toMatchObject([{ section: '2' }]))

    const noorsClientId = noorsTab.provider.document.clientID
    // With a clock far ahead: had it been applied, nothing of Noor herself
    // would be accepted after it.
    mallorysTab.socket.send(awarenessFrame(assessment.id, [[noorsClientId, 1_000_000, { section: '9' }]]))
    mallorysTab.socket.send(awarenessFrame(assessment.id, [[noorsClientId, 1_000_001, null]]))
    await handledEverythingFrom(mallorysTab)
    expect(samsTab.others()).toEqual([{ user: { id: noor.id, name: 'Noor Bakker' }, namespace: null, section: '2', field: null }])

    noorsTab.provider.awareness!.setLocalState({ section: '3' })
    await eventually(() => expect(samsTab.others()).toMatchObject([{ user: { id: noor.id }, section: '3' }]))
    expect(mallorysTab.closes).toEqual([])
    expect(liveLog()).toEqual([])
  })

  it('takes someone out of the list when their tab leaves, and when it drops', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const { app, url } = await startApp()
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    const leaving = await logIn(url, assessment.id, await tokenFor(noor))
    const dropping = await logIn(url, assessment.id, await tokenFor(noor))
    leaving.provider.awareness!.setLocalState({ section: '1' })
    dropping.provider.awareness!.setLocalState({ section: '2' })
    await eventually(() => expect(samsTab.others()).toHaveLength(2))

    leaving.provider.destroy()
    await eventually(() => expect(samsTab.others()).toMatchObject([{ section: '2' }]))
    dropping.socket.terminate()
    await eventually(() => expect(samsTab.others()).toEqual([]))
    await eventually(() => expect(liveLog()).toEqual([closedLine(1005, 'client', true), closedLine(1006, 'dropped', true)]))

    samsTab.provider.destroy()
    await nothingLeftBehind(app)
  })

  it('lets one connection speak for one client id, however many states one message carries', async () => {
    const { sam, project, assessment } = await scene()
    const mallory = await member(project.id, 'viewer', 'Mallory Kwaad')
    const { url } = await startApp()
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    const mallorysTab = await logIn(url, assessment.id, await tokenFor(mallory), { awareness: false })

    const many = Array.from({ length: 300 }, (_, index): [number, number, unknown] => [1000 + index, 1, { field: `2.1.3[${index}]` }])
    mallorysTab.socket.send(awarenessFrame(assessment.id, many))
    mallorysTab.socket.send(awarenessFrame(assessment.id, [[5000, 1, { section: '7' }]]))
    mallorysTab.socket.send(awarenessFrame(assessment.id, [[1000, 2, { section: '8' }]]))
    await handledEverythingFrom(mallorysTab)

    await eventually(() => expect(samsTab.others()).toEqual([
      { user: { id: mallory.id, name: 'Mallory Kwaad' }, namespace: null, section: '8', field: null },
    ]))
    expect(mallorysTab.closes).toEqual([])
    expect(liveLog()).toEqual([])
  })

  it('drops the awareness updates a connection sends on top of its share, without closing it', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const { url } = await startApp({ maxPresenceUpdates: 3, presenceWindowMs: 400 })
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    const noorsTab = await logIn(url, assessment.id, await tokenFor(noor))

    // The provider sent one update of its own at the login.
    for (const section of ['1', '2', '3', '4', '5']) noorsTab.provider.awareness!.setLocalState({ section })
    await handledEverythingFrom(noorsTab)
    await eventually(() => expect(samsTab.others()).toMatchObject([{ section: '2' }]))
    expect(noorsTab.closes).toEqual([])
    expect(liveLog()).toEqual([])

    // A new window: the next one counts again.
    await new Promise(resolve => setTimeout(resolve, 450))
    noorsTab.provider.awareness!.setLocalState({ section: '6' })
    await eventually(() => expect(samsTab.others()).toMatchObject([{ section: '6' }]))
  })

  it('keeps a client id for its person while the document is open, and forgets it when the last tab has left', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const { app, url } = await startApp()
    const watching = await logIn(url, assessment.id, await tokenFor(noor))
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam), { awareness: false })
    samsTab.socket.send(awarenessFrame(assessment.id, [[77, 1, { section: '1' }]]))
    await eventually(() => expect(watching.others()).toMatchObject([{ user: { id: sam.id } }]))
    samsTab.provider.destroy()
    await eventually(() => expect(watching.others()).toEqual([]))

    // Noor cannot take the id while Sam is away.
    const taking = await logIn(url, assessment.id, await tokenFor(noor), { awareness: false })
    taking.socket.send(awarenessFrame(assessment.id, [[77, 5, { section: '2' }]]))
    await handledEverythingFrom(taking)
    expect(watching.others()).toEqual([])
    // Sam can, on a new connection.
    const back = await logIn(url, assessment.id, await tokenFor(sam), { awareness: false })
    back.socket.send(awarenessFrame(assessment.id, [[77, 9, { section: '3' }]]))
    await eventually(() => expect(watching.others()).toMatchObject([{ user: { id: sam.id }, section: '3' }]))

    for (const client of [watching, taking, back]) client.provider.destroy()
    await nothingLeftBehind(app)
    const samWatching = await logIn(url, assessment.id, await tokenFor(sam))
    const noorAgain = await logIn(url, assessment.id, await tokenFor(noor), { awareness: false })
    noorAgain.socket.send(awarenessFrame(assessment.id, [[77, 1, { section: '4' }]]))
    await eventually(() => expect(samWatching.others()).toMatchObject([{ user: { id: noor.id }, section: '4' }]))
  })

  it('applies nothing of a removal that is still on its way when the connection ends', async () => {
    const { sam, project, assessment } = await scene()
    const { url } = await startApp()
    const watching = await logIn(url, assessment.id, await tokenFor(await member(project.id, 'viewer')))
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    samsTab.provider.awareness!.setLocalState({ section: '1' })
    await eventually(() => expect(watching.others()).toHaveLength(1))

    inOneSegment(samsTab.socket, [
      awarenessFrame(assessment.id, [[samsTab.provider.document.clientID, 50, null]]),
      Buffer.from([0x80]),
    ])
    expect(await closed(samsTab)).toEqual({ code: 1008, reason: 'Ongeldig bericht' })
    await eventually(() => expect(watching.others()).toEqual([]))
    await handledEverythingFrom(watching)
  })

  it('brings two tabs back to each other right after a reconnect, with what the frontend does about the clocks', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const { url } = await startApp()
    let samsToken = await tokenFor(sam)
    const samsTab = await logIn(url, assessment.id, () => samsToken, { reconnectAfter: 50, frontendClockMeasures: true })
    const noorsTab = await logIn(url, assessment.id, await tokenFor(noor), { frontendClockMeasures: true })
    samsTab.provider.awareness!.setLocalState({ section: '1' })
    noorsTab.provider.awareness!.setLocalState({ section: '2' })
    await eventually(() => {
      expect(noorsTab.others()).toMatchObject([{ user: { id: sam.id }, section: '1' }])
      expect(samsTab.others()).toMatchObject([{ user: { id: noor.id }, section: '2' }])
    })

    // The backend ends Sam's connection with 4401. Neither tab changes its
    // position after this, so nothing but the login can bring them back.
    const reconnecting = Date.now()
    samsToken = await tokenFor(noor)
    await samsTab.provider.sendToken()
    samsToken = await tokenFor(sam)
    expect(await closed(samsTab)).toEqual({ code: 4401, reason: 'Token van een ander account' })
    await eventually(() => expect(noorsTab.others()).toEqual([]))

    await eventually(() => {
      expect(samsTab.scopes).toHaveLength(2)
      expect(noorsTab.others()).toMatchObject([{ user: { id: sam.id }, section: '1' }])
      expect(samsTab.others()).toMatchObject([{ user: { id: noor.id }, section: '2' }])
    })
    // Long before the renewal a browser sends every 15 seconds.
    expect(Date.now() - reconnecting).toBeLessThan(5000)
    expect(samsTab.sockets).toHaveLength(2)
  })
})

function expiryOf(token: string): number {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp * 1000
}

// The server has finished with every token it was sent: Hocuspocus does not
// wait for the token hook, so no later message tells.
async function tokenChecksDone(verify: MockInstance<typeof crypto.subtle.verify>, count: number) {
  await eventually(() => expect(verify).toHaveBeenCalledTimes(count))
  await Promise.all(verify.mock.results.map(result => result.value))
  await new Promise(resolve => setImmediate(resolve))
}

describe('token refresh and expiry', () => {
  it('asks for a new token ahead of the expiry, keeps the connection on it and ends it when that one expires', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp({ tokenRefreshLeadMs: 1500, tokenRetryMinMs: 100 })
    const tokens = [await tokenFor(sam, { expiresIn: '2s' })]
    let asked = 0
    const client = await logIn(url, assessment.id, () => {
      asked += 1
      return tokens.at(-1)!
    })
    tokens.push(await tokenFor(sam, { expiresIn: '4s' }))
    expect(expiryOf(tokens[1])).toBeGreaterThan(expiryOf(tokens[0]))

    await new Promise(resolve => setTimeout(resolve, expiryOf(tokens[0]) - Date.now() + 300))
    expect(asked).toBeGreaterThanOrEqual(2)
    expect(client.closes).toEqual([])
    expect(client.socket.readyState).toBe(WebSocket.OPEN)

    expect(await closed(client)).toEqual({ code: 4401, reason: 'Token verlopen' })
    expect(Date.now()).toBeGreaterThanOrEqual(expiryOf(tokens[1]) - 20)
    await eventually(() => expect(liveLog()).toEqual([closedLine(4401, 'server', true)]))
    await nothingLeftBehind(app)
  })

  it('asks again and again when the answer is the token it has, and closes with 4401 at the expiry', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp({ tokenRefreshLeadMs: 1500, tokenRetryMinMs: 100 })
    const token = await tokenFor(sam, { expiresIn: '2s' })
    const select = vi.spyOn(db, 'select')
    let asked = 0
    const client = await logIn(url, assessment.id, () => {
      asked += 1
      return token
    })

    expect(await closed(client)).toEqual({ code: 4401, reason: 'Token verlopen' })
    expect(Date.now()).toBeGreaterThanOrEqual(expiryOf(token) - 20)
    expect(asked).toBeGreaterThanOrEqual(3)
    // The login, and nothing for a token that is not newer.
    expect(select).toHaveBeenCalledTimes(2)
  })

  it('closes with 4401 when the new token is of another account', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'owner')
    const { url } = await startApp()
    let token = await tokenFor(sam)
    const client = await logIn(url, assessment.id, () => token)

    token = await tokenFor(noor, { expiresIn: '2h' })
    await client.provider.sendToken()
    expect(await closed(client)).toEqual({ code: 4401, reason: 'Token van een ander account' })
    await eventually(() => expect(liveLog()).toEqual([
      { level: WARN, msg: 'Live: connection closed, token of another account' },
      closedLine(4401, 'server', true),
    ]))
  })

  it('leaves the connection alone for a token that is no good, the same or older, and asks the database nothing', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const first = await tokenFor(sam, { expiresIn: '2h' })
    let token = first
    const client = await logIn(url, assessment.id, () => token)
    const select = vi.spyOn(db, 'select')
    const verify = vi.spyOn(crypto.subtle, 'verify')

    await client.provider.sendToken()
    token = await tokenFor(sam, { expiresIn: '1h' })
    await client.provider.sendToken()
    await tokenChecksDone(verify, 2)
    expect(liveLog()).toEqual([])

    for (token of ['geen-token', await tokenFor(sam, { expiresIn: '1 minute ago' }), await tokenFor(sam, { azp: 'andere-client' })]) {
      await client.provider.sendToken()
    }
    await tokenChecksDone(verify, 4)
    expect(liveLog()).toEqual(Array(3).fill({ level: INFO, msg: 'Live: token refused', reason: 'unauthenticated', cause: 'token' }))
    expect(select).not.toHaveBeenCalled()
    expect(client.closes).toEqual([])
    await handledEverythingFrom(client)
  })

  it('looks at the access again with every newer token: a new role is passed on, a lost one ends the connection', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { url } = await startApp()
    let token = await tokenFor(noor)
    const client = await logIn(url, assessment.id, () => token)
    const bystander = await logIn(url, assessment.id, await tokenFor(sam))
    const membership = eq(projectMembers.userId, noor.id)

    // Changed on another pod: nobody tells this one.
    await db.update(projectMembers).set({ role: 'editor' }).where(membership)
    token = await tokenFor(noor, { expiresIn: '2h' })
    await client.provider.sendToken()
    await eventually(() => expect(client.signals).toEqual([
      { type: 'session', userId: noor.id, role: 'viewer' },
      { type: 'session', userId: noor.id, role: 'editor' },
    ]))

    await db.delete(projectMembers).where(membership)
    token = await tokenFor(noor, { expiresIn: '3h' })
    await client.provider.sendToken()
    expect(await closed(client)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    expect(bystander.signals).toHaveLength(1)
    expect(bystander.closes).toEqual([])
    await eventually(() => expect(liveLog()).toEqual([closedLine(4403, 'server', true)]))
  })

  it('does not take a newer token from an account that logged in too often, and says so', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp({ maxLoginsPerUserPerMinute: 1 })
    let token = await tokenFor(sam)
    const client = await logIn(url, assessment.id, () => token)
    const select = vi.spyOn(db, 'select')
    const verify = vi.spyOn(crypto.subtle, 'verify')

    token = await tokenFor(sam, { expiresIn: '2h' })
    await client.provider.sendToken()
    await tokenChecksDone(verify, 1)
    expect(liveLog()).toEqual([{ level: WARN, msg: 'Live: token not taken, too many logins for one account' }])
    expect(select).not.toHaveBeenCalled()
    expect(client.closes).toEqual([])
  })

  it('does nothing with a token that is still being checked when the connection ends', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const select = vi.spyOn(db, 'select')
    const verify = vi.spyOn(crypto.subtle, 'verify')

    inOneSegment(client.socket, [authFrame(assessment.id, await tokenFor(sam, { expiresIn: '2h' })), Buffer.from([0x80])])
    expect(await closed(client)).toEqual({ code: 1008, reason: 'Ongeldig bericht' })
    await tokenChecksDone(verify, 1)
    expect(select).not.toHaveBeenCalled()
    await eventually(() => expect(liveLog()).toEqual([closedLine(1008, 'server', true)]))
  })

  it('checks the access of a long-lived token on a timer: a new role is passed on, a lost one ends the connection', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { app, url } = await startApp({ accessCheckIntervalMs: 100 })
    const client = await logIn(url, assessment.id, await tokenFor(noor))
    const bystander = await logIn(url, assessment.id, await tokenFor(sam))
    const select = vi.spyOn(db, 'select')
    const membership = eq(projectMembers.userId, noor.id)

    // More than one round: the timer is set again after each check.
    await eventually(() => expect(select.mock.calls.length).toBeGreaterThanOrEqual(6))
    expect(client.signals).toHaveLength(1)

    await db.update(projectMembers).set({ role: 'commenter' }).where(membership)
    await eventually(() => expect(client.signals.at(-1)).toEqual({ type: 'session', userId: noor.id, role: 'commenter' }))
    expect(client.signals).toHaveLength(2)

    await db.delete(projectMembers).where(membership)
    expect(await closed(client)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    expect(bystander.closes).toEqual([])
    bystander.provider.destroy()
    await nothingLeftBehind(app)
  })

  it('ends only the connection whose access check fails', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { app, url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(noor))
    const bystander = await logIn(url, assessment.id, await tokenFor(sam))
    secrets.add('geheim')
    vi.spyOn(db, 'select').mockImplementationOnce(() => {
      throw new Error('SELECT geheim')
    })

    app.live.memberChanged(project.id, noor.id)
    expect(await closed(client)).toEqual({ code: 1011, reason: 'Interne fout' })
    await eventually(() => expect(liveLog()).toEqual([
      { level: ERROR, msg: 'Live: access check failed', error: 'Error' },
      closedLine(1011, 'server', true),
    ]))
    expect(bystander.closes).toEqual([])
    await handledEverythingFrom(bystander)
  })
})

describe('what the REST routes report', () => {
  it('tells a tab its new role when an owner changes it, and nobody else', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { app, url } = await startApp()
    const noorsTabs = [await logIn(url, assessment.id, await tokenFor(noor)), await logIn(url, assessment.id, await tokenFor(noor))]
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))

    const answer = await app.inject({
      method: 'PUT',
      url: `/api/v1/projects/${project.id}/members/${noor.id}`,
      headers: authorization(await tokenFor(sam)),
      payload: { role: 'editor' },
    })
    expect(answer.statusCode).toBe(200)
    for (const tab of noorsTabs) {
      await eventually(() => expect(tab.signals).toEqual([
        { type: 'session', userId: noor.id, role: 'viewer' },
        { type: 'session', userId: noor.id, role: 'editor' },
      ]))
    }
    await handledEverythingFrom(samsTab)
    expect(samsTab.signals).toHaveLength(1)
    expect(liveLog()).toEqual([])
  })

  it('ends with the last role when two changes follow each other', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { app, url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(noor))
    const headers = authorization(await tokenFor(sam))
    const memberUrl = `/api/v1/projects/${project.id}/members/${noor.id}`

    const answers = await Promise.all((['editor', 'commenter'] as const).map(role =>
      app.inject({ method: 'PUT', url: memberUrl, headers, payload: { role } })))
    expect(answers.map(answer => answer.statusCode)).toEqual([200, 200])
    const [{ role }] = await db.select({ role: projectMembers.role }).from(projectMembers).where(eq(projectMembers.userId, noor.id))
    await eventually(() => expect(client.signals.at(-1)).toEqual({ type: 'session', userId: noor.id, role }))
    await handledEverythingFrom(client)
    expect(client.signals.at(-1)).toEqual({ type: 'session', userId: noor.id, role })
    expect(client.closes).toEqual([])
  })

  it('closes the tabs of a member who is removed with 4403, in every assessment of that project and nowhere else', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const second = await createAssessment(project.id, sam.id)
    const elsewhere = await createProject(noor.id)
    await addMember(elsewhere.id, noor.id, 'owner')
    const other = await createAssessment(elsewhere.id, noor.id)
    for (const { id } of [second, elsewhere, other]) ids.add(id)
    const { app, url } = await startApp()
    const removed = [await logIn(url, assessment.id, await tokenFor(noor)), await logIn(url, second.id, await tokenFor(noor))]
    const kept = [await logIn(url, other.id, await tokenFor(noor)), await logIn(url, assessment.id, await tokenFor(sam))]

    const answer = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${project.id}/members/${noor.id}`,
      headers: authorization(await tokenFor(sam)),
    })
    expect(answer.statusCode).toBe(204)
    for (const tab of removed) expect(await closed(tab)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    for (const tab of kept) {
      await handledEverythingFrom(tab)
      expect(tab.closes).toEqual([])
    }
    await eventually(() => expect(liveLog()).toEqual([closedLine(4403, 'server', true), closedLine(4403, 'server', true)]))

    // The reconnect a provider makes by itself is refused.
    expect((await refused(url, assessment.id, await tokenFor(noor))).refusals).toEqual(['forbidden'])
    for (const tab of kept) tab.provider.destroy()
    clients.at(-1)!.provider.destroy()
    await nothingLeftBehind(app)
  })

  it('closes every tab on an assessment that is deleted, and leaves the other assessments of the project alone', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const second = await createAssessment(project.id, sam.id)
    ids.add(second.id)
    const { app, url } = await startApp()
    const gone = [await logIn(url, assessment.id, await tokenFor(sam)), await logIn(url, assessment.id, await tokenFor(noor))]
    const kept = await logIn(url, second.id, await tokenFor(noor))

    const answer = await app.inject({
      method: 'DELETE',
      url: `/api/v1/assessments/${assessment.id}`,
      headers: authorization(await tokenFor(sam)),
    })
    expect(answer.statusCode).toBe(204)
    for (const tab of gone) expect(await closed(tab)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    await handledEverythingFrom(kept)
    expect(kept.closes).toEqual([])
  })

  it('closes every tab in a project that is deleted, and leaves other projects alone', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const second = await createAssessment(project.id, sam.id)
    const elsewhere = await createProject(sam.id)
    await addMember(elsewhere.id, sam.id, 'owner')
    const other = await createAssessment(elsewhere.id, sam.id)
    for (const { id } of [second, elsewhere, other]) ids.add(id)
    const { app, url } = await startApp()
    const gone = [await logIn(url, assessment.id, await tokenFor(sam)), await logIn(url, second.id, await tokenFor(noor))]
    const kept = await logIn(url, other.id, await tokenFor(sam))

    const answer = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${project.id}`,
      headers: authorization(await tokenFor(sam)),
    })
    expect(answer.statusCode).toBe(204)
    for (const tab of gone) expect(await closed(tab)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    await handledEverythingFrom(kept)
    expect(kept.closes).toEqual([])
  })

  it('reads an id in upper case in a REST path as the database does: the tabs are told and closed just the same', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const piet = await member(project.id, 'editor', 'Piet Jansen')
    const second = await createAssessment(project.id, sam.id)
    const elsewhere = await createProject(sam.id)
    await addMember(elsewhere.id, sam.id, 'owner')
    const other = await createAssessment(elsewhere.id, sam.id)
    for (const { id } of [second, elsewhere, other]) ids.add(id)
    const { app, url } = await startApp()
    const headers = authorization(await tokenFor(sam))
    const noorsTab = await logIn(url, assessment.id, await tokenFor(noor))
    const pietsTab = await logIn(url, assessment.id, await tokenFor(piet))
    const onSecond = await logIn(url, second.id, await tokenFor(sam))
    const inOtherProject = await logIn(url, other.id, await tokenFor(sam))
    const upper = (id: string) => {
      expect(id.toUpperCase()).not.toBe(id)
      return id.toUpperCase()
    }
    const members = `/api/v1/projects/${upper(project.id)}/members`

    const changed = await app.inject({ method: 'PUT', url: `${members}/${upper(noor.id)}`, headers, payload: { role: 'commenter' } })
    expect(changed.statusCode).toBe(200)
    await eventually(() => expect(noorsTab.signals.at(-1)).toEqual({ type: 'session', userId: noor.id, role: 'commenter' }))

    expect((await app.inject({ method: 'DELETE', url: `${members}/${upper(piet.id)}`, headers })).statusCode).toBe(204)
    expect(await closed(pietsTab)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })

    expect((await app.inject({ method: 'DELETE', url: `/api/v1/assessments/${upper(second.id)}`, headers })).statusCode).toBe(204)
    expect(await closed(onSecond)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })

    expect((await app.inject({ method: 'DELETE', url: `/api/v1/projects/${upper(elsewhere.id)}`, headers })).statusCode).toBe(204)
    expect(await closed(inOtherProject)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })

    await handledEverythingFrom(noorsTab)
    expect(noorsTab.closes).toEqual([])
  })

  it('lets someone in right after they were added, although they were refused a moment ago and another pod took the request', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await person('Noor Bakker')
    const { url } = await startApp()
    const otherPod = await startApp()
    const token = await tokenFor(noor)

    const client = await refused(url, assessment.id, token)
    const answer = await otherPod.app.inject({
      method: 'POST',
      url: `/api/v1/projects/${project.id}/members`,
      headers: authorization(await tokenFor(sam)),
      payload: { email: noor.email, role: 'commenter' },
    })
    expect(answer.statusCode).toBe(201)

    await client.provider.authenticate()
    await eventually(() => expect(client.signals).toEqual([{ type: 'session', userId: noor.id, role: 'commenter' }]))
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'no-access' }])
  })

  it('asks the database again when an access change is reported while it was answering', async () => {
    const { sam, project, assessment } = await scene()
    const { app, url } = await startApp()
    const select = db.select.bind(db)
    // The lookup of the account, then the question who may see the assessment.
    const spy = vi.spyOn(db, 'select')
      .mockImplementationOnce(select)
      .mockImplementationOnce((...args: Parameters<typeof select>) => {
        app.live.memberChanged(project.id, sam.id)
        return select(...args)
      })

    await logIn(url, assessment.id, await tokenFor(sam))
    expect(spy).toHaveBeenCalledTimes(3)
  })
})

const OUTPUT_SCHEMA = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

// A state the save route takes.
function stateWith(answers: Record<string, string>, completedTasks: string[] = []) {
  const lastEditedAt = '2026-01-01T00:00:00Z'
  return {
    $schema: OUTPUT_SCHEMA,
    metadata: { createdAt: lastEditedAt, urn: 'urn:nl:dpia:3.0', completedTasks },
    answers: Object.fromEntries(Object.entries(answers).map(([field, value]) => [field, { value, lastEditedAt }])),
  }
}

function save(app: FastifyInstance, assessmentId: string, token: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'PUT', url: `/api/v1/assessments/${assessmentId}`, headers: authorization(token), payload })
}

const COMMENTS_CHANGED = { type: 'changed' }

function saved(revision: number) {
  return { type: 'changed', revision }
}

// Everything a tab was told since its login, once the server has nothing left
// to send it.
async function heard(client: Client, expected: unknown[]) {
  await eventually(() => expect(client.signals.slice(1)).toEqual(expected))
  await handledEverythingFrom(client)
  expect(client.signals.slice(1)).toEqual(expected)
}

// A query of the app waits for a row that another transaction holds.
async function waitingForRow() {
  const sql = postgres(DATABASE_URL, { max: 1 })
  databaseClients.push(sql)
  await eventually(async () => {
    const [{ waiting }] = await sql`
      select count(*)::int as waiting from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock' and wait_event in ('transactionid', 'tuple')`
    expect(waiting).toBe(1)
  })
}

describe('what tabs hear about a change', () => {
  it('tells every tab on the assessment about a save, with the revision it brought, and nobody else', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const second = await createAssessment(project.id, sam.id)
    const unopened = await createAssessment(project.id, sam.id)
    ids.add(second.id).add(unopened.id)
    const { app, url } = await startApp()
    // The author's own tab is one of them: another tab of theirs has to follow too.
    const tabs = [await logIn(url, assessment.id, await tokenFor(sam)), await logIn(url, assessment.id, await tokenFor(noor))]
    const elsewhere = await logIn(url, second.id, await tokenFor(noor))

    const first = await save(app, assessment.id, await tokenFor(sam), { state: stateWith({ '1.1': 'een' }), expectedVersion: 1 })
    expect(first.statusCode).toBe(200)
    expect(first.json().currentVersion).toBe(2)
    for (const tab of tabs) await heard(tab, [saved(2)])

    // In upper case it is the same assessment to the database.
    const next = await save(app, assessment.id.toUpperCase(), await tokenFor(noor), { state: stateWith({ '1.1': 'twee' }), expectedVersion: 2 })
    expect(next.json()).toMatchObject({ currentVersion: 3 })
    for (const tab of tabs) await heard(tab, [saved(2), saved(3)])

    const unseen = await save(app, unopened.id, await tokenFor(sam), { state: stateWith({ '1.1': 'een' }), expectedVersion: 1 })
    expect(unseen.statusCode).toBe(200)

    await heard(elsewhere, [])
    for (const tab of tabs) await heard(tab, [saved(2), saved(3)])
    expect(liveLog()).toEqual([])
  })

  it('tells a tab nothing more once the server closed it for withdrawn access', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const { app, url } = await startApp()
    const samsTab = await logIn(url, assessment.id, await tokenFor(sam))
    const noorsTab = await logIn(url, assessment.id, await tokenFor(noor))

    const removal = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${project.id}/members/${noor.id}`,
      headers: authorization(await tokenFor(sam)),
    })
    expect(removal.statusCode).toBe(204)
    expect(await closed(noorsTab)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    const next = await save(app, assessment.id, await tokenFor(sam), { state: stateWith({ '1.1': 'een' }), expectedVersion: 1 })
    expect(next.statusCode).toBe(200)
    await heard(samsTab, [saved(2)])
    expect(noorsTab.signals).toHaveLength(1)

    // Not between the server's close frame and the answer to it either.
    app.live.projectDeleted(project.id)
    app.live.assessmentChanged(assessment.id, 3)
    expect(await closed(samsTab)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    expect(samsTab.signals.slice(1)).toEqual([saved(2)])
    await eventually(() => expect(liveLog()).toEqual([closedLine(4403, 'server', true), closedLine(4403, 'server', true)]))
    await nothingLeftBehind(app)
  })

  it('counts a completed section, a restore and a save that also renames as saves', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(noor))
    const token = await tokenFor(sam)

    const saves = [
      { state: stateWith({ '1.1': 'een' }) },
      { state: stateWith({ '1.1': 'een' }, ['1']) },
      { state: stateWith({ '1.1': 'een' }, ['1']), newVersion: true, changeDescription: 'Hersteld naar versie 1' },
      { state: stateWith({ '1.1': 'twee' }, ['1']), name: 'Nieuwe naam' },
    ]
    for (const [index, payload] of saves.entries()) {
      const answer = await save(app, assessment.id, token, { ...payload, expectedVersion: index + 1 })
      expect(answer.json()).toMatchObject({ currentVersion: index + 2 })
    }
    await heard(tab, [saved(2), saved(3), saved(4), saved(5)])
  })

  it('says how far the document is, when the route knows', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(sam))
    app.live.assessmentChanged(assessment.id, 3, 7)
    await heard(tab, [{ ...saved(3), seq: 7 }])
  })

  it('says nothing when a save is refused or brings no new revision', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(sam))
    const token = await tokenFor(sam)
    const state = stateWith({ '1.1': 'een' })
    const other = stateWith({ '1.1': 'twee' })
    expect((await save(app, assessment.id, token, { state, expectedVersion: 1 })).statusCode).toBe(200)

    const attempts: [status: number, token: string, payload: Record<string, unknown>][] = [
      [409, token, { state: other, expectedVersion: 1 }],
      [400, token, { state: other }],
      [400, token, { state: { answers: 'geen antwoorden' }, expectedVersion: 2 }],
      [400, token, {}],
      [403, await tokenFor(noor), { state: other, expectedVersion: 2 }],
      // The same answers once more.
      [200, token, { state, expectedVersion: 2 }],
      [200, token, { name: 'Nieuwe naam' }],
    ]
    for (const [status, bearer, payload] of attempts) {
      expect((await save(app, assessment.id, bearer, payload)).statusCode).toBe(status)
    }
    const described = await app.inject({
      method: 'PATCH',
      url: `/api/v1/assessments/${assessment.id}/versions/2`,
      headers: authorization(token),
      payload: { changeDescription: 'Eerste opzet' },
    })
    expect(described.statusCode).toBe(200)

    await heard(tab, [saved(2)])
    const [{ currentVersion }] = await db
      .select({ currentVersion: assessmentInstances.currentVersion })
      .from(assessmentInstances)
      .where(eq(assessmentInstances.id, assessment.id))
    expect(currentVersion).toBe(2)
  })

  it('says nothing for the save that loses a race, and nothing before the winner is committed', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'editor')
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(noor))
    const lock = await lockTable('assessment_edits')

    // The winner holds the row of the assessment and waits for the table of the
    // edits. The loser waits for that row.
    const winner = save(app, assessment.id, await tokenFor(sam), { state: stateWith({ '1.1': 'een' }), expectedVersion: 1 })
    await lock.queued()
    const loser = save(app, assessment.id, await tokenFor(noor), { state: stateWith({ '1.1': 'twee' }), expectedVersion: 1 })
    await waitingForRow()
    await heard(tab, [])

    await lock.release()
    expect((await winner).json()).toMatchObject({ currentVersion: 2 })
    expect((await loser).json()).toMatchObject({ status: 409, currentVersion: 2 })
    await heard(tab, [saved(2)])
  })

  it('tells every tab about each change to the comments, once and without a revision', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'commenter')
    const second = await createAssessment(project.id, sam.id)
    ids.add(second.id)
    const { app, url } = await startApp()
    const tabs = [await logIn(url, assessment.id, await tokenFor(sam)), await logIn(url, assessment.id, await tokenFor(noor))]
    const elsewhere = await logIn(url, second.id, await tokenFor(sam))
    const comments = `/api/v1/assessments/${assessment.id}/comments`
    const asSam = authorization(await tokenFor(sam))
    const asNoor = authorization(await tokenFor(noor))
    let changes = 0
    const told = async () => {
      changes += 1
      for (const tab of tabs) await heard(tab, Array(changes).fill(COMMENTS_CHANGED))
    }

    const created = await app.inject({ method: 'POST', url: comments, headers: asNoor, payload: { fieldId: '2.1', body: 'Klopt dit?' } })
    expect(created.statusCode).toBe(201)
    await told()
    const thread = `${comments}/${created.json().id}`
    const reply = await app.inject({ method: 'POST', url: comments, headers: asSam, payload: { fieldId: '2.1', body: 'Ja.', parentId: created.json().id } })
    expect(reply.statusCode).toBe(201)
    await told()
    expect((await app.inject({ method: 'PATCH', url: thread, headers: asNoor, payload: { body: 'Klopt dit nog?' } })).statusCode).toBe(200)
    await told()
    expect((await app.inject({ method: 'PATCH', url: thread, headers: asSam, payload: { resolvedAt: new Date().toISOString() } })).statusCode).toBe(200)
    await told()
    expect((await app.inject({ method: 'PATCH', url: thread, headers: asSam, payload: { resolvedAt: null } })).statusCode).toBe(200)
    await told()
    // With its reply, in one transaction.
    expect((await app.inject({ method: 'DELETE', url: thread, headers: asNoor })).statusCode).toBe(204)
    await told()
    // In upper case it is the same assessment to the database.
    const shouted = comments.replace(assessment.id, assessment.id.toUpperCase())
    expect(shouted).not.toBe(comments)
    expect((await app.inject({ method: 'POST', url: shouted, headers: asSam, payload: { fieldId: '2.1', body: 'En dit?' } })).statusCode).toBe(201)
    await told()

    await heard(elsewhere, [])
    expect(liveLog()).toEqual([])
  })

  it('says nothing about a comment request that is refused', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'commenter')
    const lars = await member(project.id, 'viewer', 'Lars Jansen')
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(sam))
    const comments = `/api/v1/assessments/${assessment.id}/comments`
    const asSam = authorization(await tokenFor(sam))
    const asNoor = authorization(await tokenFor(noor))
    const asLars = authorization(await tokenFor(lars))
    const created = await app.inject({ method: 'POST', url: comments, headers: asSam, payload: { fieldId: '2.1', body: 'Klopt dit?' } })
    const reply = await app.inject({ method: 'POST', url: comments, headers: asNoor, payload: { fieldId: '2.1', body: 'Ja.', parentId: created.json().id } })
    const thread = `${comments}/${created.json().id}`
    const unknown = `${comments}/${randomUUID()}`

    const attempts = [
      [403, 'POST', comments, asLars, { fieldId: '2.1', body: 'Mag dit?' }],
      [404, 'POST', comments, asSam, { fieldId: '2.1', body: 'Op niets', parentId: randomUUID() }],
      [400, 'POST', comments, asSam, { fieldId: '2.1', body: 'Op een reactie', parentId: reply.json().id }],
      [400, 'POST', comments, asSam, { fieldId: '2.1' }],
      [403, 'PATCH', thread, asNoor, { body: 'Niet van mij' }],
      [404, 'PATCH', unknown, asSam, { body: 'Bestaat niet' }],
      [404, 'PATCH', `${comments}/${reply.json().id}`, asSam, { resolvedAt: new Date().toISOString() }],
      [403, 'DELETE', thread, asNoor, undefined],
      [404, 'DELETE', unknown, asSam, undefined],
    ] as const
    for (const [status, method, target, headers, payload] of attempts) {
      expect((await app.inject({ method, url: target, headers, payload })).statusCode).toBe(status)
    }

    await heard(tab, [COMMENTS_CHANGED, COMMENTS_CHANGED])
  })

  it('says nothing about a comment before the database has it', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(sam))
    const lock = await lockTable('comments')

    const request = app.inject({
      method: 'POST',
      url: `/api/v1/assessments/${assessment.id}/comments`,
      headers: authorization(await tokenFor(sam)),
      payload: { fieldId: '2.1', body: 'Klopt dit?' },
    })
    await lock.queued()
    await heard(tab, [])

    await lock.release()
    expect((await request).statusCode).toBe(201)
    await heard(tab, [COMMENTS_CHANGED])
  })

  it('never speaks from inside a transaction', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(sam))
    const token = await tokenFor(sam)
    const comments = `/api/v1/assessments/${assessment.id}/comments`
    let open = 0
    const transaction = db.transaction.bind(db)
    vi.spyOn(db, 'transaction').mockImplementation((async (...args: Parameters<typeof transaction>) => {
      open += 1
      try {
        return await transaction(...args)
      } finally {
        open -= 1
      }
    }) as typeof db.transaction)
    const openAtSignal: number[] = []
    const { assessmentChanged } = app.live
    vi.spyOn(app.live, 'assessmentChanged').mockImplementation((...args) => {
      openAtSignal.push(open)
      assessmentChanged(...args)
    })

    expect((await save(app, assessment.id, token, { state: stateWith({ '1.1': 'een' }), expectedVersion: 1 })).statusCode).toBe(200)
    const created = await app.inject({ method: 'POST', url: comments, headers: authorization(token), payload: { fieldId: '2.1', body: 'Klopt dit?' } })
    const removed = await app.inject({ method: 'DELETE', url: `${comments}/${created.json().id}`, headers: authorization(token) })
    expect(removed.statusCode).toBe(204)

    expect(openAtSignal).toEqual([0, 0, 0])
    await heard(tab, [saved(2), COMMENTS_CHANGED, COMMENTS_CHANGED])
  })

  it('answers the request as usual when the signal cannot be sent', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const tab = await logIn(url, assessment.id, await tokenFor(sam))
    const token = await tokenFor(sam)
    vi.spyOn(Document.prototype, 'broadcastStateless').mockImplementation(() => {
      throw new Error(`Kon ${sam.displayName} niet bereiken`)
    })

    const answer = await save(app, assessment.id, token, { state: stateWith({ '1.1': 'een' }), expectedVersion: 1 })
    expect(answer.statusCode).toBe(200)
    expect(answer.json()).toMatchObject({ currentVersion: 2 })
    const comment = await app.inject({
      method: 'POST',
      url: `/api/v1/assessments/${assessment.id}/comments`,
      headers: authorization(token),
      payload: { fieldId: '2.1', body: 'Klopt dit?' },
    })
    expect(comment.statusCode).toBe(201)

    const failed = { level: ERROR, msg: 'Live: signal failed', error: 'Error' }
    expect(liveLog()).toEqual([failed, failed])
    await heard(tab, [])
  })
})

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function problem(status: number, title: string, detail: string) {
  return { type: `https://httpproblems.com/http-status/${status}`, title, status, detail, instance: LIVE_PATH }
}

// What an upgrade is answered with: 101, or the status it was refused with.
function upgradeStatus(url: string, options: ClientOptions): Promise<{ status: number; socket: WebSocket }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, options)
    sockets.push(socket)
    socket.on('open', () => resolve({ status: 101, socket }))
    socket.on('error', reject)
    socket.on('unexpected-response', (_request, response) => {
      response.resume()
      resolve({ status: response.statusCode!, socket })
    })
  })
}

function from(address: string) {
  return { headers: { 'x-forwarded-for': address } }
}

// A name a socket may use: nothing has this id.
const NO_ASSESSMENT = randomUUID()

describe('limits', () => {
  it('refuses an upgrade with 503 when the pod is full, and counts no socket that is on its way out', async () => {
    const { port, url } = await startApp({ maxConnections: 2, closeGraceMs: 1000 })
    const silent = await openSilentClient(port)
    await openSocket(url)

    const refusal = await refusedUpgrade(url)
    expect(refusal.status).toBe(503)
    expect(refusal.headers['content-type']).toBe('application/problem+json')
    expect(JSON.parse(refusal.body)).toEqual(problem(503, 'Tijdelijk niet beschikbaar', 'Er zijn te veel live-verbindingen open. Probeer het later opnieuw.'))
    expect(liveLog()).toEqual([{ level: WARN, msg: 'Live: upgrade refused, connection limit reached', open: 2 }])

    // It gets its close frame and never answers, so its connection lingers
    // for a second.
    let gone = false
    silent.on('close', () => { gone = true })
    silent.write(UNREADABLE_FRAME)
    const [answer] = await once(silent, 'data') as [Buffer]
    expect(answer).toEqual(closeFrame(1008, 'Ongeldig bericht'))
    await openSocket(url)
    expect(gone).toBe(false)
  })

  it('refuses an upgrade with 429 when one address connects too often, until the minute is over', async () => {
    const { url } = await startApp({ maxConnectsPerAddressPerMinute: 3 })
    for (let opened = 0; opened < 3; opened += 1) await openSocket(url)

    const refusal = await refusedUpgrade(url)
    expect(refusal.status).toBe(429)
    expect(refusal.headers['content-type']).toBe('application/problem+json')
    expect(JSON.parse(refusal.body)).toEqual(problem(429, 'Te veel verzoeken', 'Vanaf dit adres zijn te veel live-verbindingen geopend. Probeer het later opnieuw.'))
    expect(liveLog()).toEqual([{ level: WARN, msg: 'Live: upgrade refused, too many connects from one address', address: '127.0.0.1' }])

    // Knocking meanwhile does not make the wait longer.
    vi.setSystemTime(Date.now() + 30_000)
    expect((await refusedUpgrade(url)).status).toBe(429)
    vi.setSystemTime(Date.now() + 30_500)
    await openSocket(url)
  })

  it('refuses an upgrade with 429 while one address holds too many connections that are not logged in', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp({ maxUnauthenticatedPerAddress: 2, authTimeoutMs: 500 }, { trustProxy: 'loopback' })
    const mine = '198.51.100.9'

    // A connection that is logged in does not count.
    await logIn(url, assessment.id, await tokenFor(sam), from(mine))
    const waiting = [await openSocket(url, from(mine)), await openSocket(url, from(mine))]

    const refusal = await refusedUpgrade(url, { origin: ORIGIN, ...from(mine) })
    expect(refusal.status).toBe(429)
    expect(JSON.parse(refusal.body)).toEqual(problem(429, 'Te veel verzoeken', 'Vanaf dit adres staan te veel live-verbindingen open die nog niet zijn ingelogd. Probeer het zo opnieuw.'))
    expect(liveLog()).toEqual([{
      level: WARN,
      msg: 'Live: upgrade refused, too many connections from one address that are not logged in',
      address: mine,
    }])

    // Another address is not held up, and a place comes free when one leaves.
    await openSocket(url, from('203.0.113.5'))
    waiting[0].terminate()
    await eventually(() => expect(liveLog()).toContainEqual(closedLine(1006, 'dropped', false)))
    await openSocket(url, from(mine))
    expect((await refusedUpgrade(url, { origin: ORIGIN, ...from(mine) })).status).toBe(429)

    // And when the login deadline has passed.
    expect(await nextClose(waiting[1])).toEqual({ code: 4408, reason: 'Niet op tijd ingelogd' })
    await openSocket(url, from(mine))
  })

  it.each<[string | boolean, string | undefined, string]>([
    [false, '203.0.113.5', '127.0.0.1'],
    [true, undefined, '127.0.0.1'],
    [true, '203.0.113.5, 198.51.100.7', '203.0.113.5'],
    ['loopback', '203.0.113.5', '203.0.113.5'],
    ['loopback', '203.0.113.5, 198.51.100.7', '198.51.100.7'],
    ['loopback, 198.51.100.0/24', '203.0.113.5, 198.51.100.7', '203.0.113.5'],
    ['10.0.0.0/8', '203.0.113.5', '127.0.0.1'],
  ])('counts an upgrade under the address Fastify has for a request (trustProxy %j, X-Forwarded-For %j)', async (trustProxy, forwardedFor, address) => {
    const { port, url } = await startApp({ maxConnectsPerAddressPerMinute: 0 }, { trustProxy })
    const headers: Record<string, string> = forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor }

    await fetch(`http://127.0.0.1:${port}/api/health`, { headers })
    const request = log.find(line => line.msg === 'incoming request')!.req as { remoteAddress: string }
    expect(request.remoteAddress).toBe(address)

    expect((await refusedUpgrade(url, { origin: ORIGIN, headers })).status).toBe(429)
    expect(liveLog()).toEqual([{ level: WARN, msg: 'Live: upgrade refused, too many connects from one address', address }])
  })

  it('does not let one account fill the pod: what is refused for it is gone at the login deadline', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { url } = await startApp({ maxConnections: 6, maxConnectionsPerUser: 2, authTimeoutMs: 500 })
    const token = await tokenFor(sam)

    // All at the same moment: no two logins take the last place together.
    const tabs = Array.from({ length: 6 }, () => connect(url, assessment.id, token))
    await eventually(() => expect(tabs.flatMap(tab => [...tab.scopes, ...tab.refusals])).toHaveLength(6))
    expect(tabs.flatMap(tab => tab.scopes)).toHaveLength(2)
    expect(tabs.flatMap(tab => tab.refusals)).toEqual(Array(4).fill('too-many-connections'))
    expect(liveLog()).toEqual(Array(4).fill({ level: INFO, msg: 'Live: login refused', reason: 'too-many-connections', cause: 'per-user' }))
    expect((await refusedUpgrade(url)).status).toBe(503)

    for (const tab of tabs.filter(({ refusals }) => refusals.length > 0)) {
      expect(await closed(tab)).toEqual({ code: 4408, reason: 'Niet op tijd ingelogd' })
    }
    // Four places for everyone else, for as long as the two tabs stay.
    await logIn(url, assessment.id, await tokenFor(noor))
    for (let opened = 0; opened < 3; opened += 1) await openSocket(url)
    expect((await refusedUpgrade(url)).status).toBe(503)
    expect(tabs.filter(({ closes }) => closes.length === 0)).toHaveLength(2)
  })

  it('does not let one address fill the pod with silent connections: someone at another address logs in meanwhile', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp(
      { maxConnections: 8, maxUnauthenticatedPerAddress: 3, maxConnectsPerAddressPerMinute: 20, authTimeoutMs: 200 },
      { trustProxy: 'loopback' },
    )
    const token = await tokenFor(sam)
    const victim = from('203.0.113.5')
    const statuses: number[] = []
    const accepted: WebSocket[] = []
    let mostOpen = 0

    const flood = (async () => {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const { status, socket } = await upgradeStatus(url, { origin: ORIGIN, ...from('198.51.100.9') })
        statuses.push(status)
        if (status === 101) accepted.push(socket)
        await wait(10)
        // A socket that has its close frame holds no place any more.
        mostOpen = Math.max(mostOpen, accepted.filter(({ readyState }) => readyState === WebSocket.OPEN).length)
      }
    })()

    const tabs = [await logIn(url, assessment.id, token, victim)]
    await wait(300)
    tabs.push(await logIn(url, assessment.id, token, victim))
    await flood
    tabs.push(await logIn(url, assessment.id, token, victim))

    expect(mostOpen).toBe(3)
    expect(statuses.filter(status => status === 101).length).toBeLessThanOrEqual(20)
    expect(statuses.filter(status => status === 101).length).toBeGreaterThan(3)
    expect(new Set(statuses)).toEqual(new Set([101, 429]))
    // The whole minute, whatever it tries.
    expect(statuses.slice(20)).toEqual(Array(40).fill(429))
    expect(tabs.flatMap(tab => tab.closes)).toEqual([])
  })

  it.each<[string, (socket: WebSocket) => void]>([
    ['text frames', socket => socket.send('tekst')],
    ['binary frames', socket => socket.send(frame('geen-document', MESSAGE.sync))],
    ['frames Hocuspocus has no handler for', socket => socket.send(frame(NO_ASSESSMENT, 4242))],
    ['auth frames without a token', socket => socket.send(frame(NO_ASSESSMENT, MESSAGE.auth, varUint(1)))],
    ['pings', socket => socket.ping()],
    ['pongs', socket => socket.pong()],
  ])('counts %s, and closes with 1008 after more than a connection may send in a minute', async (_label, send) => {
    const { app, url } = await startApp({ maxMessagesPerMinute: 3 })
    const socket = await openSocket(url)

    for (let sent = 0; sent < 3; sent += 1) send(socket)
    await wait(100)
    expect(socket.readyState).toBe(WebSocket.OPEN)
    expect(liveLog()).toEqual([])

    send(socket)
    expect(await nextClose(socket)).toEqual({ code: 1008, reason: 'Te veel berichten' })
    await eventually(() => expect(liveLog()).toEqual([
      { level: WARN, msg: 'Live: connection closed, more messages than typing and moving can explain' },
      closedLine(1008, 'server', false),
    ]))
    await nothingLeftBehind(app)
  })

  it('starts counting the messages again after a minute', async () => {
    const { url } = await startApp({ maxMessagesPerMinute: 2 })
    const socket = await openSocket(url)

    socket.send('een')
    socket.send('twee')
    await wait(100)
    vi.setSystemTime(Date.now() + 60_000)
    socket.send('drie')
    socket.send('vier')
    await wait(100)
    expect(socket.readyState).toBe(WebSocket.OPEN)

    socket.send('vijf')
    expect(await nextClose(socket)).toEqual({ code: 1008, reason: 'Te veel berichten' })
  })

  it('takes a frame of exactly the size limit, and cuts a connection that sends one byte more', async () => {
    const { app, url } = await startApp({ maxMessageBytes: 2048 })
    const socket = await openSocket(url)

    socket.send('x'.repeat(2048))
    await wait(100)
    expect(socket.readyState).toBe(WebSocket.OPEN)

    socket.send('x'.repeat(2049))
    expect(await nextClose(socket)).toEqual({ code: 1009, reason: '' })
    // The code in the line is what this side saw: the library sent the 1009.
    await eventually(() => expect(liveLog()).toEqual([
      { level: WARN, msg: 'Live: websocket error', error: 'RangeError', code: 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' },
      closedLine(1006, 'server', false),
    ]))
    await nothingLeftBehind(app)
  })

  it('refuses a login over the connections one account may have, on whatever assessment, and takes it when a tab has left', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const second = await createAssessment(project.id, sam.id)
    ids.add(second.id)
    const { url } = await startApp({ maxConnectionsPerUser: 2 })
    const token = await tokenFor(sam)
    const tabs = [await logIn(url, assessment.id, token), await logIn(url, assessment.id, token)]
    const perUser = { level: INFO, msg: 'Live: login refused', reason: 'too-many-connections', cause: 'per-user' }

    const third = await refused(url, assessment.id, token)
    expect(third.refusals).toEqual(['too-many-connections'])
    expect(liveLog()).toEqual([perUser])
    expect(third.socket.readyState).toBe(WebSocket.OPEN)
    // The account has its tabs, whatever they have open.
    expect((await refused(url, second.id, token)).refusals).toEqual(['too-many-connections'])
    expect(liveLog()).toEqual([perUser, perUser])
    await logIn(url, assessment.id, await tokenFor(noor))

    tabs[0].socket.terminate()
    await eventually(() => expect(liveLog()).toContainEqual(closedLine(1006, 'dropped', true)))
    await third.provider.authenticate()
    await eventually(() => expect(third.scopes).toEqual(['readonly']))
  })

  it('refuses a login over the connections one assessment may have, and leaves other assessments alone', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const second = await createAssessment(project.id, sam.id)
    ids.add(second.id)
    const { url } = await startApp({ maxConnectionsPerDocument: 2 })
    await logIn(url, assessment.id, await tokenFor(sam))
    await logIn(url, assessment.id, await tokenFor(noor))

    const third = await refused(url, assessment.id, await tokenFor(sam))
    expect(third.refusals).toEqual(['too-many-connections'])
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'too-many-connections', cause: 'per-document' }])
    await logIn(url, second.id, await tokenFor(sam))
  })

  it('refuses a login with too-many-connections when one account logs in too often, without a query, until the minute is over', async () => {
    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    const { url } = await startApp({ maxLoginsPerUserPerMinute: 2 })
    const token = await tokenFor(sam)
    await logIn(url, assessment.id, token)
    await logIn(url, assessment.id, token)
    const select = vi.spyOn(db, 'select')

    const tab = await refused(url, assessment.id, token)
    expect(tab.refusals).toEqual(['too-many-connections'])
    expect(liveLog()).toEqual([{ level: INFO, msg: 'Live: login refused', reason: 'too-many-connections', cause: 'login-rate' }])
    expect(select).not.toHaveBeenCalled()
    expect(tab.socket.readyState).toBe(WebSocket.OPEN)
    await logIn(url, assessment.id, await tokenFor(noor))

    // The frontend knocks again after a minute. Knocking sooner is refused, and
    // does not push the moment back at which it is let in.
    vi.setSystemTime(Date.now() + 30_000)
    await tab.provider.authenticate()
    await eventually(() => expect(tab.refusals).toEqual(['too-many-connections', 'too-many-connections']))
    vi.setSystemTime(Date.now() + 30_500)
    await tab.provider.authenticate()
    await eventually(() => expect(tab.scopes).toEqual(['readonly']))
  })
})

// One login on a bare socket: what it was refused with.
async function knock(socket: WebSocket, documentName: string, token: string): Promise<string> {
  const answer = once(socket, 'message') as Promise<[Buffer]>
  socket.send(authFrame(documentName, token))
  const [data] = await answer
  // The reason is the last string of the message, behind its length.
  return data.toString('latin1').replace(/^.*[^a-z-]/s, '')
}

describe('what a login costs the database', () => {
  it('asks twice for a login with an account and once for one without, each time again: it remembers no refusal', async () => {
    const { assessment } = await scene()
    const stranger = await person('Vreemde Vogel')
    const { url } = await startApp()
    const token = await tokenFor(stranger)
    const select = vi.spyOn(db, 'select')

    const socket = await openSocket(url)
    expect(await knock(socket, assessment.id, token)).toBe('forbidden')
    expect(select).toHaveBeenCalledTimes(2)
    expect(await knock(socket, assessment.id, token)).toBe('forbidden')
    expect(select).toHaveBeenCalledTimes(4)

    const unknown = await openSocket(url)
    const noAccount = await signToken()
    expect(await knock(unknown, assessment.id, noAccount)).toBe('forbidden')
    expect(await knock(unknown, assessment.id, noAccount)).toBe('forbidden')
    expect(select).toHaveBeenCalledTimes(6)
    expect(liveLog()).toEqual([
      { level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'no-access' },
      { level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'no-access' },
      { level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'no-account' },
      { level: INFO, msg: 'Live: login refused', reason: 'forbidden', cause: 'no-account' },
    ])
  })

  it('bounds the queries one account can cause in a minute, whatever it asks for: 120 with the shipped settings', async () => {
    const { sam } = await scene()
    const { url } = await startApp()
    const token = await tokenFor(sam)
    const select = vi.spyOn(db, 'select')
    const answers: string[] = []

    // A new socket each time: no socket is closed for knocking three times.
    for (let attempt = 0; attempt < 160; attempt += 1) {
      const socket = await openSocket(url)
      answers.push(await knock(socket, randomUUID(), token))
      socket.terminate()
    }

    expect(config.live.maxLoginsPerUser).toBe(60)
    expect(answers.slice(0, 60)).toEqual(Array(60).fill('forbidden'))
    expect(answers.slice(60)).toEqual(Array(100).fill('too-many-connections'))
    expect(select).toHaveBeenCalledTimes(120)
  })
})

describe('keeping a connection alive', () => {
  it('cuts a connection that leaves a ping unanswered at the next ping, and gives its place away', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp({ pingIntervalMs: 100, maxConnectionsPerUser: 1 })
    const token = await tokenFor(sam)

    const opened = Date.now()
    const dead = await logIn(url, assessment.id, token, { ws: { autoPong: false } })
    expect(await closed(dead)).toEqual({ code: 1006, reason: '' })
    // Gone within two intervals.
    expect(Date.now() - opened).toBeGreaterThanOrEqual(95)
    expect(Date.now() - opened).toBeLessThan(2 * 100 + 100)
    await eventually(() => expect(liveLog()).toEqual([closedLine(1006, 'server', true)]))

    // A client that answers stays, in the place that came free.
    const alive = await logIn(url, assessment.id, token)
    await wait(450)
    expect(alive.closes).toEqual([])
    expect(alive.socket.readyState).toBe(WebSocket.OPEN)
    alive.provider.destroy()
    await nothingLeftBehind(app)
  })

  it('sends the heartbeat signal to everyone who is logged in, and to nobody else', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp({ heartbeatIntervalMs: 100 })
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const knocking = await refused(url, assessment.id, 'geen-token')
    const silent = await openSocket(url)
    const payloads: string[] = []
    const sizes: number[] = []
    let forOthers = 0
    client.provider.on('stateless', ({ payload }: { payload: string }) => payloads.push(payload))
    // The provider asks for an ArrayBuffer.
    client.socket.on('message', (data: ArrayBuffer) => sizes.push(data.byteLength))
    for (const socket of [knocking.socket, silent]) socket.on('message', () => { forOthers += 1 })

    await eventually(() => expect(client.heartbeats).toBeGreaterThanOrEqual(3))
    expect(new Set(payloads)).toEqual(new Set(['{"type":"heartbeat"}']))
    // Never the one-byte ping of the Hocuspocus protocol.
    expect(Math.min(...sizes)).toBeGreaterThan(1)
    expect(forOthers).toBe(0)
  })

  it('lets Hocuspocus close a connection it has not heard from, with its own code', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp({ idleTimeoutMs: 300 })
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    expect(await closed(client)).toEqual({ code: 4408, reason: 'Connection Timeout' })
    await eventually(() => expect(liveLog()).toEqual([closedLine(4408, 'server', true)]))
  })

  it('counts a pong as a sign of life', async () => {
    const { sam, assessment } = await scene()
    const { url } = await startApp({ idleTimeoutMs: 300, pingIntervalMs: 100 })
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    await wait(900)
    expect(client.closes).toEqual([])
    expect(client.socket.readyState).toBe(WebSocket.OPEN)
  })
})

// A logged-in tab on a bare websocket, for a client that has to misbehave.
async function rawTab(url: string, documentName: string, token: string) {
  const socket = await openSocket(url)
  const received: string[] = []
  socket.on('message', (data: Buffer) => received.push(data.toString('latin1')))
  socket.send(authFrame(documentName, token))
  await eventually(() => expect(received.join('')).toContain('"type":"session"'))
  return socket
}

describe('a client that does not read', () => {
  it('is cut once more than 256 kB waits for it, whatever it sends meanwhile, and nobody else is', async () => {
    // The sockets on the side of the server, and what waited for one when it was cut.
    const serverSide = new Set<WebSocket>()
    const waitingAtCut: number[] = []
    const { handleUpgrade } = WebSocketServer.prototype
    vi.spyOn(WebSocketServer.prototype, 'handleUpgrade').mockImplementation(function (this: WebSocketServer, request, socket, head, callback) {
      handleUpgrade.call(this, request, socket, head, (ws, upgraded) => {
        serverSide.add(ws)
        callback(ws, upgraded)
      })
    })
    const { terminate } = WebSocket.prototype
    vi.spyOn(WebSocket.prototype, 'terminate').mockImplementation(function (this: WebSocket) {
      if (serverSide.has(this)) waitingAtCut.push(this.bufferedAmount)
      terminate.call(this)
    })

    const { sam, project, assessment } = await scene()
    const noor = await member(project.id, 'viewer')
    // The ping comes round several times in this test, and nothing holds back
    // what the others send: at the shipped limits this takes the best part of
    // a minute.
    const { app, url } = await startApp({ pingIntervalMs: 200, maxPresenceUpdates: 1_000_000, maxMessagesPerMinute: 1_000_000, maxConnectionsPerUser: 1 })

    const deaf = await rawTab(url, assessment.id, await tokenFor(noor))
    const { _socket: tcp } = deaf as unknown as { _socket: Socket }
    tcp.pause()
    // It answers no ping, it cannot see one. It sends pongs by itself, and its
    // own position.
    let ownClock = 0
    const signsOfLife = setInterval(() => {
      deaf.pong()
      ownClock += 1
      deaf.send(awarenessFrame(assessment.id, [[1, ownClock, { section: '1' }]]))
    }, 50)

    const loud: WebSocket[] = []
    for (let tab = 0; tab < 4; tab += 1) {
      const colleague = tab === 0 ? sam : await member(project.id, 'editor', `Collega ${tab}`)
      loud.push(await rawTab(url, assessment.id, await tokenFor(colleague)))
    }
    const field = `1.${'1'.repeat(60)}`
    let clock = 0
    let mostWaiting = 0
    const noise = setInterval(() => {
      clock += 1
      loud.forEach((socket, tab) => socket.send(awarenessFrame(assessment.id, [[100 + tab, clock, { namespace: 'dpia', section: '1', field }]])))
      for (const socket of serverSide) mostWaiting = Math.max(mostWaiting, socket.bufferedAmount)
    }, 1)

    try {
      await eventually(() => expect(waitingAtCut).toHaveLength(1), 25_000)
      // The others go on for a while, and nothing piles up again.
      await wait(300)
    } finally {
      clearInterval(noise)
      clearInterval(signsOfLife)
    }

    const bound = 256 * 1024
    // Cut at the first message after the bound was passed, not before it.
    expect(waitingAtCut[0]).toBeGreaterThan(bound)
    expect(waitingAtCut[0]).toBeLessThan(bound + 16 * 1024)
    expect(mostWaiting).toBeLessThan(bound + 16 * 1024)
    expect(waitingAtCut).toHaveLength(1)
    for (const socket of loud) expect(socket.readyState).toBe(WebSocket.OPEN)
    await eventually(() => expect(liveLog()).toEqual([
      { level: WARN, msg: 'Live: connection cut, the client does not read what it is sent' },
      closedLine(1006, 'server', true),
    ]))

    // Its place is free again.
    const back = await logIn(url, assessment.id, await tokenFor(noor))
    back.provider.destroy()
    for (const socket of loud) socket.close()
    deaf.terminate()
    await nothingLeftBehind(app)
  }, 40_000)
})

// Holds every query on a table until it is released.
async function lockTable(table: 'users' | 'project_members' | 'comments' | 'assessment_edits') {
  const sql = postgres(DATABASE_URL, { max: 2 })
  databaseClients.push(sql)
  let letGo!: () => void
  const held = new Promise<void>((resolve) => { letGo = resolve })
  let transaction!: Promise<unknown>
  await new Promise<void>((locked) => {
    transaction = sql.begin(async (tx) => {
      await tx`lock table ${tx(table)} in access exclusive mode`
      locked()
      await held
    })
  })
  const release = async () => {
    letGo()
    await transaction
  }
  locks.push(release)
  return {
    release,
    // A query of the app is waiting for the table.
    async queued() {
      await eventually(async () => {
        const [{ waiting }] = await sql`
          select count(*)::int as waiting from pg_locks
          where not granted and relation = ${table}::regclass
            and database = (select oid from pg_database where datname = current_database())`
        expect(waiting).toBe(1)
      })
    },
  }
}

describe('how a connection ends', () => {
  it('reads one more message at most from a connection it has decided to close, and the client still gets the code', async () => {
    const { app, url } = await startApp()
    let serverSide!: Socket
    app.server.once('upgrade', (_request, socket) => { serverSide = socket as Socket })
    const socket = await openSocket(url)
    const { _socket: tcp } = socket as unknown as { _socket: Socket }

    // Eight megabytes of frames right behind the one that gets the connection
    // closed. Masked with zeroes, so the payload goes over the line as it is.
    const flood = Buffer.concat([Buffer.from([0x82, 0xfe, 0xff, 0xff, 0, 0, 0, 0]), Buffer.alloc(0xffff)])
    socket.send(Buffer.from([0x80]))
    for (let sent = 0; sent < 128; sent += 1) tcp.write(flood)

    expect(await nextClose(socket)).toEqual({ code: 1008, reason: 'Ongeldig bericht' })
    expect(serverSide.bytesRead).toBeLessThan(512 * 1024)
    await eventually(() => expect(liveLog()).toEqual([closedLine(1008, 'server', false)]))
  })

  it('is over at once for a client that answers the close frame, and after closeGraceMs for one that does not', async () => {
    const { sam, assessment } = await scene()
    const { app, port, url } = await startApp({ closeGraceMs: 600 })
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const silent = await openSilentClient(port)

    const decided = Date.now()
    app.live.assessmentDeleted(assessment.id)
    expect(await closed(client)).toEqual({ code: 4403, reason: 'Toegang ingetrokken' })
    expect(Date.now() - decided).toBeLessThan(300)

    silent.write(UNREADABLE_FRAME)
    const [answer] = await once(silent, 'data') as [Buffer]
    const answered = Date.now()
    expect(answer).toEqual(closeFrame(1008, 'Ongeldig bericht'))
    await once(silent, 'close')
    expect(Date.now() - answered).toBeGreaterThanOrEqual(590)
    expect(Date.now() - answered).toBeLessThan(900)
    await nothingLeftBehind(app)
  })

  it.each<[string, (socket: WebSocket) => void, number, 'client' | 'dropped']>([
    ['closes with a code', socket => socket.close(4000, 'weg'), 4000, 'client'],
    ['closes without a code', socket => socket.close(), 1005, 'client'],
    ['drops', socket => socket.terminate(), 1006, 'dropped'],
  ])('logs who ended it, with which code and after how long, when a client %s', async (_label, end, code, closedBy) => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    await wait(100)
    end(client.socket)
    await eventually(() => expect(liveLog()).toEqual([closedLine(code, closedBy, true)]))
    expect(liveLog()[0].durationMs).toBeGreaterThanOrEqual(100)
    expect(liveLog()[0].durationMs).toBeLessThan(5000)
    await nothingLeftBehind(app)
  })

  it('lets a login come to nothing when its client has left while the database answered', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const usersTable = await lockTable('users')
    const select = vi.spyOn(db, 'select')
    const client = connect(url, assessment.id, await tokenFor(sam))
    await usersTable.queued()

    client.socket.terminate()
    await eventually(() => expect(liveLog()).toEqual([closedLine(1006, 'dropped', false)]))
    await usersTable.release()
    await eventually(() => expect(select).toHaveBeenCalledTimes(2))
    await wait(50)

    expect(client.scopes).toEqual([])
    expect(liveLog()).toHaveLength(1)
    // No timer for a session that never was.
    await nothingLeftBehind(app)
  })

  it('does nothing with an access check that is still under way when the connection ends', async () => {
    const { sam, project, assessment } = await scene()
    const { app, url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const members = await lockTable('project_members')
    const select = vi.spyOn(db, 'select')

    app.live.memberChanged(project.id, sam.id)
    await members.queued()
    client.socket.terminate()
    await eventually(() => expect(liveLog()).toEqual([closedLine(1006, 'dropped', true)]))
    await members.release()
    expect(select).toHaveBeenCalledTimes(1)
    await wait(50)

    expect(liveLog()).toHaveLength(1)
    // The check has not set its timer again.
    await nothingLeftBehind(app)
  })
})

describe('shutting down', () => {
  it('closes every connection with 1012, logged in or not, and does not wait for a client that never answers', async () => {
    const { sam, assessment } = await scene()
    const { app, port, url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const knocking = await refused(url, assessment.id, 'geen-token')
    const silent = await openSilentClient(port)
    const received: Buffer[] = []
    silent.on('data', chunk => received.push(chunk))

    const started = Date.now()
    await app.close()
    // closeGraceMs, 200 here, for the client that never answers.
    expect(Date.now() - started).toBeGreaterThanOrEqual(190)
    expect(Date.now() - started).toBeLessThan(1000)

    expect(await closed(client)).toEqual({ code: 1012, reason: 'De server wordt herstart' })
    expect(await closed(knocking)).toEqual({ code: 1012, reason: 'De server wordt herstart' })
    await eventually(() => expect(Buffer.concat(received)).toEqual(closeFrame(1012, 'De server wordt herstart')))
    expect(liveLog()).toHaveLength(4)
    expect(liveLog()).toEqual(expect.arrayContaining([
      { level: INFO, msg: 'Live: login refused', reason: 'unauthenticated', cause: 'token' },
      closedLine(1012, 'server', true),
      closedLine(1012, 'server', false),
    ]))
    expect(app.server.listening).toBe(false)
  })

  it('does not wait for closeGraceMs when every client answers its close frame', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp({ closeGraceMs: 2000 })
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    const waiting = await openSocket(url)

    const started = Date.now()
    await app.close()
    expect(Date.now() - started).toBeLessThan(1000)
    expect(await closed(client)).toEqual({ code: 1012, reason: 'De server wordt herstart' })
    expect(waiting.readyState).toBe(WebSocket.CLOSED)
  })

  it('refuses an upgrade with 503 from the moment the pod is taken out of rotation, and keeps the connections it has', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const client = await logIn(url, assessment.id, await tokenFor(sam))

    app.beginShutdown()
    const refusal = await refusedUpgrade(url)
    expect(refusal.status).toBe(503)
    expect(refusal.headers['content-type']).toBe('application/problem+json')
    expect(JSON.parse(refusal.body)).toEqual(problem(503, 'Tijdelijk niet beschikbaar', 'De server wordt herstart. Probeer het zo opnieuw.'))
    await handledEverythingFrom(client)
    expect(client.closes).toEqual([])
    expect(liveLog()).toEqual([])
  })

  it('refuses an upgrade with 503 while it is closing', async () => {
    const { app, port, url } = await startApp()
    await openSilentClient(port)

    // The silent client holds the close up for closeGraceMs.
    const closing = app.close()
    expect((await refusedUpgrade(url)).status).toBe(503)
    await closing
  })

  it('closes with a login in flight, and lets that login come to nothing', async () => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp()
    const usersTable = await lockTable('users')
    const select = vi.spyOn(db, 'select')
    const client = connect(url, assessment.id, await tokenFor(sam))
    await usersTable.queued()

    const started = Date.now()
    await app.close()
    expect(Date.now() - started).toBeLessThan(1000)
    expect(await closed(client)).toEqual({ code: 1012, reason: 'De server wordt herstart' })

    await usersTable.release()
    await eventually(() => expect(select).toHaveBeenCalledTimes(2))
    await wait(50)
    expect(client.scopes).toEqual([])
    expect(client.signals).toEqual([])
    expect(liveLog()).toEqual([closedLine(1012, 'server', false)])
  })

  it.each<[string, () => Promise<never>, Record<string, unknown>]>([
    ['never finishes', () => new Promise<never>(() => {}), { level: WARN, msg: 'Live: Hocuspocus did not close in time' }],
    ['fails', () => Promise.reject(new Error('geheim')), { level: ERROR, msg: 'Live: closing Hocuspocus failed', error: 'Error' }],
  ])('still closes every connection with 1012 when closing Hocuspocus %s', async (_label, destroy, line) => {
    const { sam, assessment } = await scene()
    const { app, url } = await startApp({ destroyTimeoutMs: 150 })
    const client = await logIn(url, assessment.id, await tokenFor(sam))
    secrets.add('geheim')
    vi.spyOn(Hocuspocus.prototype, 'destroy').mockImplementation(destroy)

    await app.close()
    expect(await closed(client)).toEqual({ code: 1012, reason: 'De server wordt herstart' })
    expect(liveLog()).toEqual([line, closedLine(1012, 'server', true)])
  })

  it('closes at once when nobody is connected', async () => {
    const { app } = await startApp()

    const started = Date.now()
    await app.close()
    expect(Date.now() - started).toBeLessThan(150)
    expect(liveLog()).toEqual([])
  })
})

describe('the values it ships with', () => {
  it('has the path and the timings the frontend and the shutdown sequence count on', () => {
    expect(LIVE_PATH).toBe('/api/v1/live')
    expect(LIVE_TIMINGS).toEqual({
      closeGraceMs: 2000,
      destroyTimeoutMs: 2000,
      idleTimeoutMs: 60_000,
      tokenRefreshLeadMs: 20_000,
      tokenRetryMinMs: 2000,
      accessCheckIntervalMs: 300_000,
      presenceWindowMs: 10_000,
      maxPresenceUpdates: 50,
      storeIntervalMs: 1000,
      giveUpMs: 4000,
    })
    expect(LIVE_UNAUTHENTICATED_QUEUE).toEqual({ messages: 16, bytes: 16_384 })
  })

  it('fits a shutdown in the 30 seconds Kubernetes gives: the delay, what people typed, Hocuspocus, the sockets, the database pool', () => {
    const poolMs = 5000
    expect(config.shutdownDelay * 1000 + LIVE_TIMINGS.giveUpMs + LIVE_TIMINGS.destroyTimeoutMs + LIVE_TIMINGS.closeGraceMs + poolMs).toBeLessThan(30_000)
  })

  it('asks for a new token when the frontend will fetch one: with less than its 30 seconds left', () => {
    expect(LIVE_TIMINGS.tokenRefreshLeadMs).toBeLessThan(30_000)
    expect(LIVE_TIMINGS.tokenRetryMinMs).toBeLessThan(LIVE_TIMINGS.tokenRefreshLeadMs / 2)
  })

  it('pings twice within the time Hocuspocus waits, and sends a heartbeat before the provider gives up', () => {
    expect(2 * config.live.pingInterval * 1000).toBeLessThan(LIVE_TIMINGS.idleTimeoutMs)
    expect(config.live.heartbeatInterval).toBeLessThan(30)
  })

  it('knows what became of a text before the tab sends it again, which is after five seconds', () => {
    expect(LIVE_TIMINGS.giveUpMs).toBeLessThan(5000)
    expect(2 * LIVE_TIMINGS.storeIntervalMs).toBeLessThan(LIVE_TIMINGS.giveUpMs)
  })

  it('leaves room for what one browser tab types: ten messages a second', () => {
    expect(config.live.maxWritesPerMinute).toBeGreaterThan(2 * 600)
  })

  it('leaves room for what one browser tab sends as presence: 34 updates in ten seconds', () => {
    const perWindow = LIVE_TIMINGS.presenceWindowMs / 300 + 1
    expect(LIVE_TIMINGS.maxPresenceUpdates).toBeGreaterThan(perWindow)
    expect(config.live.maxMessagesPerMinute).toBeGreaterThan(6 * LIVE_TIMINGS.maxPresenceUpdates)
  })
})
