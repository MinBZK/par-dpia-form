// The live websocket endpoint, tested from the outside: a real server on a real
// port, real websocket clients (ws, and a bare TCP socket where a client has to
// misbehave) and real tokens against the loopback JWKS. Nothing in the endpoint
// is mocked.
import { describe, it, expect, afterEach, afterAll, vi, type MockInstance } from 'vitest'
import { once } from 'node:events'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { randomBytes, randomUUID } from 'node:crypto'
import { get, type IncomingHttpHeaders } from 'node:http'
import type { FastifyInstance } from 'fastify'
import WebSocket, { type ClientOptions } from 'ws'
import { buildApp, API_VERSION, type BuildAppOptions } from '../../src/app.js'
import { LIVE_CLOSE_GRACE_MS, LIVE_MAX_LIFETIME_MS, LIVE_PATH } from '../../src/live/liveServer.js'
import { db } from '../../src/db/connection.js'
import { users } from '../../src/db/schema.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import type { TokenClaims } from '../helpers/testJwks.js'

// config.cors.origin when neither CORS_ORIGIN nor PUBLIC_HOST is set.
const ORIGIN = 'http://localhost:5174'

const jwks = getJwks()
const apps: FastifyInstance[] = []
const sockets: WebSocket[] = []
const tcpSockets: Socket[] = []

async function startApp(live: BuildAppOptions['live'] = {}, logStream?: BuildAppOptions['logStream']) {
  const app = await buildApp({
    logger: logStream !== undefined,
    logStream,
    live: { enabled: true, authTimeoutMs: 200, heartbeatIntervalMs: 100, closeGraceMs: 200, ...live },
  })
  await app.listen({ port: 0, host: '127.0.0.1' })
  apps.push(app)
  const { port } = app.server.address() as AddressInfo
  return { app, port, url: `ws://127.0.0.1:${port}${LIVE_PATH}` }
}

function signToken(claims: Partial<TokenClaims> = {}) {
  const sub = claims.sub ?? randomUUID()
  return jwks.signToken({ sub, email: `${sub}@example.com`, ...claims })
}

async function openSocket(url: string, options: ClientOptions = { origin: ORIGIN }) {
  const socket = new WebSocket(url, options)
  sockets.push(socket)
  await once(socket, 'open')
  return socket
}

async function nextMessage(socket: WebSocket): Promise<unknown> {
  const [data, isBinary] = await once(socket, 'message') as [Buffer, boolean]
  expect(isBinary).toBe(false)
  return JSON.parse(data.toString())
}

async function nextClose(socket: WebSocket): Promise<{ code: number; reason: string }> {
  const [code, reason] = await once(socket, 'close') as [number, Buffer]
  return { code, reason: reason.toString() }
}

// Open a connection and log in. `login` adds to, or overrides, the fields of
// the login message.
async function logIn(url: string, login: Record<string, unknown> = {}, options?: ClientOptions) {
  const socket = await openSocket(url, options)
  const answer = nextMessage(socket)
  socket.send(JSON.stringify({ type: 'auth', token: await signToken(), ...login }))
  return { socket, ready: await answer }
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
  const socket = connect(port, '127.0.0.1')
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

const RESTART_REASON = 'De server wordt herstart'
const RESTART_FRAME = Buffer.concat([
  Buffer.from([0x88, 2 + RESTART_REASON.length, 1012 >> 8, 1012 & 0xff]),
  Buffer.from(RESTART_REASON),
])

// Holds the signature check of the next token until release() is called.
// `reached` tells that the server is at the check, `handled` that it has acted
// on the outcome.
function holdTokenCheck() {
  const verify = crypto.subtle.verify.bind(crypto.subtle)
  let release!: () => void
  let reach!: () => void
  let handle!: () => void
  const released = new Promise<void>((resolve) => { release = resolve })
  const reached = new Promise<void>((resolve) => { reach = resolve })
  const handled = new Promise<void>((resolve) => { handle = resolve })
  vi.spyOn(crypto.subtle, 'verify').mockImplementationOnce(async (...args) => {
    reach()
    await released
    try {
      return await verify(...args)
    } finally {
      // The server acts on the outcome in microtasks, which run before this.
      setImmediate(handle)
    }
  })
  return { release, reached, handled }
}

const CLOSED = 'Live: connection closed'

// What the server logged about the connections that have ended, once it has
// logged `count` of them.
async function closeLines(info: MockInstance, count = 1): Promise<Record<string, unknown>[]> {
  const lines = () => info.mock.calls.filter(call => call[1] === CLOSED).map(call => call[0] as Record<string, unknown>)
  await vi.waitFor(() => expect(lines()).toHaveLength(count))
  return lines()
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

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate()
  for (const socket of tcpSockets.splice(0)) socket.destroy()
  await Promise.all(apps.splice(0).map(app => app.close()))
  vi.restoreAllMocks()
})

