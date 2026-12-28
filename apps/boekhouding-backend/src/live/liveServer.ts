import { STATUS_CODES, type IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import proxyAddr from '@fastify/proxy-addr'
import {
  Hocuspocus,
  IncomingMessage as HocuspocusFrame,
  MessageType,
  OutgoingMessage,
  type Connection,
} from '@hocuspocus/server'
import { eq } from 'drizzle-orm'
import { WebSocket, WebSocketServer, type ServerOptions } from 'ws'
import { db } from '../db/connection.js'
import { users } from '../db/schema.js'
import { findAssessmentAccess } from '../middleware/assessmentAccess.js'
import { verifyAccessToken } from '../middleware/auth.js'
import type { ProjectRole } from '../middleware/projectAccess.js'
import { failureKind } from './failureKind.js'
import { createRateCounter } from './limits.js'
import {
  createPresenceRegistry,
  filterPresence,
  type PresenceConnection,
  type PresenceLimits,
  type PresenceRegistry,
  type PresenceUser,
} from './presence.js'
import { createRoad, maxUpdateBytes, newWriteState, type WriteState } from './road.js'

export const LIVE_PATH = '/api/v1/live'

// What follows from the protocol and the shutdown sequence, not from the load.
// Options rather than settings, so tests can shorten them.
export const LIVE_TIMINGS = {
  // How long a client gets to answer a close frame before it is cut off. With
  // destroyTimeoutMs it has to fit in what is left of the Kubernetes grace
  // period after SHUTDOWN_DELAY.
  closeGraceMs: 2000,
  // hocuspocus.destroy() has no deadline of its own.
  destroyTimeoutMs: 2000,
  // Hocuspocus closes a logged-in connection it has not heard from for this
  // long. A pong counts as a sign of life.
  idleTimeoutMs: 60_000,
  // The frontend only fetches a new token when its own has under 30 seconds
  // left (useAuth.getToken). Asked earlier, it answers with the same token.
  tokenRefreshLeadMs: 20_000,
  tokenRetryMinMs: 2000,
  accessCheckIntervalMs: 5 * 60_000,
  // A browser sends its position at most once per 300 ms, and again every 15
  // seconds: 34 awareness updates in ten seconds at the very most.
  presenceWindowMs: 10_000,
  maxPresenceUpdates: 50,
  storeIntervalMs: 1000,
  // A tab without an answer for five seconds sends its text again by request.
  // By then it has to be certain what became of the message. A shutdown waits
  // this long too.
  giveUpMs: 4000,
}

// Hocuspocus queues what a socket sends before its login is through. One tab
// sends a sync step and its presence.
export const LIVE_UNAUTHENTICATED_QUEUE = { messages: 16, bytes: 16 * 1024 }

const MAX_REFUSALS = 3
// What may wait in this process for one client to read it. Above it the client
// is cut. What one person types is a few hundred bytes per message, as presence
// and signals are, and no message is larger than what a client may send.
const MAX_SEND_BUFFER_BYTES = 256 * 1024
const RATE_WINDOW_MS = 60_000
const MAX_TIMER_MS = 2 ** 31 - 1
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HEARTBEAT = JSON.stringify({ type: 'heartbeat' })
// AuthMessageType.Token of @hocuspocus/common: the one kind of auth frame a
// client sends.
const AUTH_TOKEN = 0

// 1xxx are from the IANA registry, 4xxx are ours and mirror the HTTP status.
const CLOSE_NORMAL = 1000
const CLOSE_ABNORMAL = 1006
const CLOSE_POLICY_VIOLATION = 1008
const CLOSE_INTERNAL_ERROR = 1011
const CLOSE_SERVICE_RESTART = 1012
const CLOSE_TRY_AGAIN = 1013
const CLOSE_UNAUTHORIZED = 4401
const CLOSE_FORBIDDEN = 4403
const CLOSE_LOGIN_TIMEOUT = 4408

export interface LiveServerOptions {
  /** The CORS origin(s): a browser on any other origin is refused. */
  allowedOrigins: string | string[]
  /** As Fastify's trustProxy, so an upgrade has the address request.ip would give. */
  trustProxy: string | boolean
  authTimeoutMs: number
  /** Websocket pings. A client that leaves one unanswered is cut off at the next. */
  pingIntervalMs: number
  /** The `heartbeat` signal: the provider reconnects after 30 seconds without a message. */
  heartbeatIntervalMs: number
  maxMessageBytes: number
  /** Of one connection, apart from what it writes. */
  maxMessagesPerMinute: number
  /** Messages with something that was typed, of one connection. */
  maxWritesPerMinute: number
  /** Open connections on this pod, logged in or not. */
  maxConnections: number
  maxConnectionsPerUser: number
  maxConnectionsPerDocument: number
  /** Not yet logged-in connections from one address at the same time. */
  maxUnauthenticatedPerAddress: number
  maxConnectsPerAddressPerMinute: number
  /** Logins and token refreshes of one account: what bounds the database work. */
  maxLoginsPerUserPerMinute: number
  closeGraceMs: number
  destroyTimeoutMs: number
  idleTimeoutMs: number
  tokenRefreshLeadMs: number
  tokenRetryMinMs: number
  accessCheckIntervalMs: number
  presenceWindowMs: number
  /** Awareness updates of one connection per window. What comes on top is dropped. */
  maxPresenceUpdates: number
  /** From the start of one store of what was typed in an assessment to the next. */
  storeIntervalMs: number
  /** What is not stored for this long after it came in never is. */
  giveUpMs: number
  /** Whether people work in the document of an assessment. Only then do connections carry what they type. */
  documentLeads: boolean
  apiVersion: string
  isShuttingDown: () => boolean
}

/** What the REST routes tell the live module, each time after their own commit. */
export interface LiveNotifier {
  /** A member was added or removed, or got another role. */
  memberChanged(projectId: string, userId: string): void
  assessmentDeleted(assessmentId: string): void
  projectDeleted(projectId: string): void
  /**
   * Something the tabs fetch over REST changed. With `revision`: a save brought
   * the assessment to that revision, or changed only its document, which is at
   * `seq` now. Without it: its comments changed.
   */
  assessmentChanged(assessmentId: string, revision?: number, seq?: number): void
  /**
   * Before a write to the document over REST: stores what waits here for that
   * assessment, since the write can build on it. Never rejects.
   */
  storeWaiting(assessmentId: string): Promise<void>
}

/** With the flag off the routes talk to this. */
export const liveDisabled: LiveNotifier = {
  memberChanged() {},
  assessmentDeleted() {},
  projectDeleted() {},
  assessmentChanged() {},
  async storeWaiting() {},
}

type RefusalReason = 'unauthenticated' | 'forbidden' | 'too-many-connections'

// Not an Error on purpose. Hocuspocus sends the `reason` of whatever a login
// hook throws to the client, and prints anything that has a `message` on the
// console.
class Refusal {
  reason: RefusalReason

  constructor(reason: RefusalReason) {
    this.reason = reason
  }
}

interface Session {
  sub: string
  user: PresenceUser
  role: ProjectRole
  assessmentId: string
  projectId: string
  /** `exp` of the newest token, in seconds. */
  tokenExp: number
  presence: PresenceConnection
  writes: WriteState
  connection?: Connection
  tokenTimer?: NodeJS.Timeout
  expiryTimer?: NodeJS.Timeout
  accessTimer?: NodeJS.Timeout
}

interface LiveSocket {
  socket: WebSocket
  /** The connection under the websocket. */
  tcp: Duplex
  client: ReturnType<Hocuspocus['handleConnection']>
  address: string
  openedAt: number
  /** The one document this socket may address: the first valid name it used. */
  documentName?: string
  session?: Session
  /** While it runs the socket is not logged in yet, and counts for its address. */
  loginTimer?: NodeJS.Timeout
  loggedIn: boolean
  refusals: number
  answeredPing: boolean
  windowStart: number
  frames: number
  /** The frames with something that was typed. They do not count as the others. */
  writes: number
  /** Set once this side ends the connection, for the log. */
  closedByServer: boolean
  closeCode?: number
}

interface LiveContext {
  live: LiveSocket
  /** What the login hook returned. */
  session: Session
}

// Hocuspocus hands this to every hook. It carries nothing of the upgrade
// request, so no hook can come to trust a header.
const HOCUSPOCUS_REQUEST = new Request(`http://localhost${LIVE_PATH}`)

// Every Hocuspocus frame starts with the document it is for and its type.
function readHeader(frame: Uint8Array): { name: string; type: number; rest: HocuspocusFrame } | undefined {
  try {
    const message = new HocuspocusFrame(frame)
    return { name: message.readVarString(), type: message.readVarUint(), rest: message }
  } catch {
    return undefined
  }
}

// False for what Hocuspocus has no handler for: a type it does not know, and an
// auth frame that carries no token. It prints a line on the console for each
// and leaves the connection open, and before the login it would take such an
// auth frame for a login.
function hasHandler(type: number, rest: HocuspocusFrame): boolean {
  if (type > MessageType.CLOSE) return false
  if (type !== MessageType.Auth) return true
  try {
    return rest.readVarUint() === AUTH_TOKEN
  } catch {
    return false
  }
}

function timerDelay(ms: number): number {
  return Math.min(Math.max(ms, 0), MAX_TIMER_MS)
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
 * Serve the live websocket on the HTTP server Fastify already owns: Hocuspocus
 * behind our own `ws` server. Node hands an upgrade request to the 'upgrade'
 * listener instead of the request handler, so none of Fastify's hooks (helmet,
 * CORS, the rate limiter) see it: every check and every limit a connection
 * needs is here.
 *
 * A connection carries presence and signals, and what people type once they
 * work in the document of an assessment. That goes in messages of our own, see
 * road.ts. For Hocuspocus every connection is read-only, whatever the role, and
 * its document stays empty.
 */
export function attachLiveServer(app: FastifyInstance, options: LiveServerOptions): LiveNotifier {
  // PUBLIC_HOST may carry a trailing slash, an Origin header never does.
  const allowedOrigins = new Set([options.allowedOrigins].flat().map(origin => origin.replace(/\/+$/, '')))
  const { trustProxy } = options
  const trustsProxy = typeof trustProxy === 'boolean'
    ? () => trustProxy
    : proxyAddr.compile(trustProxy.split(',').map(range => range.trim()))
  const presenceLimits: PresenceLimits = {
    // A tab that is loaded again comes back with a new client id.
    maxClientsPerUser: 2 * options.maxConnectionsPerUser,
    maxUpdates: options.maxPresenceUpdates,
    windowMs: options.presenceWindowMs,
  }

  // Open sockets that this side has not decided to close. One that is closing
  // holds no slot: it lingers for closeGraceMs at most, and only when its
  // client does not answer. How many can linger is bounded by the connects
  // per address.
  const sockets = new Set<LiveSocket>()
  const unauthenticatedPerAddress = new Map<string, number>()
  const connectsPerAddress = createRateCounter(RATE_WINDOW_MS)
  const loginsPerUser = createRateCounter(RATE_WINDOW_MS)
  const presence = new Map<string, PresenceRegistry>()
  // Counts the access changes the routes reported. A query that was under way
  // when one came in may have read the old state, and is asked again.
  let accessChanges = 0
  let closing = false

  // @types/ws does not know closeTimeout yet. It ends a connection this side
  // closed and whose client does not answer, see closeSocket.
  const serverOptions: ServerOptions & { closeTimeout: number } = {
    noServer: true,
    maxPayload: options.maxMessageBytes,
    perMessageDeflate: false,
    closeTimeout: options.closeGraceMs,
  }
  const server = new WebSocketServer(serverOptions)

  function countSessions(matches: (session: Session) => boolean): number {
    let count = 0
    for (const { session } of sockets) {
      if (session && matches(session)) count += 1
    }
    return count
  }

  function endLoginPhase(live: LiveSocket) {
    if (!live.loginTimer) return
    clearTimeout(live.loginTimer)
    live.loginTimer = undefined
    const others = unauthenticatedPerAddress.get(live.address) as number - 1
    if (others > 0) unauthenticatedPerAddress.set(live.address, others)
    else unauthenticatedPerAddress.delete(live.address)
  }

  // After this the socket holds no slot, no session and no timer.
  function release(live: LiveSocket) {
    sockets.delete(live)
    endLoginPhase(live)
    const { session } = live
    if (!session) return
    live.session = undefined
    clearTimeout(session.tokenTimer)
    clearTimeout(session.expiryTimer)
    clearTimeout(session.accessTimer)
  }

  // Without a close frame: for a client that would not read or answer one.
  function cutSocket(live: LiveSocket) {
    live.closedByServer = true
    live.closeCode = CLOSE_ABNORMAL
    release(live)
    live.socket.terminate()
  }

  // ws keeps parsing whatever a client sends until that client answers the
  // close frame. An honest client has that answer under way behind a message
  // at most: that much is still read, so its connection ends at once. Whoever
  // sends more is not read any further, and closeTimeout ends the connection.
  function closeSocket(live: LiveSocket, code: number, reason: string) {
    if (!live.closedByServer) {
      live.closedByServer = true
      live.closeCode = code
      let unread = options.maxMessageBytes
      live.tcp.on('data', (chunk: Buffer) => {
        unread -= chunk.length
        if (unread < 0) live.socket.pause()
      })
    }
    release(live)
    live.socket.close(code, reason)
    // After the close, so Hocuspocus finds no socket to send its own goodbye on.
    live.client.handleClose({ code, reason })
  }

  // Every frame counts, pings and pongs too. False: do not handle this frame.
  function countFrame(live: LiveSocket, isWrite = false): boolean {
    // Still in the pipe when this side closed.
    if (live.socket.readyState !== WebSocket.OPEN) return false

    const now = Date.now()
    if (now - live.windowStart >= RATE_WINDOW_MS) {
      live.windowStart = now
      live.frames = 0
      live.writes = 0
    }
    if (isWrite) live.writes += 1
    else live.frames += 1
    if (live.frames <= options.maxMessagesPerMinute && live.writes <= options.maxWritesPerMinute) return true

    app.log.warn('Live: connection closed, more messages than typing and moving can explain')
    closeSocket(live, CLOSE_POLICY_VIOLATION, 'Te veel berichten')
    return false
  }

  // Logs the refusal and returns what the login hook has to throw.
  function refuse(live: LiveSocket, reason: RefusalReason, cause: string): Refusal {
    app.log.info({ reason, cause }, 'Live: login refused')
    live.refusals += 1
    // Not right away: the refusal itself has to leave first.
    if (live.refusals >= MAX_REFUSALS) setImmediate(closeSocket, live, CLOSE_POLICY_VIOLATION, 'Te vaak geweigerd')
    return new Refusal(reason)
  }

  async function currentAccess(assessmentId: string, userId: string) {
    for (;;) {
      const before = accessChanges
      const access = await findAssessmentAccess(assessmentId, userId)
      if (before === accessChanges) return access
    }
  }

  async function logIn(live: LiveSocket, assessmentId: string, token: string): Promise<Session> {
    const verified = await verifyAccessToken(token)
    if (!verified.ok) throw refuse(live, 'unauthenticated', 'token')
    const { sub, exp } = verified.payload

    // Everything below costs database work, so this comes first. The window
    // is fixed: asking again meanwhile does not make the wait longer.
    if (loginsPerUser.hit(sub) > options.maxLoginsPerUserPerMinute) {
      throw refuse(live, 'too-many-connections', 'login-rate')
    }

    // A lookup and nothing else: an account is made, and an invitation
    // claimed, by the first REST request, which every tab has sent by now.
    const [user] = await db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(eq(users.oidcSub, sub))
      .limit(1)
    const access = user && await currentAccess(assessmentId, user.id)
    if (!access?.role) throw refuse(live, 'forbidden', user ? 'no-access' : 'no-account')

    // From here to the end nothing waits, so two logins cannot both take the
    // last place.
    if (countSessions(session => session.sub === sub) >= options.maxConnectionsPerUser) {
      throw refuse(live, 'too-many-connections', 'per-user')
    }
    if (countSessions(session => session.assessmentId === assessmentId) >= options.maxConnectionsPerDocument) {
      throw refuse(live, 'too-many-connections', 'per-document')
    }
    // Closed while the database answered: nobody is waiting for the outcome.
    if (closing || live.socket.readyState !== WebSocket.OPEN) throw new Refusal('forbidden')

    endLoginPhase(live)
    live.loggedIn = true
    const session: Session = {
      sub,
      user,
      role: access.role,
      assessmentId,
      projectId: access.assessment.projectId,
      tokenExp: exp,
      presence: { windowStart: 0, updates: 0 },
      writes: newWriteState(),
    }
    live.session = session
    scheduleToken(live, session)
    session.accessTimer = setTimeout(checkAccess, options.accessCheckIntervalMs, live, session)
    return session
  }

  function sendSession(session: Session) {
    session.connection?.sendStateless(JSON.stringify({
      type: 'session',
      userId: session.user.id,
      role: session.role,
      ...(road && { road: { maxBytes: maxUpdateBytes(options.maxMessageBytes) } }),
    }))
  }

  function askForToken(session: Session, delayMs: number) {
    clearTimeout(session.tokenTimer)
    session.tokenTimer = setTimeout(() => {
      session.connection?.requestToken()
      // The answer can be the token this connection already has. So ask
      // again, each time closer to the expiry.
      const msLeft = session.tokenExp * 1000 - Date.now()
      askForToken(session, Math.max(msLeft / 2, options.tokenRetryMinMs))
    }, timerDelay(delayMs))
  }

  function scheduleToken(live: LiveSocket, session: Session) {
    const msLeft = session.tokenExp * 1000 - Date.now()
    clearTimeout(session.expiryTimer)
    session.expiryTimer = setTimeout(closeSocket, timerDelay(msLeft), live, CLOSE_UNAUTHORIZED, 'Token verlopen')
    askForToken(session, msLeft - options.tokenRefreshLeadMs)
  }

  // Never rejects. When the database cannot say, the connection goes.
  async function checkAccess(live: LiveSocket, session: Session): Promise<void> {
    try {
      const access = await currentAccess(session.assessmentId, session.user.id)
      if (live.session !== session) return
      if (!access?.role) return closeSocket(live, CLOSE_FORBIDDEN, 'Toegang ingetrokken')

      if (access.role !== session.role) {
        session.role = access.role
        sendSession(session)
      }
      clearTimeout(session.accessTimer)
      session.accessTimer = setTimeout(checkAccess, options.accessCheckIntervalMs, live, session)
    } catch (err) {
      app.log.error(failureKind(err), 'Live: access check failed')
      closeSocket(live, CLOSE_INTERNAL_ERROR, 'Interne fout')
    }
  }

  function forSession(session: Session, act: (live: LiveSocket) => void) {
    for (const live of sockets) if (live.session === session) act(live)
  }

  function* sessions() {
    for (const { session } of sockets) if (session) yield session
  }

  const road = options.documentLeads
    ? createRoad<Session>({
        log: app.log,
        storeIntervalMs: options.storeIntervalMs,
        giveUpMs: options.giveUpMs,
        members: sessions,
        recheck: session => forSession(session, live => void checkAccess(live, session)),
        end: (session, reason) => forSession(session, (live) => {
          if (reason === 'failed') return closeSocket(live, CLOSE_INTERNAL_ERROR, 'Interne fout')
          if (reason === 'not-stored') return closeSocket(live, CLOSE_TRY_AGAIN, 'Niet op tijd opgeslagen')
          app.log.warn('Live: connection closed, more waits to be stored than typing can explain')
          closeSocket(live, CLOSE_TRY_AGAIN, 'Te veel tekst tegelijk')
        }),
      })
    : undefined

  const hocuspocus = new Hocuspocus<LiveContext>({
    timeout: options.idleTimeoutMs,
    maxPendingDocuments: 1,
    maxUnauthenticatedQueueMessages: LIVE_UNAUTHENTICATED_QUEUE.messages,
    maxUnauthenticatedQueueSize: LIVE_UNAUTHENTICATED_QUEUE.bytes,

    async onAuthenticate({ token, documentName, context: { live }, connectionConfig }) {
      connectionConfig.readOnly = true
      try {
        // Hocuspocus adds what this returns to the context of the later hooks.
        return { session: await logIn(live, documentName, token) }
      } catch (err) {
        if (err instanceof Refusal) throw err
        app.log.error(failureKind(err), 'Live: login failed')
        closeSocket(live, CLOSE_INTERNAL_ERROR, 'Interne fout')
        throw new Refusal('forbidden')
      }
    },

    async connected({ context: { session }, connection }) {
      session.connection = connection
      road?.join(session)
      sendSession(session)
    },

    // The answer to askForToken. Hocuspocus does not wait for this hook, and
    // prints what it throws on the console. Nothing in here throws:
    // verifyAccessToken and checkAccess deal with their own failures. What the
    // hook returns is ignored too, so the session is updated here.
    async onTokenSync({ token, context: { live } }) {
      const verified = await verifyAccessToken(token)
      // Read after the wait: the connection may have ended meanwhile.
      const { session } = live
      if (!session) return
      // Not a reason to close: the connection ends when its own token does.
      if (!verified.ok) return app.log.info({ reason: 'unauthenticated', cause: 'token' }, 'Live: token refused')

      const { sub, exp } = verified.payload
      if (sub !== session.sub) {
        app.log.warn('Live: connection closed, token of another account')
        return closeSocket(live, CLOSE_UNAUTHORIZED, 'Token van een ander account')
      }
      if (exp <= session.tokenExp) return
      // The connection keeps the token it has, and is asked again.
      if (loginsPerUser.hit(sub) > options.maxLoginsPerUserPerMinute) {
        return app.log.warn('Live: token not taken, too many logins for one account')
      }

      session.tokenExp = exp
      scheduleToken(live, session)
      await checkAccess(live, session)
    },

    // Hocuspocus let go of the document while the socket is open: the client
    // said goodbye, or sent something that could not be read. Without a
    // document the socket is of no use, and it would keep its place.
    async onDisconnect({ context: { live } }) {
      if (!closing && live.socket.readyState === WebSocket.OPEN) {
        closeSocket(live, CLOSE_NORMAL, 'Verbinding beëindigd')
      }
    },

    // Hocuspocus applies what is left in `states` and `removedClients`. This
    // hook must not throw: that would close the connection.
    async beforeHandleAwareness({ context, documentName, states, removedClients }) {
      const session = context?.live.session
      if (!session) {
        states.clear()
        removedClients.clear()
        return
      }
      let registry = presence.get(documentName)
      if (!registry) {
        registry = createPresenceRegistry()
        presence.set(documentName, registry)
      }
      filterPresence(registry, session.user, session.presence, presenceLimits, states, removedClients)
    },

    async afterUnloadDocument({ documentName }) {
      presence.delete(documentName)
    },
  })

  function receive(live: LiveSocket, frame: Buffer) {
    const header = readHeader(frame)
    if (!countFrame(live, road !== undefined && header?.type === MessageType.Stateless)) return
    if (!header) return closeSocket(live, CLOSE_POLICY_VIOLATION, 'Ongeldig bericht')

    if (live.documentName === undefined && UUID_PATTERN.test(header.name)) live.documentName = header.name
    if (header.name !== live.documentName) {
      // Answered here. Hocuspocus never sees a name that is not an assessment
      // id, or a second document on one socket: it prints names on the console.
      if (header.type === MessageType.Auth) {
        live.socket.send(new OutgoingMessage(header.name).writePermissionDenied('forbidden').toUint8Array())
        refuse(live, 'forbidden', 'document-name')
      }
      return
    }

    if (header.type === MessageType.Stateless) return receiveWrite(live, header.rest)
    if (hasHandler(header.type, header.rest)) live.client.handleMessage(frame)
  }

  // Not by way of Hocuspocus, which hands these on without waiting and has no
  // place for what goes wrong.
  function receiveWrite(live: LiveSocket, rest: HocuspocusFrame) {
    const { session } = live
    if (!road || !session?.connection) return
    let text: string
    try {
      text = rest.readVarString()
    } catch {
      text = ''
    }
    if (!road.receive(session, text)) closeSocket(live, CLOSE_POLICY_VIOLATION, 'Ongeldig bericht')
  }

  function serve(socket: WebSocket, tcp: Duplex, address: string) {
    // Hocuspocus copies this for the hooks at the first message, not before.
    const context = {} as LiveContext
    const now = Date.now()
    const live: LiveSocket = {
      socket,
      tcp,
      client: hocuspocus.handleConnection(
        {
          send: (data) => {
            // A client that does not read can still answer pings, or send
            // pongs nobody asked for: the ping does not find it.
            if (socket.bufferedAmount > MAX_SEND_BUFFER_BYTES) {
              app.log.warn('Live: connection cut, the client does not read what it is sent')
              return cutSocket(live)
            }
            socket.send(data)
          },
          // Hocuspocus closes a socket too (too much before the login, nothing
          // heard for too long). Those go the same way as ours.
          close: (code, reason) => closeSocket(live, code as number, reason as string),
          get readyState() {
            return socket.readyState
          },
        },
        HOCUSPOCUS_REQUEST,
        context,
      ),
      address,
      openedAt: now,
      loggedIn: false,
      refusals: 0,
      answeredPing: true,
      windowStart: now,
      frames: 0,
      writes: 0,
      closedByServer: false,
    }
    context.live = live
    sockets.add(live)
    unauthenticatedPerAddress.set(address, (unauthenticatedPerAddress.get(address) ?? 0) + 1)
    live.loginTimer = setTimeout(closeSocket, options.authTimeoutMs, live, CLOSE_LOGIN_TIMEOUT, 'Niet op tijd ingelogd')

    // Without a listener an 'error' event would take the process down. ws
    // has one for what it cannot accept (a frame over the size limit, for
    // one), and has sent the close frame itself by then.
    socket.on('error', (err) => {
      live.closedByServer = true
      release(live)
      app.log.warn(failureKind(err), 'Live: websocket error')
    })

    socket.on('ping', () => {
      countFrame(live)
    })

    socket.on('pong', () => {
      if (!countFrame(live)) return
      live.answeredPing = true
      live.client.touch()
    })

    // Hocuspocus speaks binary. Text is not for us, and no reason to close.
    socket.on('message', (data, isBinary) => {
      if (isBinary) receive(live, data as Buffer)
      else countFrame(live)
    })

    socket.on('close', (code, reason) => {
      release(live)
      live.client.handleClose({ code, reason: reason.toString() })
      // Nothing in here says whose connection it was. 1006 means that no
      // close frame came in.
      const sentCode = live.closeCode ?? code
      app.log.info(
        {
          code: sentCode,
          closedBy: live.closedByServer ? 'server' : sentCode === CLOSE_ABNORMAL ? 'dropped' : 'client',
          loggedIn: live.loggedIn,
          durationMs: Date.now() - live.openedAt,
        },
        'Live: connection closed',
      )
    })
  }

  function refuseUpgrade(request: IncomingMessage, socket: Duplex, status: number, title: string, detail: string) {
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
      return refuseUpgrade(request, socket, 404, 'Niet gevonden', 'Deze route bestaat niet.')
    }

    // A websocket is not bound by CORS, so this check is what stops another
    // site from opening a connection with the visitor's browser.
    const origin = request.headers.origin
    if (!origin || !allowedOrigins.has(origin)) {
      app.log.warn(
        { origin: origin?.slice(0, 200), allowed: [...allowedOrigins] },
        'Live: upgrade refused, origin not allowed',
      )
      return refuseUpgrade(request, socket, 403, 'Geen toegang', 'Vanaf deze herkomst is geen live-verbinding toegestaan.')
    }

    if (closing || options.isShuttingDown()) {
      return refuseUpgrade(request, socket, 503, 'Tijdelijk niet beschikbaar', 'De server wordt herstart. Probeer het zo opnieuw.')
    }

    const address = proxyAddr(request, trustsProxy)
    if (connectsPerAddress.hit(address) > options.maxConnectsPerAddressPerMinute) {
      app.log.warn({ address }, 'Live: upgrade refused, too many connects from one address')
      return refuseUpgrade(request, socket, 429, 'Te veel verzoeken', 'Vanaf dit adres zijn te veel live-verbindingen geopend. Probeer het later opnieuw.')
    }

    if (sockets.size >= options.maxConnections) {
      app.log.warn({ open: sockets.size }, 'Live: upgrade refused, connection limit reached')
      return refuseUpgrade(request, socket, 503, 'Tijdelijk niet beschikbaar', 'Er zijn te veel live-verbindingen open. Probeer het later opnieuw.')
    }

    if ((unauthenticatedPerAddress.get(address) ?? 0) >= options.maxUnauthenticatedPerAddress) {
      app.log.warn({ address }, 'Live: upgrade refused, too many connections from one address that are not logged in')
      return refuseUpgrade(request, socket, 429, 'Te veel verzoeken', 'Vanaf dit adres staan te veel live-verbindingen open die nog niet zijn ingelogd. Probeer het zo opnieuw.')
    }

    server.handleUpgrade(request, socket, head, ws => serve(ws, socket, address))
  })

  const pingTimer = setInterval(() => {
    for (const live of sockets) {
      if (live.answeredPing) {
        live.answeredPing = false
        live.socket.ping()
        continue
      }
      cutSocket(live)
    }
  }, options.pingIntervalMs)

  // A websocket ping never reaches the page, and without a message the
  // provider reconnects after 30 seconds. Never the one-byte Ping of the
  // Hocuspocus protocol: this server cannot read the answer and would close.
  const heartbeatTimer = setInterval(() => {
    for (const document of hocuspocus.documents.values()) document.broadcastStateless(HEARTBEAT)
  }, options.heartbeatIntervalMs)

  // preClose, not onClose: server.close() only finishes once every socket is
  // gone, the upgraded ones included.
  app.addHook('preClose', async () => {
    closing = true
    clearInterval(pingTimer)
    clearInterval(heartbeatTimer)
    const drained = new Promise<void>((resolve) => {
      server.close(() => resolve())
    })

    // While the connections are open, so the tabs hear that it is stored. What
    // they send from now on, they send again to the next server.
    await road?.close()

    // Whatever Hocuspocus does, the sockets below still get their close frame.
    let deadline: NodeJS.Timeout | undefined
    await Promise.race([
      hocuspocus.destroy().catch((err: unknown) => {
        app.log.error(failureKind(err), 'Live: closing Hocuspocus failed')
      }),
      new Promise<void>((resolve) => {
        deadline = setTimeout(() => {
          app.log.warn('Live: Hocuspocus did not close in time')
          resolve()
        }, options.destroyTimeoutMs)
      }),
    ])
    clearTimeout(deadline)

    for (const live of sockets) closeSocket(live, CLOSE_SERVICE_RESTART, 'De server wordt herstart')
    await drained
  })

  function closeSessions(matches: (session: Session) => boolean) {
    for (const live of sockets) {
      if (live.session && matches(live.session)) closeSocket(live, CLOSE_FORBIDDEN, 'Toegang ingetrokken')
    }
  }

  // An id from a REST path can be in upper case: the database takes it. A
  // session holds its ids as the database gives them, in lower case.
  return {
    memberChanged(projectId, userId) {
      accessChanges += 1
      const project = projectId.toLowerCase()
      const user = userId.toLowerCase()
      for (const live of sockets) {
        const { session } = live
        if (session?.projectId === project && session.user.id === user) void checkAccess(live, session)
      }
    },
    assessmentDeleted(assessmentId) {
      accessChanges += 1
      const assessment = assessmentId.toLowerCase()
      closeSessions(session => session.assessmentId === assessment)
    },
    projectDeleted(projectId) {
      accessChanges += 1
      const project = projectId.toLowerCase()
      closeSessions(session => session.projectId === project)
    },
    // The change is committed by now. Whatever goes wrong here, the request
    // that made it still succeeded, and the tabs find it at their next poll.
    assessmentChanged(assessmentId, revision, seq) {
      try {
        // A REST path may spell the id in upper case, a document name never does.
        hocuspocus.documents.get(assessmentId.toLowerCase())?.broadcastStateless(JSON.stringify({ type: 'changed', revision, seq }))
      } catch (err) {
        app.log.error(failureKind(err), 'Live: signal failed')
      }
    },
    async storeWaiting(assessmentId) {
      await road?.settle(assessmentId.toLowerCase())
    },
  }
}
