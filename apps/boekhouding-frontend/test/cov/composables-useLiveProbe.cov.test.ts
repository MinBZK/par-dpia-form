/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import {
  LIVE_PROBE_HEARTBEATS,
  LIVE_PROBE_LIFETIME_REASON,
  LIVE_PROBE_MAX_CONNECTIONS,
  LIVE_PROBE_MAX_CSP_VIOLATIONS,
  LIVE_PROBE_RETRY_DELAY_MS,
  useLiveProbe,
  type LiveProbeConnection,
} from '../../src/composables/useLiveProbe'
import { LIVE_PROBE_STORAGE_KEY, UI_STORAGE_PREFIX } from '../../src/storageKeys'

const TOKEN = 'header.payload.signature'
const T0 = Date.parse('2026-12-23T12:00:00.000Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

class FakeSocket {
  static readonly CLOSED = 3
  static instances: FakeSocket[] = []
  static failWith: Error | null = null
  static bornClosed = false

  readyState = FakeSocket.bornClosed ? FakeSocket.CLOSED : 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  sent: string[] = []
  closed: Array<[number, string]> = []

  constructor(public url: string) {
    if (FakeSocket.failWith) throw FakeSocket.failWith
    FakeSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(code: number, reason: string): void {
    this.closed.push([code, reason])
  }

  ready(): void {
    this.onmessage!({ data: JSON.stringify({ type: 'ready', heartbeat: 25 }) })
  }

  drop(code = 1006, reason = '', wasClean = false): void {
    this.onclose!({ code, reason, wasClean })
  }
}

let getToken: ReturnType<typeof vi.fn<() => Promise<string>>>
let probe: ReturnType<typeof useLiveProbe>
let wrapper: VueWrapper

function mountProbe(): void {
  wrapper = mount(
    defineComponent({
      setup() {
        probe = useLiveProbe(getToken)
        return () => null
      },
    }),
  )
}

// Under fake timers this is what lets the awaited token arrive.
const settle = () => vi.advanceTimersByTimeAsync(0)

async function startSocket(heartbeat: (typeof LIVE_PROBE_HEARTBEATS)[number] = 25): Promise<FakeSocket> {
  void probe.start(heartbeat)
  await settle()
  return FakeSocket.instances[FakeSocket.instances.length - 1]
}

function stored(): { connections: LiveProbeConnection[]; cspViolations: unknown[] } {
  return JSON.parse(localStorage.getItem(LIVE_PROBE_STORAGE_KEY)!)
}

function cspViolation(fields: Record<string, string>): void {
  document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), fields))
}

function finished(overrides: Partial<LiveProbeConnection> = {}): LiveProbeConnection {
  return {
    heartbeat: 25,
    attempt: 1,
    startedAt: at(-60_000),
    openedAt: at(-59_900),
    readyAt: at(-59_800),
    closedAt: at(-1_000),
    durationMs: 58_900,
    code: 1006,
    reason: '',
    wasClean: false,
    stoppedByPage: false,
    error: null,
    ...overrides,
  }
}

const originalLocation = Object.getOwnPropertyDescriptor(window, 'location')!

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  localStorage.clear()
  FakeSocket.instances = []
  FakeSocket.failWith = null
  FakeSocket.bornClosed = false
  vi.stubGlobal('WebSocket', FakeSocket)
  getToken = vi.fn<() => Promise<string>>().mockResolvedValue(TOKEN)
})

afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'location', originalLocation)
})

