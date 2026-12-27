/**
 * The live connection against the real @hocuspocus/provider. The other tests
 * hand the connection a stand-in, so only this file notices when the provider
 * stops taking an option by the name the connection uses. The socket is a
 * fake: the test plays the server in the wire format.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { watch } from 'vue'
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { Doc } from 'yjs'
import {
  AUTH_RETRY_DELAY_MS,
  RECONNECT_DELAY_MAX_MS,
  SLOW_RETRY_MIN_MS,
  createLiveConnection,
  type LiveConnection,
} from '../src/live/connection'
import { AUTH, MESSAGE, WireReader, message, varBytes, varString, varUint } from './helpers/hocuspocusWire'

vi.mock('../src/config', () => ({ getConfig: () => ({ liveEnabled: true }) }))

const ASSESSMENT_ID = '0B7E2C1A-5D3F-4E8A-9C6B-1F2A3B4C5D6E'
const DOCUMENT = ASSESSMENT_ID.toLowerCase()

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeSocket[] = []

  readyState = FakeSocket.CONNECTING
  binaryType = ''
  sent: Uint8Array[] = []

  constructor(public url: string, public protocols?: unknown) {
    super()
    FakeSocket.instances.push(this)
  }

  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data))
  }

  close(): void {
    if (this.readyState === FakeSocket.CLOSED) return
    this.readyState = FakeSocket.CLOSED
    this.dispatchEvent(Object.assign(new Event('close'), { code: 1000, reason: '' }))
  }

  open(): void {
    this.readyState = FakeSocket.OPEN
    this.dispatchEvent(new Event('open'))
  }

  receive(data: ArrayBuffer): void {
    this.dispatchEvent(new MessageEvent('message', { data }))
  }

  // What the client sent, as { type, reader positioned at the body }.
  messages(type: number): WireReader[] {
    const found: WireReader[] = []
    for (const bytes of this.sent) {
      const reader = new WireReader(bytes)
      if (reader.string() !== DOCUMENT) continue
      if (reader.uint() === type) found.push(reader)
    }
    return found
  }

  tokens(): string[] {
    return this.messages(MESSAGE.auth).map((reader) => {
      expect(reader.uint()).toBe(AUTH.token)
      return reader.string()
    })
  }
}

const authenticated = () =>
  message(DOCUMENT, MESSAGE.auth, [...varUint(AUTH.authenticated), ...varString('read-write')])
const denied = (reason: string) =>
  message(DOCUMENT, MESSAGE.auth, [...varUint(AUTH.permissionDenied), ...varString(reason)])
const stateless = (payload: unknown) =>
  message(DOCUMENT, MESSAGE.stateless, varString(JSON.stringify(payload)))

// The awareness update of one other tab, as the server relays it. With `as`,
// the update is for that client id and carries that clock.
function awarenessOf(state: Record<string, unknown>, as?: { clientId: number; clock: number }): ArrayBuffer {
  const doc = new Doc()
  if (as) doc.clientID = as.clientId
  const awareness = new Awareness(doc)
  // A new awareness has clock 0, and every state it is given raises it by one.
  for (let clock = 1; clock <= (as?.clock ?? 1); clock++) awareness.setLocalState(state)
  const update = encodeAwarenessUpdate(awareness, [doc.clientID])
  awareness.destroy()
  doc.destroy()
  return message(DOCUMENT, MESSAGE.awareness, varBytes(update))
}

let connection: LiveConnection
let token: ReturnType<typeof vi.fn<() => Promise<string>>>

async function connect(): Promise<FakeSocket> {
  connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
  await connection.connect()
  await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(1))
  return FakeSocket.instances[0]
}

async function connectAndLogIn(): Promise<FakeSocket> {
  const socket = await connect()
  socket.open()
  await vi.waitFor(() => expect(socket.tokens()).toHaveLength(1))
  socket.receive(authenticated())
  await vi.waitFor(() => expect(connection.state.value).toBe('connected'))
  return socket
}

beforeEach(() => {
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  token = vi.fn(async () => 'geheim-token-1')
})

afterEach(() => {
  connection.destroy()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the live connection with the real provider', () => {
  it('opens one socket to the live endpoint, with no token in the address', async () => {
    const socket = await connect()

    expect(socket.url).toBe(`ws://${window.location.host}/api/v1/live`)
    expect(socket.protocols).toBeUndefined()
    expect(token).not.toHaveBeenCalled()
    expect(connection.state.value).toBe('connecting')
  })

  it('logs in with the token in the first message, for the assessment in lower case', async () => {
    const socket = await connect()
    socket.open()
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThan(0))

    const first = new WireReader(socket.sent[0])
    expect(first.string()).toBe(DOCUMENT)
    expect(first.uint()).toBe(MESSAGE.auth)
    expect(first.uint()).toBe(AUTH.token)
    expect(first.string()).toBe('geheim-token-1')
  })

  it('counts as connected once the server accepts the login', async () => {
    await connectAndLogIn()
    expect(connection.state.value).toBe('connected')
  })

  it('learns who it is from the session signal and stays quiet on a heartbeat', async () => {
    const socket = await connectAndLogIn()
    const error = vi.spyOn(console, 'error')
    const changed = vi.fn()
    connection.onSignal('changed', changed)

    socket.receive(stateless({ type: 'session', userId: 'u-sam', role: 'editor' }))
    socket.receive(stateless({ type: 'heartbeat' }))
    socket.receive(stateless({ type: 'changed' }))

    expect(connection.session.value).toEqual({ userId: 'u-sam', role: 'editor', maxUpdateBytes: null })
    expect(changed).toHaveBeenCalledTimes(1)
    expect(error).not.toHaveBeenCalled()
    expect(connection.state.value).toBe('connected')
  })

  it('sends a signal of its own as a stateless message', async () => {
    const socket = await connectAndLogIn()

    connection.send({ type: 'write', n: 1, update: 'AAA=' })

    expect(socket.messages(MESSAGE.stateless).map((reader) => reader.string()))
      .toEqual(['{"type":"write","n":1,"update":"AAA="}'])
  })

  it('sends no presence before it has a position, then the position without a user', async () => {
    const socket = await connectAndLogIn()
    expect(socket.messages(MESSAGE.awareness).every((reader) => !awarenessStates(reader).some(Boolean)))
      .toBe(true)
    const before = socket.messages(MESSAGE.awareness).length

    connection.setPosition({ namespace: 'dpia', section: '2', field: '2.1.3[0]' })

    const sent = socket.messages(MESSAGE.awareness)
    expect(sent).toHaveLength(before + 1)
    expect(awarenessStates(sent[sent.length - 1])).toEqual([
      { namespace: 'dpia', section: '2', field: '2.1.3[0]' },
    ])
  })

  it('hears where a colleague is, with the user the server added', async () => {
    const socket = await connectAndLogIn()

    socket.receive(awarenessOf({
      namespace: 'dpia', section: '2', field: null, user: { id: 'u-noor', name: 'Noor de Vries' },
    }))

    expect(connection.peerStates.value).toContainEqual(expect.objectContaining({
      namespace: 'dpia', section: '2', field: null, user: { id: 'u-noor', name: 'Noor de Vries' },
    }))
  })

  it('logs in again with a fresh token when the server calls the login unauthenticated', async () => {
    const socket = await connectAndLogIn()
    token.mockResolvedValue('geheim-token-2')
    vi.useFakeTimers()

    socket.receive(denied('unauthenticated'))
    expect(connection.state.value).toBe('connecting')
    expect(socket.tokens()).toEqual(['geheim-token-1'])
    await vi.advanceTimersByTimeAsync(AUTH_RETRY_DELAY_MS)
    vi.useRealTimers()

    await vi.waitFor(() => expect(socket.tokens()).toEqual(['geheim-token-1', 'geheim-token-2']))
    expect(FakeSocket.instances).toHaveLength(1)
    socket.receive(authenticated())
    expect(connection.state.value).toBe('connected')
  })

  it('closes the socket and opens no new one when the server says forbidden', async () => {
    const socket = await connectAndLogIn()
    vi.useFakeTimers()

    socket.receive(denied('forbidden'))

    expect(connection.state.value).toBe('refused')
    expect(socket.readyState).toBe(FakeSocket.CLOSED)
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(FakeSocket.instances).toHaveLength(1)
    expect(socket.tokens()).toEqual(['geheim-token-1'])
  })

  it('opens a new socket after forbidden once it is asked to, and logs in on it', async () => {
    const first = await connectAndLogIn()
    connection.setPosition({ namespace: 'dpia', section: '2', field: null })
    const [firstId] = first.messages(MESSAGE.awareness).flatMap(ownIds)
    first.receive(denied('forbidden'))
    expect(connection.state.value).toBe('refused')

    connection.retryAfterForbidden()

    expect(connection.state.value).toBe('connecting')
    await vi.waitFor(() => expect(FakeSocket.instances).toHaveLength(2))
    const second = FakeSocket.instances[1]
    second.open()
    await vi.waitFor(() => expect(second.tokens()).toHaveLength(1))
    second.receive(authenticated())
    expect(connection.state.value).toBe('connected')
    const ids = second.messages(MESSAGE.awareness).flatMap(ownIds)
    expect(ids.length).toBeGreaterThan(0)
    expect(ids).not.toContain(firstId)
  })

  it('does not log in at all when no token can be had, and stops after a few tries', async () => {
    token.mockRejectedValue(new Error('Sessie verlopen'))
    vi.useFakeTimers()
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const socket = FakeSocket.instances[0]
    socket.open()

    await vi.advanceTimersByTimeAsync(10 * AUTH_RETRY_DELAY_MS)

    expect(token).toHaveBeenCalledTimes(3)
    expect(socket.tokens()).toEqual([])
    expect(connection.state.value).toBe('refused')
    expect(socket.readyState).toBe(FakeSocket.CLOSED)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('opens a new socket a minute after the logins were used up, and logs in on it', async () => {
    vi.useFakeTimers()
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const first = FakeSocket.instances[0]
    first.open()
    await vi.advanceTimersByTimeAsync(0)
    for (let attempt = 0; attempt < 3; attempt++) {
      first.receive(denied('unauthenticated'))
      await vi.advanceTimersByTimeAsync(AUTH_RETRY_DELAY_MS)
    }
    expect(connection.state.value).toBe('refused')
    expect(first.readyState).toBe(FakeSocket.CLOSED)

    await vi.advanceTimersByTimeAsync(SLOW_RETRY_MIN_MS - AUTH_RETRY_DELAY_MS - 1)
    expect(FakeSocket.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(FakeSocket.instances).toHaveLength(2)
    expect(connection.state.value).toBe('connecting')
    const second = FakeSocket.instances[1]
    second.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(second.tokens()).toEqual(['geheim-token-1'])
    second.receive(authenticated())
    expect(connection.state.value).toBe('connected')
  })

  it('logs in once on the new socket when the old one dropped while a retry was waiting', async () => {
    vi.useFakeTimers()
    // The shortest reconnect delay, so the new socket is open before the retry would have run.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const first = FakeSocket.instances[0]
    first.open()
    await vi.advanceTimersByTimeAsync(0)
    first.receive(denied('unauthenticated'))

    first.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeSocket.instances).toHaveLength(2)
    const second = FakeSocket.instances[1]
    second.open()
    await vi.advanceTimersByTimeAsync(AUTH_RETRY_DELAY_MS)

    expect(second.tokens()).toEqual(['geheim-token-1'])
  })

  it('comes back by itself after the socket dropped', async () => {
    vi.useFakeTimers()
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const first = FakeSocket.instances[0]
    first.open()
    await vi.advanceTimersByTimeAsync(0)
    first.receive(authenticated())
    expect(connection.state.value).toBe('connected')

    first.close()
    expect(connection.state.value).toBe('disconnected')
    expect(connection.peerStates.value).toEqual([])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(FakeSocket.instances).toHaveLength(2)
    const second = FakeSocket.instances[1]
    second.open()
    await vi.advanceTimersByTimeAsync(0)
    expect(second.tokens()).toEqual(['geheim-token-1'])
    second.receive(authenticated())
    expect(connection.state.value).toBe('connected')
  })

  // What the server does with the database down: it takes the socket and
  // closes it at the login.
  it('opens the next socket later and later while every socket is closed at its login', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const openedAt: number[] = []

    for (let second = 0; second < 120; second++) {
      const socket = FakeSocket.instances.at(-1)!
      if (socket.readyState === FakeSocket.CONNECTING) {
        openedAt.push(second)
        socket.open()
        await vi.advanceTimersByTimeAsync(0)
        socket.close()
      }
      await vi.advanceTimersByTimeAsync(1000)
    }

    // 3 s is what this tab drew, and 24 s is eight times that.
    expect(openedAt).toEqual([0, 3, 9, 21, 45, 69, 93, 117])
  })

  // The server asks for a newer token before the one it has runs out, and
  // answers nothing to the one it gets.
  it('stays connected when the token cannot be had once on a socket that is logged in', async () => {
    const socket = await connectAndLogIn()
    vi.useFakeTimers()
    token.mockRejectedValueOnce(new Error('even geen netwerk')).mockResolvedValue('geheim-token-2')

    socket.receive(message(DOCUMENT, MESSAGE.auth, varUint(AUTH.token)))
    await vi.advanceTimersByTimeAsync(0)
    expect(connection.state.value).toBe('connected')
    expect(socket.tokens()).toEqual(['geheim-token-1'])

    await vi.advanceTimersByTimeAsync(AUTH_RETRY_DELAY_MS)
    expect(socket.tokens()).toEqual(['geheim-token-1', 'geheim-token-2'])
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(connection.state.value).toBe('connected')
    expect(FakeSocket.instances).toHaveLength(1)
    expect(token).toHaveBeenCalledTimes(3)
  })

  // The provider reports a token it could not get also when its socket closed
  // in the meantime, and a login on a socket that is closed does nothing.
  it('comes back when the token fails after the socket it was for dropped', async () => {
    const socket = await connectAndLogIn()
    vi.useFakeTimers()
    let fail!: (error: Error) => void
    token.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    socket.receive(message(DOCUMENT, MESSAGE.auth, varUint(AUTH.token)))
    await vi.advanceTimersByTimeAsync(0)

    socket.close()
    fail(new Error('even geen netwerk'))
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MAX_MS)

    expect(FakeSocket.instances).toHaveLength(2)
    const second = FakeSocket.instances[1]
    second.open()
    await vi.advanceTimersByTimeAsync(0)
    second.receive(authenticated())
    expect(connection.state.value).toBe('connected')
    expect(second.tokens()).toEqual(['geheim-token-1'])
  })

  it('comes back when the socket drops while the token of its first login is on its way', async () => {
    vi.useFakeTimers()
    let fail!: (error: Error) => void
    token.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const first = FakeSocket.instances[0]
    first.open()
    await vi.advanceTimersByTimeAsync(0)

    first.close()
    fail(new Error('even geen netwerk'))
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MAX_MS)

    expect(FakeSocket.instances).toHaveLength(2)
    const second = FakeSocket.instances[1]
    second.open()
    await vi.advanceTimersByTimeAsync(0)
    second.receive(authenticated())
    expect(connection.state.value).toBe('connected')
  })

  // A Yjs client id is public, and on the server the first tab that uses one
  // keeps it for as long as the document is loaded.
  it('publishes under another client id on every socket, and never under one it used before', async () => {
    vi.useFakeTimers()
    // The shortest wait: it doubles with every socket that goes this soon.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    connection.setPosition({ namespace: 'dpia', section: '3', field: null })
    const ids: number[][] = []

    for (let socket = 0; socket < 4; socket++) {
      const current = FakeSocket.instances[socket]
      current.open()
      await vi.advanceTimersByTimeAsync(0)
      // The last one closes before the server answered its login.
      if (socket < 3) current.receive(authenticated())
      connection.setPosition({ namespace: 'dpia', section: '3', field: `3.${socket}` })
      ids.push([...new Set(current.messages(MESSAGE.awareness).flatMap(ownIds))])
      current.close()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(FakeSocket.instances).toHaveLength(socket + 2)
    }
    const last = FakeSocket.instances[4]
    last.open()
    await vi.advanceTimersByTimeAsync(0)
    ids.push([...new Set(last.messages(MESSAGE.awareness).flatMap(ownIds))])

    expect(ids.map((ofSocket) => ofSocket.length)).toEqual([1, 1, 1, 1, 1])
    expect(new Set(ids.flat()).size).toBe(5)
    expect(awarenessStates(last.messages(MESSAGE.awareness)[0])).toEqual([
      { namespace: 'dpia', section: '3', field: '3.3' },
    ])
  })

  // An awareness keeps the clock of every state it saw, and ignores a state
  // that comes back with the clock it had.
  it('sees a colleague who did not move again right after a reconnect', async () => {
    vi.useFakeTimers()
    const noor = { namespace: 'dpia', section: '2', field: null, user: { id: 'u-noor', name: 'Noor de Vries' } }
    const noorAsRelayed = new Uint8Array(awarenessOf(noor))
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const first = FakeSocket.instances[0]
    first.open()
    await vi.advanceTimersByTimeAsync(0)
    first.receive(authenticated())
    first.receive(noorAsRelayed.slice().buffer)
    expect(connection.peerStates.value).toContainEqual(expect.objectContaining(noor))

    first.close()
    expect(connection.peerStates.value).not.toContainEqual(expect.objectContaining(noor))
    await vi.advanceTimersByTimeAsync(10_000)
    const second = FakeSocket.instances[1]
    second.open()
    await vi.advanceTimersByTimeAsync(0)
    second.receive(authenticated())
    second.receive(noorAsRelayed.slice().buffer)

    expect(connection.peerStates.value).toContainEqual(expect.objectContaining(noor))
  })

  it('keeps the same provider, and its backoff, for a socket that never opened', async () => {
    vi.useFakeTimers()
    const removeListener = vi.spyOn(window, 'removeEventListener')
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)

    FakeSocket.instances[0].close()
    expect(connection.state.value).toBe('disconnected')
    await vi.advanceTimersByTimeAsync(60_000)

    expect(FakeSocket.instances.length).toBeGreaterThan(1)
    expect(removeListener).not.toHaveBeenCalledWith('pagehide', expect.any(Function))
  })

  it('does not let a state of another tab under its own client id replace what it shows or sends', async () => {
    vi.useFakeTimers()
    const place = { namespace: 'dpia', section: '3', field: '3.1' }
    const noor = { namespace: 'dpia', section: '2', field: null, user: { id: 'u-noor', name: 'Noor de Vries' } }
    const ali = { namespace: 'dpia', section: '9', field: null, user: { id: 'u-ali', name: 'Ali Yılmaz' } }
    const shown: unknown[] = []
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    watch(connection.peerStates, (states) => shown.push(...states), { flush: 'sync' })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const first = FakeSocket.instances[0]
    first.open()
    await vi.advanceTimersByTimeAsync(0)
    first.receive(authenticated())
    connection.setPosition(place)
    first.receive(awarenessOf(noor))
    const [ownId] = first.messages(MESSAGE.awareness).flatMap(ownIds)
    const before = first.messages(MESSAGE.awareness).length

    first.receive(awarenessOf(ali, { clientId: ownId, clock: 40 }))

    // Its own place went out once more, and it left the socket: on the server
    // the id is the other tab's, so nothing it says under it arrives.
    const answer = first.messages(MESSAGE.awareness).slice(before).flatMap(awarenessEntries)
    expect(answer).toEqual([{ clientId: ownId, clock: 41, state: place }])
    expect(first.readyState).toBe(FakeSocket.CLOSED)
    expect(connection.state.value).toBe('disconnected')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(FakeSocket.instances).toHaveLength(2)
    const second = FakeSocket.instances[1]
    second.open()
    await vi.advanceTimersByTimeAsync(0)
    second.receive(authenticated())

    const again = second.messages(MESSAGE.awareness).flatMap(awarenessEntries)
    expect(again.length).toBeGreaterThan(0)
    expect(again.every(({ state }) => JSON.stringify(state) === JSON.stringify(place))).toBe(true)
    expect(again.map(({ clientId }) => clientId)).not.toContain(ownId)
    expect(connection.state.value).toBe('connected')
    expect(shown).toContainEqual(expect.objectContaining({ user: noor.user }))
    expect(shown).not.toContainEqual(expect.objectContaining({ user: ali.user }))
  })

  it('leaves no socket, timer or page listener behind when the editor closes', async () => {
    vi.useFakeTimers()
    const removeListener = vi.spyOn(window, 'removeEventListener')
    connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: token })
    await connection.connect()
    await vi.advanceTimersByTimeAsync(0)
    const socket = FakeSocket.instances[0]
    socket.open()
    await vi.advanceTimersByTimeAsync(0)
    socket.receive(authenticated())
    connection.setPosition({ namespace: 'dpia', section: '2', field: null })
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    connection.destroy()

    expect(socket.readyState).toBe(FakeSocket.CLOSED)
    expect(vi.getTimerCount()).toBe(0)
    expect(removeListener).toHaveBeenCalledWith('pagehide', expect.any(Function))
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(FakeSocket.instances).toHaveLength(1)
    expect(connection.state.value).toBe('off')
  })
})

// An awareness message: a count, then per client its id, a clock and the
// state as JSON (null for a client that left).
function awarenessEntries(reader: WireReader): Array<{ clientId: number; clock: number; state: unknown }> {
  const update = new WireReader(reader.bytesOf())
  const entries: Array<{ clientId: number; clock: number; state: unknown }> = []
  for (let remaining = update.uint(); remaining > 0; remaining--) {
    entries.push({ clientId: update.uint(), clock: update.uint(), state: JSON.parse(update.string()) })
  }
  return entries
}

const awarenessStates = (reader: WireReader): unknown[] => awarenessEntries(reader).map(({ state }) => state)

// The client ids this tab sent a state with a place in it under.
const ownIds = (reader: WireReader): number[] =>
  awarenessEntries(reader).filter(({ state }) => state !== null).map(({ clientId }) => clientId)
