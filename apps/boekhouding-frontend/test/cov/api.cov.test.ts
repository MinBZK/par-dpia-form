/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockGetToken = vi.fn().mockResolvedValue('mock-token')
const mockSessionExpired = { value: false }

vi.mock('../../src/composables/useAuth', () => ({
  useAuth: () => ({
    getToken: mockGetToken,
    sessionExpired: mockSessionExpired,
  }),
  SessionExpiredError: class SessionExpiredError extends Error {
    constructor() {
      super('Sessie verlopen')
      this.name = 'SessionExpiredError'
    }
  },
}))

type ApiModule = typeof import('../../src/api')

let api: ApiModule

function fetchResponse(opts: {
  ok?: boolean
  status: number
  json?: () => Promise<unknown>
  headers?: Record<string, string>
}) {
  return {
    ok: opts.ok ?? true,
    status: opts.status,
    json: opts.json ?? (() => Promise.resolve({})),
    headers: { get: (key: string) => opts.headers?.[key] ?? null },
  }
}

function mockFetchOk(payload: unknown) {
  const mockFetch = vi.fn().mockResolvedValue(
    fetchResponse({ ok: true, status: 200, json: () => Promise.resolve(payload) }),
  )
  globalThis.fetch = mockFetch
  return mockFetch
}

beforeEach(async () => {
  vi.resetModules()
  mockGetToken.mockResolvedValue('mock-token')
  mockSessionExpired.value = false
  api = await import('../../src/api')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('request() core behaviour', () => {
  it('attaches the Bearer token and does not add Content-Type for GET (no body)', async () => {
    const mockFetch = mockFetchOk([])
    await api.projects.list(1, 100)

    const [url, init] = mockFetch.mock.calls[0]
    expect(url).toBe('/api/v1/projects?page=1&pageSize=100')
    expect(init.headers.Authorization).toBe('Bearer mock-token')
    expect(init.headers['Content-Type']).toBeUndefined()
  })

  it('adds Content-Type when a body is present', async () => {
    const mockFetch = mockFetchOk({ id: 'p1', name: 'A' })
    await api.projects.create('A')

    const [, init] = mockFetch.mock.calls[0]
    expect(init.headers['Content-Type']).toBe('application/json')
  })

  it('merges caller-provided headers via the options.headers spread', async () => {
    const mockFetch = mockFetchOk([])
    await api.projects.list()
    const [, init] = mockFetch.mock.calls[0]
    expect(Object.keys(init.headers)).toEqual(['Authorization'])
  })

  it('returns undefined for 204 No Content', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(fetchResponse({ ok: true, status: 204 }))
    const result = await api.projects.delete('p1')
    expect(result).toBeUndefined()
  })

  it('throws SessionExpiredError and sets sessionExpired on 401', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: false, status: 401, json: () => Promise.resolve({ detail: 'x' }) }),
    )
    await expect(api.projects.list()).rejects.toThrow(api.SessionExpiredError)
    expect(mockSessionExpired.value).toBe(true)
  })

  it('throws ApiError using data.detail for non-401 errors', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: false, status: 403, json: () => Promise.resolve({ detail: 'Geen toegang' }) }),
    )
    await expect(api.projects.list()).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
      message: 'Geen toegang',
    })
    expect(mockSessionExpired.value).toBe(false)
  })

  it('throws ApiError using data.error when detail is absent', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: false, status: 500, json: () => Promise.resolve({ error: 'Serverfout' }) }),
    )
    await expect(api.projects.list()).rejects.toThrow('Serverfout')
  })

  it('throws ApiError with fallback message when neither detail nor error present', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: false, status: 400, json: () => Promise.resolve({}) }),
    )
    await expect(api.projects.list()).rejects.toThrow('Verzoek mislukt')
  })

  it('returns parsed JSON on a successful response', async () => {
    mockFetchOk({ id: 'p1', name: 'A', description: '', createdAt: '', updatedAt: '' })
    const result = await api.projects.get('p1')
    expect(result).toEqual({ id: 'p1', name: 'A', description: '', createdAt: '', updatedAt: '' })
  })

  it('throws ApiError with the problem detail on a non-ok request()', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'Kapot' }) }),
    )
    await expect(api.projects.get('p1')).rejects.toThrow('Kapot')
  })

  it('propagates a rejected getToken (e.g. session expired before request)', async () => {
    mockGetToken.mockRejectedValueOnce(new api.SessionExpiredError())
    await expect(api.projects.list()).rejects.toThrow(api.SessionExpiredError)
  })
})

