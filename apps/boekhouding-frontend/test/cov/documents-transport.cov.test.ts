import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTransport, isRefusal, REQUEST_LIMIT_MS } from '../../src/documents/transport'
import { fromBase64, toBase64 } from '../../src/documents/base64'

const auth = vi.hoisted(() => ({
  getToken: vi.fn(),
  sessionExpired: { value: false },
  SessionExpiredError: class extends Error {},
}))
vi.mock('../../src/composables/useAuth', () => ({
  useAuth: () => auth,
  SessionExpiredError: auth.SessionExpiredError,
}))

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  auth.getToken.mockReset().mockResolvedValue('token')
  auth.sessionExpired.value = false
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const PROBLEM = 'application/problem+json; charset=utf-8'
const answer = (status: number, body?: unknown, headers: Record<string, string> = {}) =>
  fetchMock.mockResolvedValue(new Response(
    body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
    { status, headers: { 'Content-Type': PROBLEM, ...headers } },
  ))

const transport = createTransport('a1')
const vector = Uint8Array.of(1, 2, 3)
const position = { lineage: 'l:1', layout: 1, seq: 7, vector }
const update = Uint8Array.of(9, 8)
const pull = () => transport.exchange(position)
const write = () => transport.exchange({ ...position, update })
const row = { requestId: '9d0e…', group: '6.1.1', parent: 3 }
const addRow = () => transport.addRow(position, row)
const change = { lineage: 'l:1', seq: 8, revision: 12, update: toBase64(update), nextAfterMs: 750 }

describe('what goes out', () => {
  it('opens the document of the assessment', async () => {
    answer(200, { lineage: 'l:1', seq: 7, revision: 3, layout: 1, state: toBase64(update) })

    expect(await transport.open()).toEqual({
      status: 'ok', lineage: 'l:1', seq: 7, revision: 3, layout: 1, state: update,
    })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/assessments/a1/document')
  })

  it('pulls without an update and writes with one, in base64', async () => {
    answer(204)
    await pull()
    await write()

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init!.body as string))
    expect(bodies).toEqual([
      { lineage: 'l:1', layout: 1, seq: 7, vector: toBase64(vector) },
      { lineage: 'l:1', layout: 1, seq: 7, vector: toBase64(vector), update: toBase64(update) },
    ])
    expect(fromBase64(bodies[1].update)).toEqual(update)
  })

  it.each([true, false])('gives keepalive %s along with a last request', async (keepalive) => {
    answer(204)
    await transport.exchange({ ...position, update }, { keepalive })

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ keepalive })
  })

  it('asks for a row', async () => {
    answer(200, { ...change, index: 14 })

    expect(await addRow()).toEqual({
      status: 'ok', lineage: 'l:1', seq: 8, revision: 12, update, nextAfterMs: 750, index: 14,
    })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/assessments/a1/document/rows')
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({
      lineage: 'l:1', layout: 1, seq: 7, vector: toBase64(vector), ...row,
    })
  })
})

describe('an answer that the server fills in', () => {
  const wanted = { address: '6.1.1[3]/6.1.1.2', value: 'Een begin' }

  it('is asked for with the question and the value', async () => {
    answer(200, { ...change, filled: true })
    expect(await transport.fill(position, wanted)).toEqual({
      status: 'ok', lineage: 'l:1', seq: 8, revision: 12, update, nextAfterMs: 750, filled: true,
    })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/assessments/a1/document/_fill')
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({
      lineage: 'l:1', layout: 1, seq: 7, vector: toBase64(vector), ...wanted,
    })
  })

  it.each([false, undefined, 'yes'])('is not there with "filled" as %j', async (filled) => {
    answer(200, { ...change, filled })
    expect(await transport.fill(position, wanted)).toMatchObject({ status: 'ok', filled: false })
  })
})

