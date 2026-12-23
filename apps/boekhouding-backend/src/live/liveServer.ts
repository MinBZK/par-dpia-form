import { STATUS_CODES, type IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { WebSocket, WebSocketServer, type RawData, type ServerOptions } from 'ws'
import { verifyAccessToken } from '../middleware/auth.js'

export const LIVE_PATH = '/api/v1/live'

// Well inside what is left of the Kubernetes grace period after SHUTDOWN_DELAY.
export const LIVE_CLOSE_GRACE_MS = 2000

// Nothing lingers forever. The probe does not look at the token again after
// login, because this endpoint carries no data. The real module will.
export const LIVE_MAX_LIFETIME_MS = 2 * 60 * 60 * 1000

// Seconds between two pings that a client may ask for. 0 means no pings at
// all: that measures how long the platform leaves a silent connection alone.
const HEARTBEAT_CHOICES: unknown[] = [0, 15, 20, 25, 30, 60]

// 1xxx are from the IANA registry, 4xxx are ours and mirror the HTTP status.
const CLOSE_NORMAL = 1000
const CLOSE_POLICY_VIOLATION = 1008
const CLOSE_SERVICE_RESTART = 1012
const CLOSE_UNAUTHORIZED = 4401
const CLOSE_LOGIN_TIMEOUT = 4408

export interface LiveServerOptions {
  /** The CORS origin(s): a browser on any other origin is refused. */
  allowedOrigins: string | string[]
  authTimeoutMs: number
  /** Used when the login does not ask for a heartbeat of its own. */
  heartbeatIntervalMs: number
  maxMessageBytes: number
  maxConnections: number
  maxLifetimeMs: number
  /** How long a client gets to answer a close frame before it is cut off. */
  closeGraceMs: number
  apiVersion: string
  isShuttingDown: () => boolean
}

interface Login {
  token: string
  heartbeatMs: number
}

function parseLogin(data: RawData, isBinary: boolean, defaultHeartbeatMs: number): Login | undefined {
  if (isBinary) return undefined
  let message: unknown
  try {
    message = JSON.parse(data.toString())
  } catch {
    return undefined
  }
  if (typeof message !== 'object' || message === null) return undefined

  const { type, token, heartbeat } = message as Record<string, unknown>
  if (type !== 'auth' || typeof token !== 'string' || token === '') return undefined
  if (heartbeat === undefined) return { token, heartbeatMs: defaultHeartbeatMs }
  if (!HEARTBEAT_CHOICES.includes(heartbeat)) return undefined
  return { token, heartbeatMs: (heartbeat as number) * 1000 }
}

/**
 * For the shouldUpgradeCallback option of the HTTP server. Once there is an
 * 'upgrade' listener, Node hands it every request with an Upgrade header,
 * cleartext HTTP/2 (h2c) included. Only a websocket is ours, the rest stays an
 * ordinary request for Fastify. The path is not looked at here: a websocket on
 * a wrong path has to get the 404 below, not pass through Fastify's request
 * log with its query string.
 */
export function isWebsocketUpgrade(request: IncomingMessage): boolean {
  return request.headers.upgrade?.toLowerCase() === 'websocket'
}

/**
 * Serve the live websocket on the HTTP server Fastify already owns. Node hands
 * an upgrade request to the 'upgrade' listener instead of the request handler,
 * so none of Fastify's hooks (helmet, CORS, the rate limiter) see it: every
 * check an upgrade needs happens here.
 *
 * The protocol is a probe: one JSON text message to log in, one in return, and
 * pings after that. Logging in only checks the token. Nothing travels over the
 * connection, so there is no account to look up and no query to run.
 */
export function attachLiveServer(app: FastifyInstance, options: LiveServerOptions): void {
  // PUBLIC_HOST may carry a trailing slash, an Origin header never does.
  const allowedOrigins = new Set([options.allowedOrigins].flat().map(origin => origin.replace(/\/+$/, '')))
  let closing = false

  // @types/ws does not know closeTimeout yet. It is what cuts off a client
  // that never answers a close frame, at shutdown and after a refused login.
  const serverOptions: ServerOptions & { closeTimeout: number } = {
    noServer: true,
    maxPayload: options.maxMessageBytes,
    closeTimeout: options.closeGraceMs,
    // What ws does by default, pinned: with compression a few bytes from a
    // client can cost the server far more to inflate.
    perMessageDeflate: false,
  }
  const server = new WebSocketServer(serverOptions)

  // Every connection the server ends itself goes in here first, so the line
  // logged at the end of a connection can say which side ended it.
  const endedByServer = new WeakSet<WebSocket>()

  function close(socket: WebSocket, code: number, reason: string) {
    endedByServer.add(socket)
    socket.close(code, reason)
  }

  // The reason goes to the client and into the log, so it never holds token contents.
  function refuseLogin(socket: WebSocket, reason: string) {
    app.log.warn({ reason }, 'Live: login refused')
    close(socket, CLOSE_UNAUTHORIZED, reason)
  }

  function startHeartbeat(socket: WebSocket, intervalMs: number): NodeJS.Timeout {
    let answered = true
    socket.on('pong', () => {
      answered = true
    })
    return setInterval(() => {
      if (!answered) {
        endedByServer.add(socket)
        return socket.terminate()
      }
      answered = false
      socket.ping()
    }, intervalMs)
  }

  function serve(socket: WebSocket) {
    const opened = performance.now()
    let loginSeen = false
    let heartbeatSeconds: number | undefined
    let heartbeat: NodeJS.Timeout | undefined
    const loginTimer = setTimeout(() => close(socket, CLOSE_LOGIN_TIMEOUT, 'Niet op tijd ingelogd'), options.authTimeoutMs)
    // The status page tells this close from any other 1000 by its reason.
    const lifetimeTimer = setTimeout(() => close(socket, CLOSE_NORMAL, 'Maximale duur bereikt'), options.maxLifetimeMs)

    // Without a listener an 'error' event (a frame over the size limit, for
    // one) would take the process down. ws ends the connection itself.
    socket.on('error', (err) => {
      endedByServer.add(socket)
      app.log.warn({ err }, 'Live: websocket error')
    })

    socket.on('close', (code) => {
      clearTimeout(loginTimer)
      clearTimeout(lifetimeTimer)
      clearInterval(heartbeat)
      // The server's half of a measurement, without anything that says whose
      // connection it was. 1006 means that no close frame came in.
      app.log.info(
        {
          code,
          closedBy: endedByServer.has(socket) ? 'server' : code === 1006 ? 'dropped' : 'client',
          durationMs: Math.round(performance.now() - opened),
          heartbeat: heartbeatSeconds,
        },
        'Live: connection closed',
      )
    })

    socket.on('message', (data, isBinary) => {
      // Only the first message is ever read.
      if (loginSeen) return close(socket, CLOSE_POLICY_VIOLATION, 'Onverwacht bericht')
      loginSeen = true

      const login = parseLogin(data, isBinary, options.heartbeatIntervalMs)
      if (!login) return refuseLogin(socket, 'Ongeldig inlogbericht')

      // No catch: verifyAccessToken answers a token it cannot check, it does
      // not reject.
      void verifyAccessToken(login.token).then((verified) => {
        if (!verified.ok) return refuseLogin(socket, verified.detail)
        // Gone, or past the login deadline, while the token was checked.
        if (socket.readyState !== WebSocket.OPEN) return

        clearTimeout(loginTimer)
        heartbeatSeconds = login.heartbeatMs / 1000
        socket.send(JSON.stringify({ type: 'ready', heartbeat: heartbeatSeconds }))
        if (login.heartbeatMs > 0) heartbeat = startHeartbeat(socket, login.heartbeatMs)
      })
    })
  }

  function refuse(request: IncomingMessage, socket: Duplex, status: number, title: string, detail: string) {
    const body = JSON.stringify({
      type: `https://httpproblems.com/http-status/${status}`,
      title,
      status,
      detail,
      instance: request.url,
    })
    // Node removes its own error listener when it hands a socket to an upgrade
    // listener, and an 'error' without one would take the process down.
    socket.on('error', () => socket.destroy())
    socket.once('finish', () => socket.destroy())
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n` +
        'Content-Type: application/problem+json\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        'Cache-Control: no-store\r\n' +
        `API-Version: ${options.apiVersion}\r\n` +
        'Connection: close\r\n' +
        '\r\n' +
        body,
    )
  }

  app.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Exact match: a query string is refused too, so a token can never travel
    // in the URL (and from there into an access log).
    if (request.url !== LIVE_PATH) {
      return refuse(request, socket, 404, 'Niet gevonden', 'Deze route bestaat niet.')
    }

    // A websocket is not bound by CORS, so this check is what stops another
    // site from opening a connection with the visitor's browser.
    const origin = request.headers.origin
    if (!origin || !allowedOrigins.has(origin)) {
      // The browser only sees a websocket that failed to open. The status page
      // quotes this message as the line to look for, so keep the two in step.
      app.log.warn(
        { origin: origin?.slice(0, 200), allowed: [...allowedOrigins] },
        'Live: upgrade refused, origin not allowed',
      )
      return refuse(request, socket, 403, 'Geen toegang', 'Vanaf deze herkomst is geen live-verbinding toegestaan.')
    }

    if (closing || options.isShuttingDown()) {
      return refuse(request, socket, 503, 'Tijdelijk niet beschikbaar', 'De server wordt herstart. Probeer het zo opnieuw.')
    }

    if (server.clients.size >= options.maxConnections) {
      app.log.warn({ open: server.clients.size }, 'Live: upgrade refused, connection limit reached')
      return refuse(request, socket, 503, 'Tijdelijk niet beschikbaar', 'Er zijn te veel live-verbindingen open. Probeer het later opnieuw.')
    }

    server.handleUpgrade(request, socket, head, serve)
  })

  // preClose, not onClose: server.close() only finishes once every socket is
  // gone, the upgraded ones included.
  app.addHook('preClose', async () => {
    closing = true
    const drained = new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
    for (const socket of server.clients) close(socket, CLOSE_SERVICE_RESTART, 'De server wordt herstart')
    await drained
  })
}