describe('ApiError', () => {
  it('exposes message, status and name', () => {
    const err = new api.ApiError('boom', 418)
    expect(err.message).toBe('boom')
    expect(err.status).toBe(418)
    expect(err.name).toBe('ApiError')
    expect(err).toBeInstanceOf(Error)
  })

  it('carries Retry-After from the response so callers can back off', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({
        ok: false,
        status: 429,
        json: () => Promise.resolve({ detail: 'Te veel verzoeken' }),
        headers: { 'Retry-After': '42' },
      }),
    )
    await expect(api.projects.list()).rejects.toMatchObject({ status: 429, retryAfterSeconds: 42 })
  })

  it('leaves retryAfterSeconds undefined when the header is absent', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: false, status: 500, json: () => Promise.resolve({ detail: 'Kapot' }) }),
    )
    await expect(api.projects.list()).rejects.toMatchObject({ retryAfterSeconds: undefined })
  })

  it('ignores a Retry-After in HTTP-date form rather than backing off for NaN seconds', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({
        ok: false,
        status: 429,
        json: () => Promise.resolve({ detail: 'Te veel verzoeken' }),
        headers: { 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' },
      }),
    )
    await expect(api.projects.list()).rejects.toMatchObject({ retryAfterSeconds: undefined })
  })
})

describe('projects endpoints', () => {
  it('list -> GET /api/v1/projects', async () => {
    const f = mockFetchOk([])
    await api.projects.list(1, 100)
    expect(f.mock.calls[0][0]).toBe('/api/v1/projects?page=1&pageSize=100')
    expect(f.mock.calls[0][1].method).toBeUndefined()
  })

  it('get -> GET /api/v1/projects/:id', async () => {
    const f = mockFetchOk({})
    await api.projects.get('p1')
    expect(f.mock.calls[0][0]).toBe('/api/v1/projects/p1')
  })

  it('create with description -> POST with name+description body', async () => {
    const f = mockFetchOk({})
    await api.projects.create('Naam', 'Beschrijving')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/projects')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ name: 'Naam', description: 'Beschrijving' })
  })

  it('create without description -> POST with undefined description', async () => {
    const f = mockFetchOk({})
    await api.projects.create('Naam')
    const init = f.mock.calls[0][1]
    expect(JSON.parse(init.body)).toEqual({ name: 'Naam' })
  })

  it('update -> PUT /api/v1/projects/:id', async () => {
    const f = mockFetchOk({})
    await api.projects.update('p1', { name: 'Nieuw' })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/projects/p1')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ name: 'Nieuw' })
  })

  it('delete -> DELETE /api/v1/projects/:id', async () => {
    const f = vi.fn().mockResolvedValue(fetchResponse({ ok: true, status: 204 }))
    globalThis.fetch = f
    await api.projects.delete('p1')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/projects/p1')
    expect(init.method).toBe('DELETE')
  })
})

describe('members endpoints', () => {
  it('list -> GET members', async () => {
    const f = mockFetchOk([])
    await api.members.list('p1', 1, 100)
    expect(f.mock.calls[0][0]).toBe('/api/v1/projects/p1/members?page=1&pageSize=100')
  })

  it('add with role -> POST', async () => {
    const f = mockFetchOk({})
    await api.members.add('p1', 'sam@example.com', 'editor')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/projects/p1/members')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ email: 'sam@example.com', role: 'editor' })
  })

  it('add without role -> POST with undefined role', async () => {
    const f = mockFetchOk({})
    await api.members.add('p1', 'noor@example.com')
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ email: 'noor@example.com' })
  })

  it('update -> PUT member role', async () => {
    const f = mockFetchOk({})
    await api.members.update('p1', 'u1', 'viewer')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/projects/p1/members/u1')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ role: 'viewer' })
  })

  it('remove -> DELETE member', async () => {
    const f = vi.fn().mockResolvedValue(fetchResponse({ ok: true, status: 204 }))
    globalThis.fetch = f
    await api.members.remove('p1', 'u1')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/projects/p1/members/u1')
    expect(init.method).toBe('DELETE')
  })
})

