import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { LIVE_PROBE_STORAGE_KEY } from '../storageKeys'

// Seconds between the pings the server sends. 0 asks for a connection on
// which nothing is sent at all. The server accepts 15 and 30 too. A ping
// only tells what the ingress tolerates: a browser never shows it to the
// page. 20 and 25 are here because the real module will send an application
// message at about that pace, and 60 shows how far that could stretch.
export const LIVE_PROBE_HEARTBEATS = [0, 20, 25, 60] as const
export type LiveProbeHeartbeat = (typeof LIVE_PROBE_HEARTBEATS)[number]

export const LIVE_PROBE_RETRY_DELAY_MS = 1000
export const LIVE_PROBE_MAX_CONNECTIONS = 50
export const LIVE_PROBE_MAX_CSP_VIOLATIONS = 20
// The server's own words when it closes a connection at its maximum lifetime
// (liveServer.ts in the backend).
export const LIVE_PROBE_LIFETIME_REASON = 'Maximale duur bereikt'

export interface LiveProbeConnection {
  heartbeat: LiveProbeHeartbeat
  attempt: 1 | 2
  startedAt: string
  openedAt: string | null
  readyAt: string | null
  closedAt: string | null
  durationMs: number | null
  code: number | null
  reason: string | null
  wasClean: boolean | null
  stoppedByPage: boolean
  error: string | null
}

export interface LiveProbeCspViolation {
  at: string
  directive: string
  blockedUri: string
  policy: string
}

export interface LiveProbeLog {
  connections: LiveProbeConnection[]
  cspViolations: LiveProbeCspViolation[]
}

export type LiveProbeEnding = 'closed' | 'failed' | 'stopped' | 'lost' | 'completed'
export type LiveProbeState = 'idle' | 'connecting' | 'connected' | 'stopping' | LiveProbeEnding

export interface LiveProbeMeasurement {
  state: LiveProbeState
  retryPending: boolean
  connection: LiveProbeConnection | null
}

function load(): LiveProbeLog {
  try {
    const stored = JSON.parse(localStorage.getItem(LIVE_PROBE_STORAGE_KEY) ?? 'null')
    if (Array.isArray(stored.connections) && Array.isArray(stored.cspViolations)) {
      return { connections: stored.connections, cspViolations: stored.cspViolations }
    }
  } catch {
    // Unreadable or blocked storage: start with an empty log.
  }
  return { connections: [], cspViolations: [] }
}

function isReady(data: unknown): boolean {
  try {
    return JSON.parse(String(data)).type === 'ready'
  } catch {
    return false
  }
}

const now = () => new Date().toISOString()

/** How a connection ended, read from what its close event left in the log. */
export function liveProbeEnding(connection: LiveProbeConnection): LiveProbeEnding {
  if (connection.stoppedByPage) {
    // The server answers a stop with a clean close. Without that answer the
    // path was already gone, since a moment nobody saw: a browser does not
    // notice a dead connection until it sends something.
    return connection.wasClean || connection.openedAt === null ? 'stopped' : 'lost'
  }
  if (connection.readyAt === null) return 'failed'
  return connection.code === 1000 && connection.reason === LIVE_PROBE_LIFETIME_REASON
    ? 'completed'
    : 'closed'
}