describe('useLiveProbe', () => {
  describe('before anything is started', () => {
    it('offers the four measurements, all idle, with an empty log', () => {
      mountProbe()

      expect(LIVE_PROBE_HEARTBEATS).toEqual([0, 20, 25, 60])
      for (const heartbeat of LIVE_PROBE_HEARTBEATS) {
        expect(probe.measurements[heartbeat]).toEqual({
          state: 'idle',
          retryPending: false,
          connection: null,
        })
      }
      expect(probe.log).toEqual({ connections: [], cspViolations: [] })
      expect(probe.retry.value).toBe(false)
      expect(FakeSocket.instances).toHaveLength(0)
    })
  })

  describe('a connection from start to close', () => {
    it('logs the attempt as soon as it starts, before the token is there', () => {
      mountProbe()

      void probe.start(25)

      expect(probe.measurements[25].state).toBe('connecting')
      expect(stored().connections).toEqual([
        {
          heartbeat: 25,
          attempt: 1,
          startedAt: at(0),
          openedAt: null,
          readyAt: null,
          closedAt: null,
          durationMs: null,
          code: null,
          reason: null,
          wasClean: null,
          stoppedByPage: false,
          error: null,
        },
      ])
      expect(FakeSocket.instances).toHaveLength(0)
    })

    it('opens ws: on the host of the page when the page is served over http', async () => {
      mountProbe()

      const socket = await startSocket()

      expect(window.location.protocol).toBe('http:')
      expect(socket.url).toBe(`ws://${window.location.host}/api/v1/live`)
    })

    it('opens wss: on the host of the page when the page is served over https', async () => {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: { protocol: 'https:', host: 'pr-12.example.test', origin: 'https://pr-12.example.test' },
      })
      mountProbe()

      const socket = await startSocket()

      expect(socket.url).toBe('wss://pr-12.example.test/api/v1/live')
    })

    it.each(LIVE_PROBE_HEARTBEATS)('logs in with the token and heartbeat %i once the socket is open', async (heartbeat) => {
      mountProbe()
      const socket = await startSocket(heartbeat)
      expect(socket.sent).toEqual([])

      vi.setSystemTime(T0 + 120)
      socket.onopen!()

      expect(socket.sent).toEqual([JSON.stringify({ type: 'auth', token: TOKEN, heartbeat })])
      expect(probe.measurements[heartbeat].state).toBe('connecting')
      expect(stored().connections[0]).toMatchObject({ heartbeat, openedAt: at(120), readyAt: null })
    })

    it('is connected once the server says ready', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()

      vi.setSystemTime(T0 + 250)
      socket.ready()

      expect(probe.measurements[25].state).toBe('connected')
      expect(probe.measurements[25].connection).toBe(probe.log.connections[0])
      expect(stored().connections[0]).toMatchObject({ openedAt: at(0), readyAt: at(250), closedAt: null })
    })

    it.each([
      ['not JSON', '{'],
      ['JSON null', 'null'],
      ['another type', JSON.stringify({ type: 'pong' })],
      ['binary data', new ArrayBuffer(4)],
    ])('ignores a message that is %s', async (_label, data) => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()

      socket.onmessage!({ data })

      expect(probe.measurements[25].state).toBe('connecting')
      expect(probe.log.connections[0].readyAt).toBeNull()
    })

    it('records when, how and after how long a connected socket closed', async () => {
      mountProbe()
      const socket = await startSocket()
      vi.setSystemTime(T0 + 100)
      socket.onopen!()
      socket.ready()

      vi.setSystemTime(T0 + 100 + 42_000)
      socket.drop(1012, 'De server wordt herstart', true)

      expect(probe.measurements[25]).toMatchObject({ state: 'closed', retryPending: false })
      expect(stored().connections[0]).toEqual({
        heartbeat: 25,
        attempt: 1,
        startedAt: at(0),
        openedAt: at(100),
        readyAt: at(100),
        closedAt: at(100 + 42_000),
        durationMs: 42_000,
        code: 1012,
        reason: 'De server wordt herstart',
        wasClean: true,
        stoppedByPage: false,
        error: null,
      })
    })

    it('counts the close at the maximum lifetime as completed, and never retries it', async () => {
      mountProbe()
      probe.retry.value = true
      const socket = await startSocket()
      vi.setSystemTime(T0 + 100)
      socket.onopen!()
      socket.ready()

      vi.setSystemTime(T0 + 100 + 7_200_000)
      socket.drop(1000, 'Maximale duur bereikt', true)
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(LIVE_PROBE_LIFETIME_REASON).toBe('Maximale duur bereikt')
      expect(probe.measurements[25]).toMatchObject({ state: 'completed', retryPending: false })
      expect(FakeSocket.instances).toHaveLength(1)
      expect(stored().connections[0]).toMatchObject({ durationMs: 7_200_000, code: 1000, wasClean: true })
    })

    it.each([
      [1000, ''],
      [1012, LIVE_PROBE_LIFETIME_REASON],
    ])('counts a close with %i and the reason "%s" as an ordinary close', async (code, reason) => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()

      socket.drop(code, reason, true)

      expect(probe.measurements[25].state).toBe('closed')
    })

    it('counts a socket that never opened as failed, without a duration', async () => {
      mountProbe()
      const socket = await startSocket()

      vi.setSystemTime(T0 + 40)
      socket.drop(1006, '', false)

      expect(probe.measurements[25].state).toBe('failed')
      expect(stored().connections[0]).toMatchObject({
        openedAt: null,
        closedAt: at(40),
        durationMs: null,
        code: 1006,
        reason: '',
        wasClean: false,
      })
    })

    it('counts a refused login as failed, with the time the socket was open', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()

      vi.setSystemTime(T0 + 35)
      socket.drop(4401, 'Ongeldig token', true)

      expect(probe.measurements[25].state).toBe('failed')
      expect(stored().connections[0]).toMatchObject({ durationMs: 35, code: 4401, reason: 'Ongeldig token' })
    })

    it('never writes the token to the log or the export', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()
      socket.drop()

      expect(localStorage.getItem(LIVE_PROBE_STORAGE_KEY)).not.toContain(TOKEN)
      expect(probe.exportJson()).not.toContain(TOKEN)
    })
  })

  describe('measurements side by side', () => {
    it('runs all four at once, each on its own socket', async () => {
      mountProbe()

      LIVE_PROBE_HEARTBEATS.forEach((heartbeat) => void probe.start(heartbeat))
      await settle()
      FakeSocket.instances.forEach((socket) => socket.onopen!())
      FakeSocket.instances[2].ready()
      FakeSocket.instances[0].drop()

      expect(FakeSocket.instances.map((socket) => JSON.parse(socket.sent[0]).heartbeat)).toEqual([0, 20, 25, 60])
      expect(LIVE_PROBE_HEARTBEATS.map((heartbeat) => probe.measurements[heartbeat].state)).toEqual([
        'failed',
        'connecting',
        'connected',
        'connecting',
      ])
    })

    it('does not start a measurement that is still connecting or connected', async () => {
      mountProbe()
      const socket = await startSocket()

      await startSocket()
      expect(FakeSocket.instances).toHaveLength(1)

      socket.onopen!()
      socket.ready()
      await startSocket()

      expect(FakeSocket.instances).toHaveLength(1)
      expect(probe.log.connections).toHaveLength(1)
    })

    it('starts a fresh connection after the previous one closed', async () => {
      mountProbe()
      const first = await startSocket()
      first.drop()

      const second = await startSocket()

      expect(second).not.toBe(first)
      expect(probe.log.connections.map((connection) => connection.attempt)).toEqual([1, 1])
      expect(probe.measurements[25].state).toBe('connecting')
      expect(probe.measurements[25].connection).toBe(probe.log.connections[1])
    })
  })

  describe('a start that cannot open a socket', () => {
    it('fails without a socket when there is no valid token', async () => {
      getToken.mockRejectedValue(new Error('Sessie verlopen'))
      mountProbe()

      vi.setSystemTime(T0 + 15)
      void probe.start(20)
      await settle()

      expect(FakeSocket.instances).toHaveLength(0)
      expect(probe.measurements[20].state).toBe('failed')
      expect(stored().connections[0]).toMatchObject({
        heartbeat: 20,
        error: 'Geen geldig token, log opnieuw in',
        closedAt: at(15),
        code: null,
      })
    })

    it('fails with the name of the error when the browser refuses to create the socket', async () => {
      FakeSocket.failWith = new DOMException('blocked', 'SecurityError')
      mountProbe()

      void probe.start(60)
      await settle()

      expect(probe.measurements[60].state).toBe('failed')
      expect(stored().connections[0]).toMatchObject({
        error: 'De browser weigerde de verbinding (SecurityError)',
        closedAt: at(0),
        openedAt: null,
      })
    })

    // What Chromium does when the Content-Security-Policy blocks the socket:
    // no exception, and no close event to wait for.
    it('fails at once when the browser hands back a socket that is already closed', async () => {
      FakeSocket.bornClosed = true
      mountProbe()

      vi.setSystemTime(T0 + 8)
      const socket = await startSocket(25)

      expect(probe.measurements[25].state).toBe('failed')
      expect(stored().connections[0]).toMatchObject({
        error: 'De browser weigerde de verbinding',
        closedAt: at(8),
        openedAt: null,
        code: null,
      })
      expect(socket.onclose).toBeNull()

      FakeSocket.bornClosed = false
      const next = await startSocket(25)

      expect(next).not.toBe(socket)
      expect(probe.measurements[25].state).toBe('connecting')
    })

    it('can be started again after a failure', async () => {
      getToken.mockRejectedValueOnce(new Error('Sessie verlopen'))
      mountProbe()
      void probe.start(25)
      await settle()

      const socket = await startSocket()

      expect(socket).toBeDefined()
      expect(probe.measurements[25].state).toBe('connecting')
    })
  })

  describe('stop', () => {
    it('closes the socket with 1000 and reports it as stopped, not as broken', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()

      vi.setSystemTime(T0 + 30_000)
      probe.stop(25)

      expect(socket.closed).toEqual([[1000, 'Gestopt op de statuspagina']])
      expect(probe.measurements[25].state).toBe('stopping')
      expect(stored().connections[0]).toMatchObject({ stoppedByPage: true, closedAt: null })

      vi.setSystemTime(T0 + 30_050)
      socket.drop(1000, 'Gestopt op de statuspagina', true)

      expect(probe.measurements[25].state).toBe('stopped')
      expect(stored().connections[0]).toMatchObject({
        stoppedByPage: true,
        code: 1000,
        wasClean: true,
        durationMs: 30_050,
      })
    })

    it('reports a stop the server never answered as a path that was already gone, without a duration', async () => {
      mountProbe()
      probe.retry.value = true
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()

      vi.setSystemTime(T0 + 75_000)
      probe.stop(25)
      expect(probe.measurements[25].state).toBe('stopping')

      // What a browser reports when its close handshake times out.
      vi.setSystemTime(T0 + 135_000)
      socket.drop(1006, '', false)
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(probe.measurements[25]).toMatchObject({ state: 'lost', retryPending: false })
      expect(FakeSocket.instances).toHaveLength(1)
      expect(stored().connections[0]).toMatchObject({
        openedAt: at(0),
        closedAt: at(135_000),
        durationMs: null,
        code: 1006,
        wasClean: false,
        stoppedByPage: true,
      })
    })

    it('reports a stop before the socket opened as stopped', async () => {
      mountProbe()
      const socket = await startSocket()

      probe.stop(25)
      socket.drop(1006, '', false)

      expect(probe.measurements[25].state).toBe('stopped')
      expect(stored().connections[0]).toMatchObject({ openedAt: null, durationMs: null, stoppedByPage: true })
    })

    it('does not start again while a stop is waiting for its answer', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()
      probe.stop(25)

      void probe.start(25)
      await settle()

      expect(FakeSocket.instances).toHaveLength(1)
      expect(probe.log.connections).toHaveLength(1)
      expect(probe.measurements[25].state).toBe('stopping')

      socket.drop(1000, '', true)
      expect(probe.measurements[25].state).toBe('stopped')
    })

    it('does not retry a connection the page stopped itself', async () => {
      mountProbe()
      probe.retry.value = true
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()

      probe.stop(25)
      socket.drop(1000, '', true)
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(probe.measurements[25]).toMatchObject({ state: 'stopped', retryPending: false })
      expect(FakeSocket.instances).toHaveLength(1)
    })

    it('opens no socket when stopped while the token is on its way', async () => {
      let deliver!: (token: string) => void
      getToken.mockReturnValue(new Promise((resolve) => { deliver = resolve }))
      mountProbe()
      void probe.start(25)

      vi.setSystemTime(T0 + 5)
      probe.stop(25)

      expect(probe.measurements[25].state).toBe('stopped')
      expect(stored().connections[0]).toMatchObject({ stoppedByPage: true, closedAt: at(5), code: null })

      deliver(TOKEN)
      await settle()

      expect(FakeSocket.instances).toHaveLength(0)
      expect(probe.measurements[25].state).toBe('stopped')
    })

    it('stays stopped when the token it was waiting for then fails', async () => {
      let refuse!: (reason: Error) => void
      getToken.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject }))
      mountProbe()
      void probe.start(25)

      vi.setSystemTime(T0 + 5)
      probe.stop(25)
      vi.setSystemTime(T0 + 9)
      refuse(new Error('Sessie verlopen'))
      await settle()

      expect(probe.measurements[25].state).toBe('stopped')
      expect(stored().connections[0]).toMatchObject({ stoppedByPage: true, closedAt: at(5), error: null })
    })

    it('forgets a socket once it closed, so a later stop cannot reach for it', async () => {
      mountProbe()
      const first = await startSocket()
      first.onopen!()
      first.ready()
      first.drop()

      let deliver!: (token: string) => void
      getToken.mockReturnValue(new Promise((resolve) => { deliver = resolve }))
      void probe.start(25)
      probe.stop(25)

      expect(first.closed).toEqual([])
      expect(probe.measurements[25].state).toBe('stopped')

      deliver(TOKEN)
      await settle()

      expect(FakeSocket.instances).toHaveLength(1)
      expect(probe.measurements[25].state).toBe('stopped')
    })

    it('does nothing for a measurement that never started', () => {
      mountProbe()

      probe.stop(0)

      expect(probe.measurements[0]).toEqual({ state: 'idle', retryPending: false, connection: null })
      expect(localStorage.getItem(LIVE_PROBE_STORAGE_KEY)).toBeNull()
    })

    it('leaves a connection that already closed as it was', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()
      socket.drop(1012, 'De server wordt herstart', true)

      probe.stop(25)

      expect(socket.closed).toEqual([])
      expect(probe.measurements[25].state).toBe('closed')
      expect(probe.log.connections[0].stoppedByPage).toBe(false)
    })
  })

  describe('the optional retry', () => {
    it('does not retry unless asked to', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.drop(1012, 'De server wordt herstart', true)

      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(probe.measurements[25].retryPending).toBe(false)
      expect(FakeSocket.instances).toHaveLength(1)
    })

    it('retries once after the delay and logs it as the second attempt', async () => {
      mountProbe()
      probe.retry.value = true
      const first = await startSocket()
      first.onopen!()
      first.ready()

      first.drop(1012, 'De server wordt herstart', true)

      expect(probe.measurements[25]).toMatchObject({ state: 'closed', retryPending: true })
      expect(stored().connections[0].closedAt).toBe(at(0))

      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS - 1)
      expect(FakeSocket.instances).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)

      expect(FakeSocket.instances).toHaveLength(2)
      expect(probe.measurements[25]).toMatchObject({ state: 'connecting', retryPending: false })
      expect(stored().connections[1]).toMatchObject({
        heartbeat: 25,
        attempt: 2,
        startedAt: at(LIVE_PROBE_RETRY_DELAY_MS),
      })
    })

    it('retries a connection that failed before it was ready', async () => {
      mountProbe()
      probe.retry.value = true
      const first = await startSocket()

      first.drop()

      expect(probe.measurements[25]).toMatchObject({ state: 'failed', retryPending: true })
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS)
      expect(FakeSocket.instances).toHaveLength(2)
    })

    it('never retries the second attempt, so there is no loop', async () => {
      mountProbe()
      probe.retry.value = true
      const first = await startSocket()
      first.drop()
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS)
      const second = FakeSocket.instances[1]

      second.drop()
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(probe.measurements[25]).toMatchObject({ state: 'failed', retryPending: false })
      expect(FakeSocket.instances).toHaveLength(2)
      expect(vi.getTimerCount()).toBe(0)
    })

    it('drops the pending retry when the measurement is stopped', async () => {
      mountProbe()
      probe.retry.value = true
      const first = await startSocket()
      first.onopen!()
      first.ready()
      first.drop()

      probe.stop(25)
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(probe.measurements[25]).toMatchObject({ state: 'closed', retryPending: false })
      expect(FakeSocket.instances).toHaveLength(1)
    })

    it('replaces the pending retry when the measurement is started by hand', async () => {
      mountProbe()
      probe.retry.value = true
      const first = await startSocket()
      first.drop()

      await startSocket()
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(FakeSocket.instances).toHaveLength(2)
      expect(probe.log.connections.map((connection) => connection.attempt)).toEqual([1, 1])
      expect(probe.measurements[25].retryPending).toBe(false)
    })
  })

  describe('the stored log', () => {
    it('picks up the log an earlier visit left behind', () => {
      const earlier = { connections: [finished()], cspViolations: [{ at: at(-5), directive: 'connect-src', blockedUri: 'wss://x' }] }
      localStorage.setItem(LIVE_PROBE_STORAGE_KEY, JSON.stringify(earlier))

      mountProbe()

      expect(probe.log).toEqual(earlier)
      expect(probe.measurements[25]).toEqual({ state: 'idle', retryPending: false, connection: null })
    })

    it.each([
      ['unreadable JSON', '{"connections": ['],
      ['JSON null', 'null'],
      ['a list', '[]'],
      ['connections that are no list', JSON.stringify({ connections: {}, cspViolations: [] })],
      ['violations that are no list', JSON.stringify({ connections: [] })],
    ])('starts with an empty log when storage holds %s', (_label, content) => {
      localStorage.setItem(LIVE_PROBE_STORAGE_KEY, content)

      mountProbe()

      expect(probe.log).toEqual({ connections: [], cspViolations: [] })
    })

    it('starts with an empty log when storage cannot be read', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('denied', 'SecurityError')
      })

      mountProbe()

      expect(probe.log).toEqual({ connections: [], cspViolations: [] })
    })

    it('keeps measuring when storage cannot be written', async () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError')
      })
      mountProbe()

      const socket = await startSocket()
      socket.onopen!()
      socket.ready()

      expect(probe.measurements[25].state).toBe('connected')
      expect(probe.log.connections).toHaveLength(1)
    })

    it(`keeps the last ${LIVE_PROBE_MAX_CONNECTIONS} connections`, async () => {
      const earlier = Array.from({ length: LIVE_PROBE_MAX_CONNECTIONS }, (_, index) =>
        finished({ startedAt: at(-100_000 + index) }),
      )
      localStorage.setItem(LIVE_PROBE_STORAGE_KEY, JSON.stringify({ connections: earlier, cspViolations: [] }))
      mountProbe()

      await startSocket(20)

      expect(stored().connections).toHaveLength(LIVE_PROBE_MAX_CONNECTIONS)
      expect(stored().connections[0].startedAt).toBe(at(-100_000 + 1))
      expect(stored().connections[LIVE_PROBE_MAX_CONNECTIONS - 1]).toMatchObject({ heartbeat: 20, startedAt: at(0) })
    })

    it('never drops a connection that is still running, however many newer ones follow', async () => {
      mountProbe()
      const silent = await startSocket(0)
      silent.onopen!()
      silent.ready()

      for (let round = 1; round <= LIVE_PROBE_MAX_CONNECTIONS + 5; round++) {
        vi.setSystemTime(T0 + round)
        const socket = await startSocket(20)
        socket.drop()
      }

      expect(stored().connections).toHaveLength(LIVE_PROBE_MAX_CONNECTIONS)
      expect(stored().connections[0]).toMatchObject({ heartbeat: 0, startedAt: at(0), closedAt: null })
      expect(stored().connections[1]).toMatchObject({ heartbeat: 20, startedAt: at(7) })

      vi.setSystemTime(T0 + 3_600_000)
      silent.drop(1006, '', false)

      expect(stored().connections[0]).toMatchObject({ heartbeat: 0, code: 1006, durationMs: 3_600_000 })
    })

    it('does drop a connection that was still running when the page was reloaded', async () => {
      const orphans = Array.from({ length: LIVE_PROBE_MAX_CONNECTIONS }, (_, index) =>
        finished({ startedAt: at(index), closedAt: null, durationMs: null, code: null, reason: null, wasClean: null }),
      )
      localStorage.setItem(LIVE_PROBE_STORAGE_KEY, JSON.stringify({ connections: orphans, cspViolations: [] }))
      mountProbe()

      vi.setSystemTime(T0 + 60_000)
      await startSocket(20)

      expect(stored().connections).toHaveLength(LIVE_PROBE_MAX_CONNECTIONS)
      expect(stored().connections[0].startedAt).toBe(at(1))
      expect(stored().connections.at(-1)).toMatchObject({ heartbeat: 20, startedAt: at(60_000) })
    })

    it('keeps the log under the prefix that logging out removes', () => {
      expect(LIVE_PROBE_STORAGE_KEY.startsWith(UI_STORAGE_PREFIX)).toBe(true)
    })

    it('clears everything except the connections that are still running', async () => {
      localStorage.setItem(
        LIVE_PROBE_STORAGE_KEY,
        JSON.stringify({
          connections: [finished(), finished({ closedAt: null, durationMs: null, code: null })],
          cspViolations: [{ at: at(-5), directive: 'connect-src', blockedUri: 'wss://x' }],
        }),
      )
      mountProbe()
      const done = await startSocket(20)
      done.drop()
      const open = await startSocket(25)
      open.onopen!()
      open.ready()
      void probe.start(60)

      probe.clear()

      expect(stored().cspViolations).toEqual([])
      expect(stored().connections.map((connection) => connection.heartbeat)).toEqual([25, 60])
      expect(probe.log.connections).toHaveLength(2)

      open.drop(1001, '', true)

      expect(stored().connections[0]).toMatchObject({ heartbeat: 25, code: 1001 })
    })

    it('exports the log as JSON with the page and the browser it was measured in', async () => {
      mountProbe()
      const socket = await startSocket()
      socket.onopen!()
      socket.ready()
      cspViolation({ effectiveDirective: 'connect-src', violatedDirective: 'connect-src', blockedURI: 'wss://x' })
      vi.setSystemTime(T0 + 9_000)

      const text = probe.exportJson()

      expect(text).toContain('\n  "connections": [')
      expect(JSON.parse(text)).toEqual({
        exportedAt: at(9_000),
        page: window.location.origin,
        userAgent: navigator.userAgent,
        connections: stored().connections,
        cspViolations: [{ at: at(0), directive: 'connect-src', blockedUri: 'wss://x' }],
      })
    })
  })

  describe('a block by the Content-Security-Policy', () => {
    it('logs a connect-src violation with what was blocked', () => {
      mountProbe()

      vi.setSystemTime(T0 + 3)
      // Chromium and WebKit name only the directive here. The sources it allows
      // are in originalPolicy.
      cspViolation({
        effectiveDirective: 'connect-src',
        violatedDirective: 'connect-src',
        blockedURI: 'wss://pr-12.example.test/api/v1/live',
        originalPolicy: "default-src 'self'; connect-src 'self' https://keycloak.example.test",
      })

      expect(probe.log.cspViolations).toEqual([
        {
          at: at(3),
          directive: 'connect-src',
          blockedUri: 'wss://pr-12.example.test/api/v1/live',
          policy: "default-src 'self'; connect-src 'self' https://keycloak.example.test",
        },
      ])
      expect(stored().cspViolations).toEqual(probe.log.cspViolations)
    })

    it('ignores a violation of another directive', () => {
      mountProbe()

      cspViolation({ effectiveDirective: 'img-src', violatedDirective: 'img-src', blockedURI: 'https://x/y.png' })

      expect(probe.log.cspViolations).toEqual([])
      expect(localStorage.getItem(LIVE_PROBE_STORAGE_KEY)).toBeNull()
    })

    it(`keeps the last ${LIVE_PROBE_MAX_CSP_VIOLATIONS} violations`, () => {
      mountProbe()

      for (let index = 0; index <= LIVE_PROBE_MAX_CSP_VIOLATIONS; index++) {
        cspViolation({ effectiveDirective: 'connect-src', violatedDirective: 'connect-src', blockedURI: `wss://x/${index}` })
      }

      expect(probe.log.cspViolations).toHaveLength(LIVE_PROBE_MAX_CSP_VIOLATIONS)
      expect(probe.log.cspViolations[0].blockedUri).toBe('wss://x/1')
    })

    it('stops listening when the page is left', () => {
      mountProbe()

      wrapper.unmount()
      cspViolation({ effectiveDirective: 'connect-src', violatedDirective: 'connect-src', blockedURI: 'wss://x' })

      expect(probe.log.cspViolations).toEqual([])
    })
  })

  describe('leaving the page', () => {
    it('closes every open socket and drops a pending retry', async () => {
      mountProbe()
      probe.retry.value = true
      const open = await startSocket(20)
      open.onopen!()
      open.ready()
      const connecting = await startSocket(25)
      const dropped = await startSocket(60)
      dropped.drop()

      wrapper.unmount()

      expect(open.closed).toEqual([[1000, 'Gestopt op de statuspagina']])
      expect(connecting.closed).toEqual([[1000, 'Gestopt op de statuspagina']])
      expect(vi.getTimerCount()).toBe(0)

      open.drop(1000, '', true)

      expect(stored().connections[0]).toMatchObject({ heartbeat: 20, stoppedByPage: true, code: 1000 })
    })
  })
})