describe('assessments endpoints', () => {
  it('list -> GET assessments', async () => {
    const f = mockFetchOk([])
    await api.assessments.list('p1', 1, 100)
    expect(f.mock.calls[0][0]).toBe('/api/v1/projects/p1/assessments?page=1&pageSize=100')
  })

  it('get -> GET assessment', async () => {
    const f = mockFetchOk({})
    await api.assessments.get('a1')
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1')
  })

  it('create with name -> POST including name', async () => {
    const f = mockFetchOk({})
    await api.assessments.create('p1', 'dpia', 'Mijn DPIA', { '2.1': 'Inleiding' })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/projects/p1/assessments')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({
      assessmentType: 'dpia',
      name: 'Mijn DPIA',
      state: { '2.1': 'Inleiding' },
    })
  })

  it('create without name -> POST omitting name', async () => {
    const f = mockFetchOk({})
    await api.assessments.create('p1', 'prescan')
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({
      assessmentType: 'prescan',
    })
  })

  it('update with options -> PUT including options', async () => {
    const f = mockFetchOk({})
    await api.assessments.update('a1', { '2.1': 'Inleiding' }, { changeDescription: 'wijziging', newVersion: true })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({
      state: { '2.1': 'Inleiding' },
      changeDescription: 'wijziging',
      newVersion: true,
    })
  })

  it('update without options -> PUT with just state', async () => {
    const f = mockFetchOk({})
    await api.assessments.update('a1', { '2.2': 'Doelbinding' })
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ state: { '2.2': 'Doelbinding' } })
  })

  it('rename -> PUT with name', async () => {
    const f = mockFetchOk({})
    await api.assessments.rename('a1', 'Nieuwe naam')
    const init = f.mock.calls[0][1]
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ name: 'Nieuwe naam' })
  })

  it('delete -> DELETE assessment', async () => {
    const f = vi.fn().mockResolvedValue(fetchResponse({ ok: true, status: 204 }))
    globalThis.fetch = f
    await api.assessments.delete('a1')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1')
    expect(init.method).toBe('DELETE')
  })

  it('versions -> GET with pagination query and total from X-Total-Count', async () => {
    const f = vi.fn().mockResolvedValue(
      fetchResponse({ ok: true, status: 200, json: () => Promise.resolve([{ version: 2 }]), headers: { 'X-Total-Count': '42' } }),
    )
    globalThis.fetch = f
    const res = await api.assessments.versions('a1', 2, 50)
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/versions?page=2&pageSize=50')
    expect(res).toEqual({ items: [{ version: 2 }], total: 42 })
  })

  it('versions -> total falls back to the page length when X-Total-Count is absent', async () => {
    mockFetchOk([{ version: 1 }, { version: 2 }])
    expect(await api.assessments.versions('a1', 1, 100)).toEqual({ items: [{ version: 1 }, { version: 2 }], total: 2 })
  })

  it('versions -> total falls back when X-Total-Count is not a number', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: true, status: 200, json: () => Promise.resolve([{ version: 1 }]), headers: { 'X-Total-Count': 'nope' } }),
    )
    expect(await api.assessments.versions('a1', 1, 100)).toEqual({ items: [{ version: 1 }], total: 1 })
  })

  it('versions -> throws ApiError on a non-ok response (requestPaged error path)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      fetchResponse({ ok: false, status: 400, json: () => Promise.resolve({ detail: 'Ongeldig' }) }),
    )
    await expect(api.assessments.versions('a1', 1, 100)).rejects.toThrow('Ongeldig')
  })

  it('version with includeState -> GET with query param', async () => {
    const f = mockFetchOk({})
    await api.assessments.version('a1', 3, { includeState: true })
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/versions/3?includeState=true')
  })

  it('version with checkState -> GET that asks for the outcome only', async () => {
    const f = mockFetchOk({})
    await api.assessments.version('a1', 3, { checkState: true })
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/versions/3?checkState=true')
  })

  it('version with includeState false -> GET without query param', async () => {
    const f = mockFetchOk({})
    await api.assessments.version('a1', 3, { includeState: false })
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/versions/3')
  })

  it('version without options -> GET without query param (optional chaining undefined)', async () => {
    const f = mockFetchOk({})
    await api.assessments.version('a1', 3)
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/versions/3')
  })

  it('versionEdits -> GET edits (single page returns the full set)', async () => {
    const f = mockFetchOk([{ id: 'e1' }, { id: 'e2' }])
    const edits = await api.assessments.versionEdits('a1', 2)
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/versions/2/edits?page=1&pageSize=2000')
    expect(edits).toEqual([{ id: 'e1' }, { id: 'e2' }])
  })

  it('versionEdits -> loops pages until the full edit set is loaded', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(fetchResponse({ ok: true, status: 200, json: () => Promise.resolve([{ id: 'e1' }, { id: 'e2' }]), headers: { 'X-Total-Count': '3' } }))
      .mockResolvedValueOnce(fetchResponse({ ok: true, status: 200, json: () => Promise.resolve([{ id: 'e3' }]), headers: { 'X-Total-Count': '3' } }))
    const edits = await api.assessments.versionEdits('a1', 2)
    expect((edits as Array<{ id: string }>).map(e => e.id)).toEqual(['e1', 'e2', 'e3'])
  })

  it('versionEdits -> stops when a page returns no rows even if total is larger', async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(fetchResponse({ ok: true, status: 200, json: () => Promise.resolve([{ id: 'e1' }]), headers: { 'X-Total-Count': '9' } }))
      .mockResolvedValueOnce(fetchResponse({ ok: true, status: 200, json: () => Promise.resolve([]), headers: { 'X-Total-Count': '9' } }))
    const edits = await api.assessments.versionEdits('a1', 2)
    expect((edits as Array<{ id: string }>).map(e => e.id)).toEqual(['e1'])
  })

  it('updateVersionDescription -> PATCH', async () => {
    const f = mockFetchOk({})
    await api.assessments.updateVersionDescription('a1', 2, 'beschrijving')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1/versions/2')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ changeDescription: 'beschrijving' })
  })

  it('closeVersion -> POST without a body', async () => {
    const closed = { version: 12, contentHash: 'a3f9', closedAt: '2026-12-23T10:00:00.000Z', urn: 'urn:nl:dpia:3.0', currentVersion: 40, stateMatches: null }
    const f = mockFetchOk(closed)
    expect(await api.assessments.closeVersion('a1')).toEqual(closed)
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1/versions/_close')
    expect(init.method).toBe('POST')
    expect(init.body).toBeUndefined()
    expect(init.headers['Content-Type']).toBeUndefined()
  })

  it('closeVersion with a state -> POST of that state, for the server to compare', async () => {
    const closed = { version: 12, contentHash: 'a3f9', closedAt: '2026-12-23T10:00:00.000Z', urn: 'urn:nl:dpia:3.0', currentVersion: 40, stateMatches: true }
    const f = mockFetchOk(closed)
    const state = { metadata: { urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'x' } } }
    expect(await api.assessments.closeVersion('a1', state)).toEqual(closed)
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1/versions/_close')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ state })
    expect(init.headers['Content-Type']).toBe('application/json')
  })
})