export function useLiveProbe(getToken: () => Promise<string>) {
  const log = reactive<LiveProbeLog>(load())
  const measurements = reactive(
    Object.fromEntries(
      LIVE_PROBE_HEARTBEATS.map((heartbeat) => [
        heartbeat,
        { state: 'idle', retryPending: false, connection: null },
      ]),
    ) as Record<LiveProbeHeartbeat, LiveProbeMeasurement>,
  )
  const retry = ref(false)
  const sockets = new Map<LiveProbeHeartbeat, WebSocket>()
  const retryTimers = new Map<LiveProbeHeartbeat, ReturnType<typeof setTimeout>>()

  function save(): void {
    try {
      localStorage.setItem(LIVE_PROBE_STORAGE_KEY, JSON.stringify(log))
    } catch {
      // Private window or blocked storage: the log lasts as long as the page.
    }
  }

  function cancelRetry(heartbeat: LiveProbeHeartbeat): void {
    clearTimeout(retryTimers.get(heartbeat))
    retryTimers.delete(heartbeat)
    measurements[heartbeat].retryPending = false
  }

  function fail(heartbeat: LiveProbeHeartbeat, connection: LiveProbeConnection, error: string): void {
    connection.error = error
    connection.closedAt = now()
    measurements[heartbeat].state = 'failed'
    save()
  }

  // Oldest first, but never a connection that is still running.
  function trim(): void {
    const tracked = LIVE_PROBE_HEARTBEATS.map((heartbeat) => measurements[heartbeat].connection)
    let excess = log.connections.length - LIVE_PROBE_MAX_CONNECTIONS
    log.connections = log.connections.filter(
      (connection) =>
        (connection.closedAt === null && tracked.includes(connection)) || excess-- <= 0,
    )
  }

  async function start(heartbeat: LiveProbeHeartbeat, attempt: 1 | 2 = 1): Promise<void> {
    const measurement = measurements[heartbeat]
    if (['connecting', 'connected', 'stopping'].includes(measurement.state)) return
    cancelRetry(heartbeat)

    log.connections.push({
      heartbeat,
      attempt,
      startedAt: now(),
      openedAt: null,
      readyAt: null,
      closedAt: null,
      durationMs: null,
      code: null,
      reason: null,
      wasClean: null,
      stoppedByPage: false,
      error: null,
    })
    trim()
    // Read back from the log: only the reactive copy updates the page.
    const connection = log.connections[log.connections.length - 1]
    measurement.connection = connection
    measurement.state = 'connecting'
    save()

    let token: string | undefined
    try {
      token = await getToken()
    } catch {
      // Reported below, unless the measurement was stopped in the meantime.
    }
    // Stopped while the token was on its way.
    if (connection.closedAt !== null) return
    if (token === undefined) {
      fail(heartbeat, connection, 'Geen geldig token, log opnieuw in')
      return
    }

    let socket: WebSocket
    try {
      const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      socket = new WebSocket(`${scheme}//${window.location.host}/api/v1/live`)
    } catch (err) {
      fail(heartbeat, connection, `De browser weigerde de verbinding (${(err as Error).name})`)
      return
    }
    // Chromium does not throw for a socket the Content-Security-Policy blocks:
    // it hands back one that is already closed, and never fires close on it.
    if (socket.readyState === WebSocket.CLOSED) {
      fail(heartbeat, connection, 'De browser weigerde de verbinding')
      return
    }
    sockets.set(heartbeat, socket)

    socket.onopen = () => {
      connection.openedAt = now()
      socket.send(JSON.stringify({ type: 'auth', token, heartbeat }))
      save()
    }
    socket.onmessage = (event) => {
      if (!isReady(event.data)) return
      connection.readyAt = now()
      measurement.state = 'connected'
      save()
    }
    socket.onclose = (event) => {
      sockets.delete(heartbeat)
      const closedAt = new Date()
      connection.closedAt = closedAt.toISOString()
      connection.code = event.code
      connection.reason = event.reason
      connection.wasClean = event.wasClean
      const ending = liveProbeEnding(connection)
      // After a stop that got no answer nobody knows when the path died, so
      // the time until the stop is not a measurement.
      connection.durationMs =
        connection.openedAt === null || ending === 'lost'
          ? null
          : closedAt.getTime() - Date.parse(connection.openedAt)
      measurement.state = ending
      // One retry and no loop: the second attempt is never retried. Only for
      // a connection that fell away, not for one that was stopped or that
      // reached the maximum lifetime.
      if (retry.value && attempt === 1 && (ending === 'closed' || ending === 'failed')) {
        measurement.retryPending = true
        retryTimers.set(
          heartbeat,
          setTimeout(() => void start(heartbeat, 2), LIVE_PROBE_RETRY_DELAY_MS),
        )
      }
      save()
    }
  }

  function stop(heartbeat: LiveProbeHeartbeat): void {
    cancelRetry(heartbeat)
    const measurement = measurements[heartbeat]
    const { connection } = measurement
    if (!connection || connection.closedAt !== null) return
    connection.stoppedByPage = true
    const socket = sockets.get(heartbeat)
    if (socket) {
      // Until the close comes back. On a dead path that takes as long as the
      // browser is willing to wait for it.
      measurement.state = 'stopping'
      socket.close(1000, 'Gestopt op de statuspagina')
      save()
      return
    }
    // The token has not arrived yet, so there is no socket to close.
    connection.closedAt = now()
    measurement.state = 'stopped'
    save()
  }

  function clear(): void {
    const running = LIVE_PROBE_HEARTBEATS.map((heartbeat) => measurements[heartbeat].connection)
      .filter((connection) => connection?.closedAt === null)
    log.connections = log.connections.filter((connection) => running.includes(connection))
    log.cspViolations = []
    save()
  }

  function exportJson(): string {
    return JSON.stringify(
      { exportedAt: now(), page: window.location.origin, userAgent: navigator.userAgent, ...log },
      null,
      2,
    )
  }

  // A blocked socket only says that the browser refused it. This event is what
  // names the Content-Security-Policy as the reason.
  function onCspViolation(event: SecurityPolicyViolationEvent): void {
    if (event.effectiveDirective !== 'connect-src') return
    log.cspViolations.push({
      at: now(),
      directive: event.violatedDirective,
      blockedUri: event.blockedURI,
      policy: event.originalPolicy,
    })
    log.cspViolations.splice(0, log.cspViolations.length - LIVE_PROBE_MAX_CSP_VIOLATIONS)
    save()
  }

  onMounted(() => document.addEventListener('securitypolicyviolation', onCspViolation))
  onBeforeUnmount(() => {
    document.removeEventListener('securitypolicyviolation', onCspViolation)
    LIVE_PROBE_HEARTBEATS.forEach(stop)
  })

  return { log, measurements, retry, start, stop, clear, exportJson }
}