afterAll(async () => {
  await jwks.close()
})

describe('flag off', () => {
  it('attaches nothing: an upgrade request is an ordinary request that Fastify answers with 404', async () => {
    const { app, url } = await startApp({ enabled: false })
    expect(app.server.listenerCount('upgrade')).toBe(0)

    const refusal = await refusedUpgrade(url)
    expect(refusal.status).toBe(404)
    expect(JSON.parse(refusal.body)).toMatchObject({ statusCode: 404, error: 'Not Found' })
    // Set by the onSend hook: the request went through Fastify.
    expect(refusal.headers['api-version']).toBe(API_VERSION)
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

describe('shipped limits', () => {
  it('gives a client two seconds to answer a close frame, and a connection two hours', () => {
    // The grace comes on top of SHUTDOWN_DELAY, and Kubernetes kills a pod 30
    // seconds after SIGTERM. A grace anywhere near that loses the clean close.
    expect(LIVE_CLOSE_GRACE_MS).toBe(2000)
    expect(LIVE_MAX_LIFETIME_MS).toBe(2 * 60 * 60 * 1000)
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

  it('refuses a query string, so a token can never be passed in the URL', async () => {
    const { url } = await startApp()
    const refusal = await refusedUpgrade(`${url}?token=${await signToken()}`)
    expect(refusal.status).toBe(404)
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
    const { app, url } = await startApp()
    const warn = vi.spyOn(app.log, 'warn')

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
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      { origin: undefined, allowed: [ORIGIN] },
      'Live: upgrade refused, origin not allowed',
    )
  })

  it.each([
    'https://kwaadaardig.example',
    'http://localhost:5175',
    'https://localhost:5174',
    `${ORIGIN}/`,
    'null',
  ])('answers 403 for the foreign origin %s', async (origin) => {
    const { app, url } = await startApp()
    const warn = vi.spyOn(app.log, 'warn')

    const refusal = await refusedUpgrade(url, { origin })
    expect(refusal.status).toBe(403)
    expect(warn).toHaveBeenCalledExactlyOnceWith({ origin, allowed: [ORIGIN] }, 'Live: upgrade refused, origin not allowed')
  })

  it('logs at most 200 characters of a refused origin', async () => {
    const { app, url } = await startApp()
    const warn = vi.spyOn(app.log, 'warn')

    const refusal = await refusedUpgrade(url, { origin: `https://${'a'.repeat(500)}.example` })
    expect(refusal.status).toBe(403)
    expect(warn.mock.calls[0][0]).toEqual({ origin: `https://${'a'.repeat(192)}`, allowed: [ORIGIN] })
  })

  it('accepts every configured origin, with or without a trailing slash in the configuration', async () => {
    const { app, url } = await startApp({ allowedOrigins: ['https://een.example/', 'https://twee.example'] })
    const warn = vi.spyOn(app.log, 'warn')

    await openSocket(url, { origin: 'https://een.example' })
    await openSocket(url, { origin: 'https://twee.example' })
    expect((await refusedUpgrade(url, { origin: 'https://drie.example' })).status).toBe(403)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      { origin: 'https://drie.example', allowed: ['https://een.example', 'https://twee.example'] },
      'Live: upgrade refused, origin not allowed',
    )
    expect((await refusedUpgrade(url)).status).toBe(403)
  })

  it('survives a connection that breaks while it is being refused', async () => {
    const { app, port, url } = await startApp()
    // Registered after the endpoint's own listener, so it runs after the
    // refusal was written. Without an error listener on the socket this
    // destroy would surface as an uncaught exception.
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

  it('answers 503 once the pod holds its maximum number of connections, logged in or not', async () => {
    const { app, url } = await startApp({ maxConnections: 2 })
    const warn = vi.spyOn(app.log, 'warn')
    const { socket: loggedIn } = await logIn(url)
    await openSocket(url)

    const refusal = await refusedUpgrade(url)
    expect(refusal.status).toBe(503)
    expect(refusal.headers['content-type']).toBe('application/problem+json')
    expect(JSON.parse(refusal.body)).toEqual({
      type: 'https://httpproblems.com/http-status/503',
      title: 'Tijdelijk niet beschikbaar',
      status: 503,
      detail: 'Er zijn te veel live-verbindingen open. Probeer het later opnieuw.',
      instance: LIVE_PATH,
    })
    expect(warn).toHaveBeenCalledExactlyOnceWith({ open: 2 }, 'Live: upgrade refused, connection limit reached')

    loggedIn.close()
    await nextClose(loggedIn)
    await openSocket(url)
  })
})

describe('login', () => {
  it('logs in on the token alone: no account is looked up, bound or created', async () => {
    await truncateAll(process.env.DATABASE_SERVER_FULL!)
    const email = `gedeeld-${randomUUID()}@example.com`
    await db.insert(users).values({ email, displayName: 'Eerste', oidcSub: randomUUID() })
    const { url } = await startApp()
    const queries = (['select', 'insert', 'update', 'delete', 'execute', 'transaction'] as const)
      .map(method => vi.spyOn(db, method))

    // The server default: 100 ms in this test.
    expect((await logIn(url)).ready).toEqual({ type: 'ready', heartbeat: 0.1 })
    // The REST API answers these two with 403 and 409. Here they connect,
    // because nothing is bound to an account.
    expect((await logIn(url, { token: await signToken({ email_verified: false }) })).ready).toMatchObject({ type: 'ready' })
    expect((await logIn(url, { token: await signToken({ email }) })).ready).toMatchObject({ type: 'ready' })

    for (const query of queries) expect(query).not.toHaveBeenCalled()
    expect(await db.select().from(users)).toHaveLength(1)
  })

  it('negotiates no compression, although the client offers it', async () => {
    const { url } = await startApp()
    const socket = await openSocket(url, { origin: ORIGIN, perMessageDeflate: true })
    expect(socket.extensions).toBe('')
  })

  it.each([15, 20, 25, 30, 60])('gives the client the heartbeat of %i seconds it asks for', async (heartbeat) => {
    const { url } = await startApp()
    const setInterval = vi.spyOn(globalThis, 'setInterval')

    const { ready } = await logIn(url, { heartbeat })
    expect(ready).toEqual({ type: 'ready', heartbeat })
    expect(setInterval).toHaveBeenCalledWith(expect.any(Function), heartbeat * 1000)
  })

  it('pings on the heartbeat and keeps a client that answers', async () => {
    const { url } = await startApp()
    const { socket } = await logIn(url)

    for (let beat = 0; beat < 4; beat += 1) await once(socket, 'ping')
    expect(socket.readyState).toBe(WebSocket.OPEN)
  })

  it('cuts off a client that leaves a ping unanswered', async () => {
    const { url } = await startApp()
    const { socket } = await logIn(url, {}, { origin: ORIGIN, autoPong: false })
    let pings = 0
    socket.on('ping', () => { pings += 1 })

    const { code } = await nextClose(socket)
    // 1006: no close frame, the server dropped the connection.
    expect(code).toBe(1006)
    expect(pings).toBe(1)
  })

  it('sends no ping at all on heartbeat 0, until the maximum lifetime ends the connection', async () => {
    const { url } = await startApp({ maxLifetimeMs: 450 })
    const { socket, ready } = await logIn(url, { heartbeat: 0 })
    expect(ready).toEqual({ type: 'ready', heartbeat: 0 })
    let pings = 0
    socket.on('ping', () => { pings += 1 })

    expect(await nextClose(socket)).toEqual({ code: 1000, reason: 'Maximale duur bereikt' })
    expect(pings).toBe(0)
  })

  it.each<[string, string | Buffer]>([
    ['text that is no JSON', 'geen json'],
    ['a JSON string', '"auth"'],
    ['JSON null', 'null'],
    ['a JSON array', '[{"type":"auth","token":"x"}]'],
    ['another message type', '{"type":"hallo","token":"x"}'],
    ['a login without a token', '{"type":"auth"}'],
    ['a login with an empty token', '{"type":"auth","token":""}'],
    ['a login whose token is no string', '{"type":"auth","token":42}'],
    ['a heartbeat outside the list', '{"type":"auth","token":"x","heartbeat":10}'],
    ['a negative heartbeat', '{"type":"auth","token":"x","heartbeat":-15}'],
    ['a heartbeat as text', '{"type":"auth","token":"x","heartbeat":"30"}'],
    ['a heartbeat of null', '{"type":"auth","token":"x","heartbeat":null}'],
    ['a binary frame', Buffer.from('{"type":"auth","token":"x"}')],
  ])('closes with 4401 on %s', async (_label, message) => {
    const { app, url } = await startApp()
    const warn = vi.spyOn(app.log, 'warn')
    const socket = await openSocket(url)

    socket.send(message)
    expect(await nextClose(socket)).toEqual({ code: 4401, reason: 'Ongeldig inlogbericht' })
    expect(warn).toHaveBeenCalledExactlyOnceWith({ reason: 'Ongeldig inlogbericht' }, 'Live: login refused')
  })

  it.each<[string, Partial<TokenClaims> | string, string]>([
    ['a string that is no token', 'geen-token', 'Ongeldig token'],
    ['an expired token', { expiresIn: '1 minute ago' }, 'Ongeldig token'],
    ['a token from another issuer', { iss: 'https://ander.example/realms/x' }, 'Ongeldig token'],
    ['an ID token', { typ: 'ID' }, 'Ongeldig tokentype'],
    ['a token for another client', { azp: 'andere-client' }, 'Token is niet bedoeld voor deze applicatie'],
  ])('closes with 4401 on %s, and logs the reason without the token', async (_label, claims, reason) => {
    const { app, url } = await startApp()
    const warn = vi.spyOn(app.log, 'warn')
    const token = typeof claims === 'string' ? claims : await signToken(claims)
    const socket = await openSocket(url)

    socket.send(JSON.stringify({ type: 'auth', token }))
    expect(await nextClose(socket)).toEqual({ code: 4401, reason })
    expect(warn).toHaveBeenCalledExactlyOnceWith({ reason }, 'Live: login refused')
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token)
  })

  it('closes with 4408 when no login arrives before the deadline', async () => {
    const { url } = await startApp({ authTimeoutMs: 100 })
    const socket = await openSocket(url)
    const opened = Date.now()

    expect(await nextClose(socket)).toEqual({ code: 4408, reason: 'Niet op tijd ingelogd' })
    expect(Date.now() - opened).toBeGreaterThanOrEqual(90)
  })

  it('no longer applies the login deadline after a login', async () => {
    const { url } = await startApp({ authTimeoutMs: 100, maxLifetimeMs: 400 })
    const { socket } = await logIn(url, { heartbeat: 0 })

    expect((await nextClose(socket)).code).toBe(1000)
  })

  it('writes neither the token nor who logged in to the log, at any level, for a login that works and one that is refused', async () => {
    const lines: string[] = []
    const { app, url } = await startApp({}, { write: (line) => { lines.push(line) } })
    app.log.level = 'trace'
    const claims = { sub: `sub-${randomUUID()}`, email: `geheim-${randomUUID()}@example.com`, name: 'Geheime Naam' }
    const accepted = await signToken(claims)
    const refused = await signToken({ ...claims, azp: 'andere-client' })

    const { socket } = await logIn(url, { token: accepted, heartbeat: 25 })
    socket.close(1000)
    await nextClose(socket)
    const second = await openSocket(url)
    second.send(JSON.stringify({ type: 'auth', token: refused }))
    await nextClose(second)

    // Everything pino wrote, whatever the level. Of our own lines also the
    // exact fields, apart from what pino adds itself and the duration.
    const live = () => lines
      .map(line => JSON.parse(line) as Record<string, unknown>)
      .filter(entry => String(entry.msg).startsWith('Live:'))
      .map((entry) => {
        for (const key of ['time', 'pid', 'hostname', 'durationMs']) delete entry[key]
        return entry
      })
    await vi.waitFor(() => expect(live()).toHaveLength(3))
    expect(live()).toStrictEqual([
      { level: 30, code: 1000, closedBy: 'client', heartbeat: 25, msg: CLOSED },
      { level: 40, reason: 'Token is niet bedoeld voor deze applicatie', msg: 'Live: login refused' },
      { level: 30, code: 4401, closedBy: 'server', msg: CLOSED },
    ])
    const logged = lines.join('')
    expect(logged).toContain('Server listening')
    for (const secret of [...accepted.split('.'), ...refused.split('.'), claims.sub, claims.email, 'Geheime']) {
      expect(logged).not.toContain(secret)
    }
  })
})

describe('messages other than the login', () => {
  it.each<[string, string | Buffer]>([
    ['a text message', '{"type":"auth","token":"x"}'],
    ['a binary message', Buffer.from([1, 2, 3])],
  ])('closes with 1008 on %s after the login', async (_label, message) => {
    const { url } = await startApp()
    const { socket } = await logIn(url)

    socket.send(message)
    expect(await nextClose(socket)).toEqual({ code: 1008, reason: 'Onverwacht bericht' })
  })

  it('closes with 1008 on a second message while the first is checked, and starts no heartbeat', async () => {
    const { url } = await startApp()
    const setInterval = vi.spyOn(globalThis, 'setInterval')
    const check = holdTokenCheck()
    const socket = await openSocket(url)
    let answers = 0
    socket.on('message', () => { answers += 1 })

    socket.send(JSON.stringify({ type: 'auth', token: await signToken(), heartbeat: 60 }))
    await check.reached
    socket.send('nog een bericht')
    expect(await nextClose(socket)).toEqual({ code: 1008, reason: 'Onverwacht bericht' })

    check.release()
    await check.handled
    expect(answers).toBe(0)
    expect(setInterval).not.toHaveBeenCalledWith(expect.any(Function), 60_000)
  })

  it('starts no heartbeat for a client that left while its token was checked', async () => {
    const { app, url } = await startApp()
    const setInterval = vi.spyOn(globalThis, 'setInterval')
    const warn = vi.spyOn(app.log, 'warn')
    const info = vi.spyOn(app.log, 'info')
    const check = holdTokenCheck()
    const socket = await openSocket(url)

    socket.send(JSON.stringify({ type: 'auth', token: await signToken(), heartbeat: 60 }))
    await check.reached
    socket.terminate()
    // Not logged in when it ended, so the line has no heartbeat.
    expect(await closeLines(info)).toStrictEqual([
      { code: 1006, closedBy: 'dropped', durationMs: expect.any(Number), heartbeat: undefined },
    ])

    check.release()
    await check.handled
    expect(setInterval).not.toHaveBeenCalledWith(expect.any(Function), 60_000)
    expect(warn).not.toHaveBeenCalled()
  })

  it('closes a connection that sends a frame over the size limit, and logs it', async () => {
    const { app, url } = await startApp({ maxMessageBytes: 1024 })
    const warn = vi.spyOn(app.log, 'warn')
    const info = vi.spyOn(app.log, 'info')
    const socket = await openSocket(url)

    socket.send('x'.repeat(1025))
    expect((await nextClose(socket)).code).toBe(1009)
    expect(warn).toHaveBeenCalledExactlyOnceWith({ err: expect.any(Error) }, 'Live: websocket error')
    // 1006 on this side: after a frame it refuses, ws stops reading, so it
    // never sees the client's answer to its own 1009.
    expect(await closeLines(info)).toMatchObject([{ code: 1006, closedBy: 'server' }])
  })
})

describe('the end of a connection', () => {
  it('logs that the client closed, with its code, the heartbeat and how long the connection lasted', async () => {
    const { app, url } = await startApp()
    const info = vi.spyOn(app.log, 'info')
    const { socket } = await logIn(url, { heartbeat: 25 })

    socket.close(1000, 'Gestopt op de statuspagina')
    const [line] = await closeLines(info)
    expect(line).toStrictEqual({ code: 1000, closedBy: 'client', durationMs: expect.any(Number), heartbeat: 25 })
    expect(Number.isInteger(line.durationMs)).toBe(true)
  })

  it('logs that the server closed at the maximum lifetime, not sooner than that lifetime', async () => {
    const { app, url } = await startApp({ maxLifetimeMs: 300 })
    const info = vi.spyOn(app.log, 'info')
    await logIn(url, { heartbeat: 0 })

    const [line] = await closeLines(info)
    expect(line).toMatchObject({ code: 1000, closedBy: 'server', heartbeat: 0 })
    expect(line.durationMs).toBeGreaterThanOrEqual(290)
  })

  it('logs a connection that ends without a close frame as dropped', async () => {
    const { app, url } = await startApp()
    const info = vi.spyOn(app.log, 'info')
    const { socket } = await logIn(url, { heartbeat: 60 })

    socket.terminate()
    expect(await closeLines(info)).toMatchObject([{ code: 1006, closedBy: 'dropped', heartbeat: 60 }])
  })

  it('logs that the server cut off a client that left a ping unanswered', async () => {
    const { app, url } = await startApp()
    const info = vi.spyOn(app.log, 'info')
    await logIn(url, {}, { origin: ORIGIN, autoPong: false })

    expect(await closeLines(info)).toMatchObject([{ code: 1006, closedBy: 'server', heartbeat: 0.1 }])
  })

  it('clears the login deadline, the lifetime limit and the heartbeat', async () => {
    const { app, url } = await startApp({ authTimeoutMs: 61_001, maxLifetimeMs: 7_200_001 })
    const info = vi.spyOn(app.log, 'info')
    const spies = {
      setTimeout: vi.spyOn(globalThis, 'setTimeout'),
      setInterval: vi.spyOn(globalThis, 'setInterval'),
      clearTimeout: vi.spyOn(globalThis, 'clearTimeout'),
      clearInterval: vi.spyOn(globalThis, 'clearInterval'),
    }
    const started = (spy: MockInstance, delay: number): unknown[] =>
      spy.mock.calls.flatMap((call, index) => (call[1] === delay ? [spy.mock.results[index].value] : []))

    // One that never logs in and one that does: a login clears its own
    // deadline, so only the first shows that the end of a connection does.
    const silent = await openSocket(url)
    const { socket } = await logIn(url, { heartbeat: 60 })
    silent.close()
    socket.close()
    await closeLines(info, 2)

    const deadlines = started(spies.setTimeout, 61_001)
    const lifetimes = started(spies.setTimeout, 7_200_001)
    const heartbeats = started(spies.setInterval, 60_000)
    expect([deadlines.length, lifetimes.length, heartbeats.length]).toEqual([2, 2, 1])
    for (const timer of [...deadlines, ...lifetimes]) expect(spies.clearTimeout).toHaveBeenCalledWith(timer)
    expect(spies.clearInterval).toHaveBeenCalledWith(heartbeats[0])
  })
})

describe('shutdown', () => {
  it('refuses new upgrades with 503 after beginShutdown() and leaves open connections alone', async () => {
    const { app, url } = await startApp()
    const { socket } = await logIn(url)

    app.beginShutdown()

    const refusal = await refusedUpgrade(url)
    expect(refusal.status).toBe(503)
    expect(refusal.headers['content-type']).toBe('application/problem+json')
    expect(JSON.parse(refusal.body)).toEqual({
      type: 'https://httpproblems.com/http-status/503',
      title: 'Tijdelijk niet beschikbaar',
      status: 503,
      detail: 'De server wordt herstart. Probeer het zo opnieuw.',
      instance: LIVE_PATH,
    })

    await once(socket, 'ping')
    expect(socket.readyState).toBe(WebSocket.OPEN)
  })

  it('app.close() resolves with clients connected and tells them the service restarts', async () => {
    const { app, url } = await startApp()
    const info = vi.spyOn(app.log, 'info')
    const { socket: loggedIn } = await logIn(url)
    const anonymous = await openSocket(url)

    const closes = Promise.all([nextClose(loggedIn), nextClose(anonymous)])
    await app.close()

    expect(await closes).toEqual([
      { code: 1012, reason: RESTART_REASON },
      { code: 1012, reason: RESTART_REASON },
    ])
    expect(await closeLines(info, 2)).toMatchObject([
      { code: 1012, closedBy: 'server' },
      { code: 1012, closedBy: 'server' },
    ])
  })

  it('keeps refusing during the shutdown and finishes as soon as the last client has answered', async () => {
    const { app, port, url } = await startApp({ authTimeoutMs: 60_000, closeGraceMs: 60_000 })
    const first = await openSilentClient(port)
    const second = await openSilentClient(port)
    const firstFrame = once(first, 'data')
    const secondFrame = once(second, 'data')

    const closed = app.close()
    expect((await firstFrame)[0]).toEqual(RESTART_FRAME)
    expect((await secondFrame)[0]).toEqual(RESTART_FRAME)

    expect((await refusedUpgrade(url)).status).toBe(503)

    // A masked close frame with code 1012, the answer a browser would give.
    const answer = Buffer.from([0x88, 0x82, 0, 0, 0, 0, 1012 >> 8, 1012 & 0xff])
    first.write(answer)
    await once(first, 'close')
    second.write(answer)
    await closed
  })

  it('app.close() cuts off a client that never answers the close frame once the grace period is over', async () => {
    const { app, port } = await startApp({ authTimeoutMs: 60_000, closeGraceMs: 50 })
    const silent = await openSilentClient(port)
    const frame = once(silent, 'data')
    const gone = once(silent, 'close')

    await app.close()

    expect((await frame)[0]).toEqual(RESTART_FRAME)
    await gone
  })

  it('cuts off a client that ignores the close frame of a refused login as well', async () => {
    const { port } = await startApp({ authTimeoutMs: 50, closeGraceMs: 50 })
    const silent = await openSilentClient(port)

    const [frame] = await once(silent, 'data') as [Buffer]
    expect(frame.readUInt16BE(2)).toBe(4408)
    await once(silent, 'close')
  })

  it('closes without clients too', async () => {
    const { app } = await startApp()
    await app.close()
    expect(app.server.listening).toBe(false)
  })
})