describe('documentApi endpoints', () => {
  it.each([
    ['open', '/api/v1/assessments/a1/document', undefined],
    ['exchange', '/api/v1/assessments/a1/document/_sync', { seq: 4 }],
    ['addRow', '/api/v1/assessments/a1/document/rows', { group: '2.1' }],
    ['fill', '/api/v1/assessments/a1/document/_fill', { address: '1.1' }],
  ] as const)('%s gives the response itself, whatever its status', async (call, path, body) => {
    const answer = fetchResponse({ ok: false, status: 503 })
    const f = vi.fn().mockResolvedValue(answer)
    globalThis.fetch = f
    const { signal } = new AbortController()

    const response = call === 'open'
      ? await api.documentApi.open('a1', { signal })
      : await api.documentApi[call]('a1', body, { signal, keepalive: true })

    expect(response).toBe(answer)
    const [url, init] = f.mock.calls[0]
    expect(url).toBe(path)
    expect(init.signal).toBe(signal)
    expect(init.method).toBe(body && 'POST')
    expect(init.keepalive).toBe(body && true)
    expect(init.body && JSON.parse(init.body)).toEqual(body)
  })
})

describe('commentsApi endpoints', () => {
  it('list with since -> GET with encoded since query', async () => {
    const f = mockFetchOk({ comments: [], lastModifiedAt: null, currentUserId: 'u1' })
    await api.commentsApi.list('a1', '2026-01-01T00:00:00Z')
    expect(f.mock.calls[0][0]).toBe(
      `/api/v1/assessments/a1/comments?since=${encodeURIComponent('2026-01-01T00:00:00Z')}`,
    )
  })

  it('list without since -> GET without query', async () => {
    const f = mockFetchOk({ comments: [], lastModifiedAt: null, currentUserId: 'u1' })
    await api.commentsApi.list('a1')
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/comments')
  })

  it('create with parentId -> POST including parentId', async () => {
    const f = mockFetchOk({})
    await api.commentsApi.create('a1', '2.1', 'tekst', 'parent-1')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1/comments')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ fieldId: '2.1', body: 'tekst', parentId: 'parent-1' })
  })

  it('create without parentId -> POST omitting parentId', async () => {
    const f = mockFetchOk({})
    await api.commentsApi.create('a1', '2.1', 'tekst')
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ fieldId: '2.1', body: 'tekst' })
  })

  it('update -> PATCH comment body', async () => {
    const f = mockFetchOk({})
    await api.commentsApi.update('a1', 'c1', 'nieuwe tekst')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1/comments/c1')
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ body: 'nieuwe tekst' })
  })

  it('delete -> DELETE comment', async () => {
    const f = vi.fn().mockResolvedValue(fetchResponse({ ok: true, status: 204 }))
    globalThis.fetch = f
    await api.commentsApi.delete('a1', 'c1')
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('/api/v1/assessments/a1/comments/c1')
    expect(init.method).toBe('DELETE')
  })

  it('resolve -> PATCH with resolvedAt timestamp', async () => {
    const f = mockFetchOk({})
    await api.commentsApi.resolve('a1', 'c1')
    const init = f.mock.calls[0][1]
    expect(init.method).toBe('PATCH')
    const body = JSON.parse(init.body)
    expect(typeof body.resolvedAt).toBe('string')
    expect(Number.isNaN(Date.parse(body.resolvedAt))).toBe(false)
  })

  it('reopen -> PATCH with resolvedAt null', async () => {
    const f = mockFetchOk({})
    await api.commentsApi.reopen('a1', 'c1')
    const init = f.mock.calls[0][1]
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ resolvedAt: null })
  })
})

describe('syncApi endpoints', () => {
  it('get -> GET sync', async () => {
    const f = mockFetchOk({ version: 1, updatedAt: '', lastModifiedBySelf: false, commentCount: 0 })
    await api.syncApi.get('a1')
    expect(f.mock.calls[0][0]).toBe('/api/v1/assessments/a1/sync')
  })

  it.each(['wanted', 'connected'] as const)('get with the live mark %s -> GET sync?live=%s', async (live) => {
    const f = mockFetchOk({ version: 1, updatedAt: '', lastModifiedBySelf: false, commentCount: 0 })
    await api.syncApi.get('a1', live)
    expect(f.mock.calls[0][0]).toBe(`/api/v1/assessments/a1/sync?live=${live}`)
  })
})