describe('what the answers mean', () => {
  it('takes a change with all that goes with it, and leaves out what it does not know', async () => {
    answer(200, { ...change, dropped: ['2.1[3]/2.1.2'], unavailable: true, later: 1 })
    expect(await write()).toEqual({
      status: 'ok', lineage: 'l:1', seq: 8, revision: 12, update, nextAfterMs: 750, dropped: ['2.1[3]/2.1.2'], unavailable: true,
    })

    answer(200, { lineage: 'l:1', seq: 8, revision: 'one', update: '', nextAfterMs: 'soon', dropped: [3], unavailable: 'no' })
    expect(await write()).toEqual({ status: 'ok', lineage: 'l:1', seq: 8, update: new Uint8Array() })
  })

  it('has no index for a row that did not come', async () => {
    answer(200, change)
    expect(await addRow()).toEqual({ status: 'ok', lineage: 'l:1', seq: 8, revision: 12, update, nextAfterMs: 750 })
  })

  it('takes a 204 as no news', async () => {
    answer(204)
    expect(await pull()).toEqual({ status: 'current' })
  })

  it.each(['lineage', 'reload', 'document-unavailable', 'ahead', 'client-id', 'update-refused', 'too-large'])(
    'passes on the reason %s', async (reason) => {
      answer(409, { status: 409, reason })
      expect(await write()).toEqual({ status: 'refused', problem: reason })
    })

  it.each([
    [400, 'update-refused'],
    [422, 'update-refused'],
    [403, 'forbidden'],
    [404, 'forbidden'],
    [413, 'too-large'],
  ])('reads a %s without a reason as %s', async (status, problem) => {
    answer(status, { status, reason: 'something new' })
    expect(await write()).toEqual({ status: 'refused', problem })

    answer(status, '<html>', { 'Content-Type': PROBLEM })
    expect(await write()).toEqual({ status: 'refused', problem })
  })

  // A server of an older release, or one with the documents switched off.
  it.each(['application/json; charset=utf-8', 'text/html'])('reads a 404 in %s as no document', async (type) => {
    answer(404, { message: 'Route not found' }, { 'Content-Type': type })

    expect(await write()).toEqual({ status: 'refused', problem: 'document-unavailable' })
    expect(await transport.open()).toEqual({ status: 'refused', problem: 'document-unavailable' })
  })

  it('reads a 404 without a type as no document', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }))
    expect(await write()).toEqual({ status: 'refused', problem: 'document-unavailable' })
  })

  it('waits as long as the server asks', async () => {
    answer(429, {}, { 'Retry-After': '12' })
    expect(await write()).toEqual({ status: 'busy', afterMs: 12_000 })
    expect(await transport.open()).toEqual({ status: 'busy', afterMs: 12_000 })

    answer(503, '<html>', { 'Retry-After': '3' })
    expect(await pull()).toEqual({ status: 'busy', afterMs: 3000 })

    answer(429, {})
    expect(await write()).toEqual({ status: 'busy', afterMs: NaN })
  })

  it.each([500, 502, 503, 409])('has no answer in a %s without a reason', async (status) => {
    answer(status, {})
    await expect(write()).rejects.toThrow(String(status))
  })

  it('stops when the session is over', async () => {
    answer(401)
    expect(await write()).toEqual({ status: 'refused', problem: 'session' })
    expect(auth.sessionExpired.value).toBe(true)

    auth.getToken.mockRejectedValue(new auth.SessionExpiredError())
    expect(await transport.open()).toEqual({ status: 'refused', problem: 'session' })
  })

  it.each(['reload', 'document-unavailable', 'forbidden'])('does not open because of %s', async (reason) => {
    answer(409, { reason })
    expect(await transport.open()).toEqual({ status: 'refused', problem: reason })
  })

  it('has no answer to an open in any other refusal', async () => {
    answer(422, { reason: 'too-large' })
    await expect(transport.open()).rejects.toThrow('did not open')
    answer(204)
    await expect(transport.open()).rejects.toThrow('did not open')
    await expect(addRow()).rejects.toThrow('no document')
  })

  it('has no answer in what it cannot read', async () => {
    for (const body of ['<html>', 'null', '{}', { ...change, seq: -1 }, { ...change, update: 'geen base64!' }]) {
      answer(200, body)
      await expect(write()).rejects.toThrow()
    }
    answer(200, { lineage: 'l:1', seq: 1, layout: 1 })
    await expect(transport.open()).rejects.toThrow('not a document')
  })

  it('has no answer without a connection', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(write()).rejects.toThrow('Failed to fetch')
  })
})

describe('the time limit', () => {
  beforeEach(() => { vi.useFakeTimers() })

  it('gives a request up and ends it', async () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    const outcome = vi.fn()
    write().catch(outcome)

    await vi.advanceTimersByTimeAsync(REQUEST_LIMIT_MS - 1)
    expect(outcome).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    expect(outcome).toHaveBeenCalledWith(new Error('No answer within the time limit'))
    expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(true)
  })

  it('also counts the wait for a token, and an answer that stops halfway', async () => {
    auth.getToken.mockReturnValueOnce(new Promise(() => {}))
    const outcome = vi.fn()
    write().catch(outcome)
    fetchMock.mockResolvedValue(new Response(new ReadableStream(), { status: 200 }))
    pull().catch(outcome)

    await vi.advanceTimersByTimeAsync(REQUEST_LIMIT_MS)

    expect(outcome).toHaveBeenCalledTimes(2)
  })

  it('leaves no timer behind', async () => {
    answer(204)
    await pull()
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('knows the words of the server', () => {
  expect(['lineage', 'session', 'nonsense', undefined].map(isRefusal)).toEqual([true, true, false, false])
})
