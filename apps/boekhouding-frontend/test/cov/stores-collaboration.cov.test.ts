/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const mockCommentsList = vi.fn()
const mockCommentsCreate = vi.fn()
const mockCommentsUpdate = vi.fn()
const mockCommentsDelete = vi.fn()
const mockCommentsResolve = vi.fn()
const mockCommentsReopen = vi.fn()
const mockSyncGet = vi.fn()

class FakeSessionExpiredError extends Error {
  constructor() {
    super('Sessie verlopen')
    this.name = 'SessionExpiredError'
  }
}

class FakeApiError extends Error {
  status: number
  retryAfterSeconds?: number
  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}

const liveConfig = vi.hoisted(() => ({ liveEnabled: false }))
vi.mock('../../src/config', () => ({ getConfig: () => liveConfig }))

vi.mock('../../src/api', () => ({
  commentsApi: {
    list: (...args: unknown[]) => mockCommentsList(...args),
    create: (...args: unknown[]) => mockCommentsCreate(...args),
    update: (...args: unknown[]) => mockCommentsUpdate(...args),
    delete: (...args: unknown[]) => mockCommentsDelete(...args),
    resolve: (...args: unknown[]) => mockCommentsResolve(...args),
    reopen: (...args: unknown[]) => mockCommentsReopen(...args),
  },
  syncApi: { get: (...args: unknown[]) => mockSyncGet(...args) },
  SessionExpiredError: FakeSessionExpiredError,
  ApiError: FakeApiError,
}))

function makeThread(overrides: Record<string, unknown> = {}): any {
  return {
    id: 't1',
    fieldId: 'field-a',
    parentId: null,
    authorId: 'user-1',
    authorName: 'Sam',
    body: 'Eerste opmerking',
    resolvedAt: null,
    resolvedBy: null,
    resolvedByName: null,
    createdAt: '2026-04-12T12:00:00.000Z',
    updatedAt: '2026-04-12T12:00:00.000Z',
    replies: [],
    ...overrides,
  }
}

function makeReply(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'r1',
    parentId: 't1',
    authorId: 'user-2',
    authorName: 'Noor',
    body: 'Een reactie',
    createdAt: '2026-04-12T13:00:00.000Z',
    updatedAt: '2026-04-12T13:00:00.000Z',
    ...overrides,
  }
}

function commentsResponse(overrides: Record<string, unknown> = {}): any {
  return {
    comments: [],
    lastModifiedAt: null,
    currentUserId: 'user-1',
    ...overrides,
  }
}

function syncResponse(overrides: Record<string, unknown> = {}): any {
  return {
    version: 1,
    updatedAt: '2026-04-12T12:00:00.000Z',
    lastModifiedBySelf: true,
    commentCount: 0,
    ...overrides,
  }
}

type Store = ReturnType<
  Awaited<typeof import('../../src/stores/collaboration')>['useCollaborationStore']
>

async function freshStore(): Promise<Store> {
  const { useCollaborationStore } = await import('../../src/stores/collaboration')
  return useCollaborationStore()
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetModules()
  liveConfig.liveEnabled = false
  mockCommentsList.mockReset()
  mockCommentsCreate.mockReset()
  mockCommentsUpdate.mockReset()
  mockCommentsDelete.mockReset()
  mockCommentsResolve.mockReset()
  mockCommentsReopen.mockReset()
  mockSyncGet.mockReset()
  // A poll that a signal brings forward waits a random moment on top. Zero here, so the
  // tests can name the moment. The wait has its own tests.
  vi.spyOn(Math, 'random').mockReturnValue(0)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('computed getters', () => {
  it('groups threads by field and counts unresolved per field', async () => {
    const store = await freshStore()
    store.threads = [
      makeThread({ id: 't1', fieldId: 'field-a', resolvedAt: null }),
      makeThread({ id: 't2', fieldId: 'field-a', resolvedAt: null }),
      makeThread({ id: 't3', fieldId: 'field-b', resolvedAt: '2026-04-12T12:00:00.000Z' }),
    ]

    const byField = store.threadsByField
    expect(byField.get('field-a')).toHaveLength(2)
    expect(byField.get('field-b')).toHaveLength(1)

    const unresolved = store.unresolvedCountByField
    expect(unresolved.get('field-a')).toBe(2)
    expect(unresolved.has('field-b')).toBe(false)
  })

  it('returns empty maps for no threads', async () => {
    const store = await freshStore()
    expect(store.threadsByField.size).toBe(0)
    expect(store.unresolvedCountByField.size).toBe(0)
  })
})

describe('load()', () => {
  it('populates threads and sync state on success', async () => {
    mockCommentsList.mockResolvedValueOnce(
      commentsResponse({
        comments: [makeThread()],
        lastModifiedAt: '2026-04-12T12:00:00.000Z',
        currentUserId: 'user-9',
      }),
    )
    mockSyncGet.mockResolvedValueOnce(
      syncResponse({ version: 4, updatedAt: '2026-04-12T13:00:00.000Z', lastModifiedBySelf: false }),
    )

    const store = await freshStore()
    await store.load('assessment-1')

    expect(store.assessmentId).toBe('assessment-1')
    expect(store.threads).toHaveLength(1)
    expect(store.lastModifiedAt).toBe('2026-04-12T12:00:00.000Z')
    expect(store.currentUserId).toBe('user-9')
    expect(store.assessmentVersion).toBe(4)
    expect(store.assessmentUpdatedAt).toBe('2026-04-12T13:00:00.000Z')
    expect(store.lastModifiedBySelf).toBe(false)
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })

  it('captures the error message in the catch path and still clears loading', async () => {
    mockCommentsList.mockRejectedValueOnce(new Error('netwerkfout'))
    mockSyncGet.mockResolvedValueOnce(syncResponse())

    const store = await freshStore()
    await store.load('assessment-1')

    expect(store.error).toBe('netwerkfout')
    expect(store.loading).toBe(false)
  })
})

describe('pollForUpdates()', () => {
  it('does nothing without an assessmentId (early return)', async () => {
    const store = await freshStore()
    store.startPolling()
    expect(mockSyncGet).not.toHaveBeenCalled()
    store.stopPolling()
  })

  it('skips re-entrant polls while one is already in flight (isPolling guard)', async () => {
    let release: (v: any) => void = () => {}
    const gate = new Promise<any>((r) => { release = r })
    mockSyncGet.mockReturnValueOnce(gate)

    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = []
    store.lastModifiedAt = null

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    mockCommentsList.mockResolvedValueOnce(commentsResponse())
    release(syncResponse({ commentCount: 0 }))
    await vi.waitFor(() => expect(store.assessmentVersion).toBe(1))
    store.stopPolling()
  })

})

// pollForUpdates is not exported; reach it via the visibility handler (registered by startPolling).
describe('pollForUpdates() via visibility handler', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    })
  }

  afterEach(() => {
    setVisibility('visible')
  })

  it('full refresh replaces threads when commentCount mismatches', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ replies: [makeReply()] })]
    store.lastModifiedAt = '2026-04-12T12:00:00.000Z'

    mockSyncGet.mockResolvedValueOnce(
      syncResponse({ commentCount: 99, version: 2, updatedAt: 'U2', lastModifiedBySelf: false }),
    )
    mockCommentsList.mockResolvedValueOnce(
      commentsResponse({ comments: [makeThread({ id: 'fresh' })], lastModifiedAt: 'NEW' }),
    )

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(store.threads[0].id).toBe('fresh'))

    expect(store.assessmentVersion).toBe(2)
    expect(store.assessmentUpdatedAt).toBe('U2')
    expect(store.lastModifiedBySelf).toBe(false)
    expect(store.lastModifiedAt).toBe('NEW')
    expect(mockCommentsList).toHaveBeenCalledWith('assessment-1')
    store.stopPolling()
  })

  it('incremental update merges an existing thread, appends a new thread', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', body: 'oud', replies: [] })]
    store.lastModifiedAt = '2026-04-12T12:00:00.000Z'

    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 1 }))
    mockCommentsList.mockResolvedValueOnce(
      commentsResponse({
        comments: [
          makeThread({ id: 't1', body: 'bijgewerkt', replies: undefined }),
          makeThread({ id: 't2', body: 'nieuw', replies: undefined }),
        ],
        lastModifiedAt: 'INC',
      }),
    )

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(store.threads).toHaveLength(2))

    const t1 = store.threads.find((t) => t.id === 't1')!
    expect(t1.body).toBe('bijgewerkt')
    expect(t1.replies).toEqual([])
    const t2 = store.threads.find((t) => t.id === 't2')!
    expect(t2.replies).toEqual([])
    expect(mockCommentsList).toHaveBeenCalledWith('assessment-1', '2026-04-12T12:00:00.000Z')
    expect(store.lastModifiedAt).toBe('INC')
    store.stopPolling()
  })

  it('incremental update pushes new thread with provided replies (replies truthy branch)', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', replies: [] })]
    store.lastModifiedAt = null

    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 1 }))
    const incomingReplies = [makeReply({ id: 'r9' })]
    mockCommentsList.mockResolvedValueOnce(
      commentsResponse({ comments: [makeThread({ id: 'tNew', replies: incomingReplies })] }),
    )

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(store.threads.some((t) => t.id === 'tNew')).toBe(true))

    const tNew = store.threads.find((t) => t.id === 'tNew')!
    expect(tNew.replies).toEqual(incomingReplies)
    expect(mockCommentsList).toHaveBeenCalledWith('assessment-1', undefined)
    store.stopPolling()
  })

  it('incremental update applies a reply: existing reply updated and new reply appended', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 'parent', replies: [makeReply({ id: 'r1', body: 'oud' })] })]
    store.lastModifiedAt = 't0'

    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 2 }))
    mockCommentsList.mockResolvedValueOnce(
      commentsResponse({
        comments: [
          makeReply({ id: 'r1', parentId: 'parent', body: 'nieuw' }),
          makeReply({ id: 'r2', parentId: 'parent', body: 'extra' }),
          makeReply({ id: 'rX', parentId: 'onbekend', body: 'wees' }),
        ],
      }),
    )

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() =>
      expect(store.threads[0].replies.some((r) => r.id === 'r2')).toBe(true),
    )

    const parent = store.threads[0]
    expect(parent.replies.find((r) => r.id === 'r1')!.body).toBe('nieuw')
    expect(parent.replies.find((r) => r.id === 'r2')!.body).toBe('extra')
    expect(parent.replies.some((r) => r.id === 'rX')).toBe(false)
    store.stopPolling()
  })

  it('does not iterate when incremental response has no comments (length 0 branch)', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', replies: [] })]
    store.lastModifiedAt = 't0'

    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 1, version: 7 }))
    mockCommentsList.mockResolvedValueOnce(commentsResponse({ comments: [], lastModifiedAt: 'same' }))

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(store.assessmentVersion).toBe(7))

    expect(store.threads).toHaveLength(1)
    expect(store.lastModifiedAt).toBe('same')
    store.stopPolling()
  })

  it('stops polling when a SessionExpiredError is thrown', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = []
    store.lastModifiedAt = null

    mockSyncGet.mockRejectedValueOnce(new FakeSessionExpiredError())

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(mockSyncGet).toHaveBeenCalledTimes(1))

    mockSyncGet.mockClear()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(mockSyncGet).not.toHaveBeenCalled()
  })

  it('silently ignores non-session poll errors', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = []
    store.lastModifiedAt = null

    mockSyncGet.mockRejectedValueOnce(new Error('tijdelijke fout'))

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(mockSyncGet).toHaveBeenCalledTimes(1))

    expect(store.error).toBeNull()
    mockSyncGet.mockResolvedValueOnce(syncResponse())
    mockCommentsList.mockResolvedValueOnce(commentsResponse())
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(mockSyncGet).toHaveBeenCalledTimes(2))
    store.stopPolling()
  })

  it('does not poll on visibility change while the tab is hidden', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'

    store.startPolling()
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))

    expect(mockSyncGet).not.toHaveBeenCalled()
    store.stopPolling()
  })
})

describe('resolve while a poll is in flight (issue #440)', () => {
  it('keeps a locally resolved thread resolved when a pre-resolve snapshot lands', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', replies: [] })]
    store.lastModifiedAt = null

    let releaseList: (v: any) => void = () => {}
    const listGate = new Promise<any>((r) => { releaseList = r })
    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 1 }))
    mockCommentsList.mockReturnValueOnce(listGate)

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(mockCommentsList).toHaveBeenCalledTimes(1))

    mockCommentsResolve.mockResolvedValueOnce({
      resolvedAt: '2026-04-12T14:00:00.000Z',
      resolvedBy: 'user-1',
    })
    await store.resolveThread('t1')
    expect(store.threads[0].resolvedAt).toBe('2026-04-12T14:00:00.000Z')

    releaseList(commentsResponse({
      comments: [makeThread({ id: 't1', replies: undefined })],
      lastModifiedAt: '2026-04-12T12:00:00.000Z',
    }))
    await listGate
    await new Promise((r) => setTimeout(r, 0))

    expect(store.threads[0].resolvedAt).toBe('2026-04-12T14:00:00.000Z')
    expect(store.lastModifiedAt).toBeNull()
    store.stopPolling()
  })

  it('keeps the resolve when the poll starts while the resolve is still in flight', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', replies: [] })]
    store.lastModifiedAt = null

    // The resolve goes out first and is still awaiting its response.
    let releaseResolve: (v: any) => void = () => {}
    const resolveGate = new Promise<any>((r) => { releaseResolve = r })
    mockCommentsResolve.mockReturnValueOnce(resolveGate)
    const resolving = store.resolveThread('t1')

    // A poll starts during that window and reads the server before the PATCH commits.
    let releaseList: (v: any) => void = () => {}
    const listGate = new Promise<any>((r) => { releaseList = r })
    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 1, version: 9 }))
    mockCommentsList.mockReturnValueOnce(listGate)

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(mockCommentsList).toHaveBeenCalledTimes(1))

    releaseResolve({ resolvedAt: '2026-04-12T14:00:00.000Z', resolvedBy: 'user-1' })
    await resolving
    expect(store.threads[0].resolvedAt).toBe('2026-04-12T14:00:00.000Z')

    releaseList(commentsResponse({
      comments: [makeThread({ id: 't1', replies: undefined })],
      lastModifiedAt: '2026-04-12T12:00:00.000Z',
    }))
    await listGate
    await new Promise((r) => setTimeout(r, 0))

    expect(store.threads[0].resolvedAt).toBe('2026-04-12T14:00:00.000Z')
    // The document signals are unaffected by a comment mutation and still land.
    expect(store.assessmentVersion).toBe(9)
    expect(store.lastModifiedAt).toBeNull()
    store.stopPolling()
  })

  it('drops the whole response when the store moved to another assessment mid-poll', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = []
    store.lastModifiedAt = null

    let releaseList: (v: any) => void = () => {}
    const listGate = new Promise<any>((r) => { releaseList = r })
    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 0, version: 42 }))
    mockCommentsList.mockReturnValueOnce(listGate)

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(mockCommentsList).toHaveBeenCalledTimes(1))

    store.assessmentId = 'assessment-2'

    releaseList(commentsResponse({
      comments: [makeThread({ id: 'van-assessment-1' })],
      lastModifiedAt: 'OUD',
    }))
    await listGate
    await new Promise((r) => setTimeout(r, 0))

    expect(store.threads).toHaveLength(0)
    expect(store.lastModifiedAt).toBeNull()
    expect(store.assessmentVersion).toBeNull()
    store.stopPolling()
  })

  it('drops a poll response when a mutation failed while it was in flight', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', replies: [] })]
    store.lastModifiedAt = null

    let rejectResolve: (e: unknown) => void = () => {}
    const resolveGate = new Promise<any>((_r, reject) => { rejectResolve = reject })
    mockCommentsResolve.mockReturnValueOnce(resolveGate)
    const resolving = store.resolveThread('t1')

    let releaseList: (v: any) => void = () => {}
    const listGate = new Promise<any>((r) => { releaseList = r })
    mockSyncGet.mockResolvedValueOnce(syncResponse({ commentCount: 1 }))
    mockCommentsList.mockReturnValueOnce(listGate)

    store.startPolling()
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(mockCommentsList).toHaveBeenCalledTimes(1))

    rejectResolve(new Error('netwerkfout'))
    await expect(resolving).rejects.toThrow('netwerkfout')

    releaseList(commentsResponse({ comments: [makeThread({ id: 't1' })], lastModifiedAt: 'NEW' }))
    await listGate
    await new Promise((r) => setTimeout(r, 0))

    // The watermark is untouched, so the next poll re-requests the same delta.
    expect(store.lastModifiedAt).toBeNull()
    store.stopPolling()
  })
})

describe('schedulePoll() timer loop', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    })
  }

  afterEach(() => setVisibility('visible'))

  it('polls when visible on each scheduled tick', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse({ commentCount: 0 }))
    mockCommentsList.mockResolvedValue(commentsResponse())

    vi.useFakeTimers()
    setVisibility('visible')
    store.startPolling()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet.mock.calls.length).toBeGreaterThanOrEqual(1)
    store.stopPolling()
    vi.useRealTimers()
  })

  it('skips the poll on a scheduled tick while hidden, but reschedules', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'

    vi.useFakeTimers()
    setVisibility('hidden')
    store.startPolling()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).not.toHaveBeenCalled()
    store.stopPolling()
    vi.useRealTimers()
  })
})

describe('startPolling()/stopPolling()', () => {
  it('startPolling first calls stopPolling (timer/handler null branch) then arms anew', async () => {
    const store = await freshStore()
    store.startPolling()
    store.startPolling()
    store.stopPolling()
    expect(() => store.stopPolling()).not.toThrow()
  })
})

describe('createComment()', () => {
  it('returns early without an assessmentId', async () => {
    const store = await freshStore()
    const result = await store.createComment('field-a', 'tekst')
    expect(result).toBeUndefined()
    expect(mockCommentsCreate).not.toHaveBeenCalled()
  })

  it('pushes the created thread with provided replies', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    const created = makeThread({ id: 'c1', replies: [makeReply()] })
    mockCommentsCreate.mockResolvedValueOnce(created)

    const result = await store.createComment('field-a', 'tekst')

    expect(result).toBe(created)
    expect(store.threads).toHaveLength(1)
    expect(store.threads[0].replies).toHaveLength(1)
  })

  it('pushes the created thread with a default empty replies array', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockCommentsCreate.mockResolvedValueOnce(makeThread({ id: 'c2', replies: undefined }))

    await store.createComment('field-a', 'tekst')

    expect(store.threads[0].replies).toEqual([])
  })

  it('shows the comment once when a poll fetched it before its own answer came', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    vi.useFakeTimers()
    store.startPolling()
    const created = makeThread({ id: 'c3' })
    let answer!: (value: unknown) => void
    mockCommentsCreate.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    mockSyncGet.mockResolvedValue(syncResponse({ commentCount: 1 }))
    mockCommentsList.mockResolvedValue(commentsResponse({ comments: [makeThread({ id: 'c3' })] }))

    const placing = store.createComment('field-a', 'tekst')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.threads.map((t) => t.id)).toEqual(['c3'])
    answer(created)

    expect(await placing).toBe(created)
    expect(store.threads.map((t) => t.id)).toEqual(['c3'])
    store.stopPolling()
  })
})

describe('createReply()', () => {
  it('returns early without an assessmentId', async () => {
    const store = await freshStore()
    const result = await store.createReply('t1', 'field-a', 'tekst')
    expect(result).toBeUndefined()
    expect(mockCommentsCreate).not.toHaveBeenCalled()
  })

  it('appends a reply to the matching thread', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 'parent', replies: [] })]
    const created = makeThread({
      id: 'r-new',
      authorId: 'user-2',
      authorName: 'Noor',
      body: 'reactie',
      createdAt: 'C',
      updatedAt: 'U',
    })
    mockCommentsCreate.mockResolvedValueOnce(created)

    const result = await store.createReply('parent', 'field-a', 'reactie')

    expect(result).toBe(created)
    expect(store.threads[0].replies).toHaveLength(1)
    expect(store.threads[0].replies[0]).toMatchObject({
      id: 'r-new',
      parentId: 'parent',
      authorId: 'user-2',
      authorName: 'Noor',
      body: 'reactie',
      createdAt: 'C',
      updatedAt: 'U',
    })
  })

  it('shows the reply once when a poll fetched it before its own answer came', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 'parent', replies: [] })]
    vi.useFakeTimers()
    store.startPolling()
    const created = makeThread({ id: 'r-new', parentId: 'parent' })
    let answer!: (value: unknown) => void
    mockCommentsCreate.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    mockSyncGet.mockResolvedValue(syncResponse({ commentCount: 2 }))
    mockCommentsList.mockResolvedValue(commentsResponse({
      comments: [makeThread({ id: 'parent', replies: [makeReply({ id: 'r-new', parentId: 'parent' })] })],
    }))

    const placing = store.createReply('parent', 'field-a', 'reactie')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.threads[0].replies.map((r) => r.id)).toEqual(['r-new'])
    answer(created)

    expect(await placing).toBe(created)
    expect(store.threads[0].replies.map((r) => r.id)).toEqual(['r-new'])
    store.stopPolling()
  })

  it('does not append when the parent thread is missing (thread falsy branch)', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 'other', replies: [] })]
    mockCommentsCreate.mockResolvedValueOnce(makeThread({ id: 'r-new' }))

    await store.createReply('does-not-exist', 'field-a', 'reactie')

    expect(store.threads[0].replies).toHaveLength(0)
  })
})

describe('updateComment()', () => {
  it('returns early without an assessmentId', async () => {
    const store = await freshStore()
    await store.updateComment('t1', 'nieuw')
    expect(mockCommentsUpdate).not.toHaveBeenCalled()
  })

  it('updates a top-level thread body and timestamp', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', body: 'oud', updatedAt: 'old-ts' })]
    mockCommentsUpdate.mockResolvedValueOnce(undefined)

    await store.updateComment('t1', 'nieuwe body')

    expect(store.threads[0].body).toBe('nieuwe body')
    expect(store.threads[0].updatedAt).not.toBe('old-ts')
  })

  it('updates a reply body and timestamp', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [
      makeThread({ id: 't1', replies: [makeReply({ id: 'r1', body: 'oud', updatedAt: 'old-ts' })] }),
    ]
    mockCommentsUpdate.mockResolvedValueOnce(undefined)

    await store.updateComment('r1', 'nieuwe reply')

    expect(store.threads[0].replies[0].body).toBe('nieuwe reply')
    expect(store.threads[0].replies[0].updatedAt).not.toBe('old-ts')
  })

  it('does nothing when the comment id matches neither a thread nor a reply', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', body: 'oud', replies: [makeReply({ id: 'r1' })] })]
    mockCommentsUpdate.mockResolvedValueOnce(undefined)

    await store.updateComment('onbekend', 'nieuw')

    expect(store.threads[0].body).toBe('oud')
  })
})

describe('deleteComment()', () => {
  it('returns early without an assessmentId', async () => {
    const store = await freshStore()
    await store.deleteComment('t1')
    expect(mockCommentsDelete).not.toHaveBeenCalled()
  })

  it('removes a top-level thread', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' }), makeThread({ id: 't2' })]
    mockCommentsDelete.mockResolvedValueOnce(undefined)

    await store.deleteComment('t1')

    expect(store.threads.map((t) => t.id)).toEqual(['t2'])
  })

  it('removes a reply when the id is not a top-level thread', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [
      makeThread({ id: 't1', replies: [makeReply({ id: 'r1' }), makeReply({ id: 'r2' })] }),
    ]
    mockCommentsDelete.mockResolvedValueOnce(undefined)

    await store.deleteComment('r1')

    expect(store.threads[0].replies.map((r) => r.id)).toEqual(['r2'])
  })

  it('does nothing when the id matches neither a thread nor a reply', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', replies: [makeReply({ id: 'r1' })] })]
    mockCommentsDelete.mockResolvedValueOnce(undefined)

    await store.deleteComment('onbekend')

    expect(store.threads).toHaveLength(1)
    expect(store.threads[0].replies).toHaveLength(1)
  })
})

describe('commentActionError — a failed action must be reportable', () => {
  it('records a Dutch message and keeps the action for retry when a mutation fails', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' })]

    mockCommentsResolve.mockRejectedValueOnce(new FakeApiError('Kapot', 500))
    await expect(store.resolveThread('t1')).rejects.toThrow('Kapot')

    expect(store.commentActionError).toEqual({
      message: 'Geen verbinding met de server. De opmerking is niet bijgewerkt.',
      retryable: true,
    })
  })

  it('does not offer a retry for a 403, where trying again cannot help', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' })]

    mockCommentsResolve.mockRejectedValueOnce(new FakeApiError('Geen toegang', 403))
    await expect(store.resolveThread('t1')).rejects.toThrow('Geen toegang')

    expect(store.commentActionError).toEqual({
      message: 'Je hebt geen rechten meer om dit te doen. Ververs de pagina.',
      retryable: false,
    })
  })

  it('does not offer a retry for a comment that no longer exists', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' })]

    mockCommentsResolve.mockRejectedValueOnce(new FakeApiError('Weg', 404))
    await expect(store.resolveThread('t1')).rejects.toThrow('Weg')

    expect(store.commentActionError).toEqual({
      message: 'Deze opmerking bestaat niet meer. Ververs de pagina.',
      retryable: false,
    })
  })

  it('reports a rate limit in its own words', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' })]

    mockCommentsResolve.mockRejectedValueOnce(new FakeApiError('Te druk', 429))
    await expect(store.resolveThread('t1')).rejects.toThrow('Te druk')

    expect(store.commentActionError?.message).toBe(
      'Te veel verzoeken achter elkaar. Probeer het zo nog eens.',
    )
    expect(store.commentActionError?.retryable).toBe(true)
  })

  it('retryCommentAction runs the failed action again and clears the error on success', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' })]

    mockCommentsResolve.mockRejectedValueOnce(new FakeApiError('Kapot', 500))
    await expect(store.resolveThread('t1')).rejects.toThrow('Kapot')
    expect(store.commentActionError).not.toBeNull()

    mockCommentsResolve.mockResolvedValueOnce({ resolvedAt: 'R-TS', resolvedBy: 'user-3' })
    await store.retryCommentAction()

    expect(mockCommentsResolve).toHaveBeenCalledTimes(2)
    expect(store.threads[0].resolvedAt).toBe('R-TS')
    expect(store.commentActionError).toBeNull()
  })

  it('a later successful action clears an earlier error', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' })]

    mockCommentsResolve.mockRejectedValueOnce(new FakeApiError('Kapot', 500))
    await expect(store.resolveThread('t1')).rejects.toThrow('Kapot')

    mockCommentsReopen.mockResolvedValueOnce({})
    await store.reopenThread('t1')

    expect(store.commentActionError).toBeNull()
  })

  it('retryCommentAction does nothing when there is no failed action', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    await store.retryCommentAction()
    expect(mockCommentsResolve).not.toHaveBeenCalled()
  })
})

describe('resolveThread()', () => {
  it('returns early without an assessmentId', async () => {
    const store = await freshStore()
    await store.resolveThread('t1')
    expect(mockCommentsResolve).not.toHaveBeenCalled()
  })

  it('applies resolvedAt/resolvedBy to the matching thread', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1' })]
    mockCommentsResolve.mockResolvedValueOnce({ resolvedAt: 'R-TS', resolvedBy: 'user-3' })

    await store.resolveThread('t1')

    expect(store.threads[0].resolvedAt).toBe('R-TS')
    expect(store.threads[0].resolvedBy).toBe('user-3')
  })

  it('does nothing when the thread is missing (thread falsy branch)', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 'other' })]
    mockCommentsResolve.mockResolvedValueOnce({ resolvedAt: 'R-TS', resolvedBy: 'user-3' })

    await store.resolveThread('onbekend')

    expect(store.threads[0].resolvedAt).toBeNull()
  })
})

describe('reopenThread()', () => {
  it('returns early without an assessmentId', async () => {
    const store = await freshStore()
    await store.reopenThread('t1')
    expect(mockCommentsReopen).not.toHaveBeenCalled()
  })

  it('clears resolvedAt/resolvedBy on the matching thread', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 't1', resolvedAt: 'R', resolvedBy: 'user-3' })]
    mockCommentsReopen.mockResolvedValueOnce(undefined)

    await store.reopenThread('t1')

    expect(store.threads[0].resolvedAt).toBeNull()
    expect(store.threads[0].resolvedBy).toBeNull()
  })

  it('does nothing when the thread is missing (thread falsy branch)', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread({ id: 'other', resolvedAt: 'R' })]
    mockCommentsReopen.mockResolvedValueOnce(undefined)

    await store.reopenThread('onbekend')

    expect(store.threads[0].resolvedAt).toBe('R')
  })
})

describe('reset()', () => {
  it('clears every field and stops polling', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    store.threads = [makeThread()]
    store.lastModifiedAt = 'TS'
    store.assessmentVersion = 9
    store.assessmentUpdatedAt = 'U'
    store.lastModifiedBySelf = false
    store.currentUserId = 'user-1'
    store.loading = true
    store.error = 'boem'
    store.startPolling()

    store.reset()

    expect(store.assessmentId).toBeNull()
    expect(store.threads).toHaveLength(0)
    expect(store.lastModifiedAt).toBeNull()
    expect(store.assessmentVersion).toBeNull()
    expect(store.assessmentUpdatedAt).toBeNull()
    expect(store.lastModifiedBySelf).toBe(true)
    expect(store.currentUserId).toBeNull()
    expect(store.loading).toBe(false)
    expect(store.error).toBeNull()
  })
})

describe('syncFailing — reporting a sync that stays stuck', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    })
  }

  afterEach(() => {
    setVisibility('visible')
    vi.useRealTimers()
  })

  async function pollingStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    vi.useFakeTimers()
    setVisibility('visible')
    store.startPolling()
    return store
  }

  it('stays quiet while a single poll fails, since the next one heals it', async () => {
    mockSyncGet.mockRejectedValue(new Error('netwerk weg'))
    const store = await pollingStore()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(store.syncFailing).toBe(false)
    store.stopPolling()
  })

  it('reports failing after three consecutive failed polls', async () => {
    mockSyncGet.mockRejectedValue(new Error('netwerk weg'))
    const store = await pollingStore()

    await vi.advanceTimersByTimeAsync(30_000)

    expect(store.syncFailing).toBe(true)
    store.stopPolling()
  })

  it('clears the failure state as soon as a poll succeeds', async () => {
    mockSyncGet.mockRejectedValue(new Error('netwerk weg'))
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(store.syncFailing).toBe(true)

    mockSyncGet.mockResolvedValue(syncResponse({ commentCount: 0 }))
    mockCommentsList.mockResolvedValue(commentsResponse())
    await vi.advanceTimersByTimeAsync(10_000)

    expect(store.syncFailing).toBe(false)
    store.stopPolling()
  })

  it('honours Retry-After on a 429 instead of hammering every 10 seconds', async () => {
    mockSyncGet.mockRejectedValue(new FakeApiError('Te veel verzoeken', 429, 30))
    const store = await pollingStore()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(20_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })
})

describe('polling that ends while a poll is still out', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => { resolve = r })
    return { promise, resolve }
  }

  async function pollingStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    vi.useFakeTimers()
    store.startPolling()
    return store
  }

  it('asks nothing more once the session has expired on a scheduled poll', async () => {
    mockSyncGet.mockRejectedValue(new FakeSessionExpiredError())
    await pollingStore()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
  })

  it('does not come back to life after reset()', async () => {
    const answer = deferred<unknown>()
    mockSyncGet.mockReturnValueOnce(answer.promise)
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)

    store.reset()
    answer.resolve(syncResponse())
    await vi.advanceTimersByTimeAsync(0)
    store.assessmentId = 'assessment-2'
    await vi.advanceTimersByTimeAsync(60_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(1)
  })

  it('keeps one rhythm when polling is started again meanwhile', async () => {
    const answer = deferred<unknown>()
    mockSyncGet.mockReturnValueOnce(answer.promise)
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)

    store.startPolling()
    await vi.advanceTimersByTimeAsync(5_000)
    answer.resolve(syncResponse())
    await vi.advanceTimersByTimeAsync(5_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(9_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })
})

describe('pollSoon() - a signal that something changed', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    })
  }

  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => { resolve = r })
    return { promise, resolve }
  }

  afterEach(() => setVisibility('visible'))

  async function pollingStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    vi.useFakeTimers()
    setVisibility('visible')
    store.startPolling()
    return store
  }

  it('fetches at once when the last poll is more than ten seconds old', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    mockSyncGet.mockResolvedValue(syncResponse({ version: 2, commentCount: 1 }))
    mockCommentsList.mockResolvedValue(commentsResponse({ comments: [makeThread()] }))

    await vi.advanceTimersByTimeAsync(12_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(0)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    expect(store.assessmentVersion).toBe(2)
    expect(store.threads).toHaveLength(1)
    store.stopPolling()
  })

  it('waits until ten seconds have passed since the last poll', async () => {
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(4_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(5_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('counts opening the assessment as the last poll', async () => {
    const store = await pollingStore()

    await vi.advanceTimersByTimeAsync(2_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(7_999)
    expect(mockSyncGet).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('answers ten signals with one round of requests', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    mockSyncGet.mockClear()
    mockCommentsList.mockClear()

    await vi.advanceTimersByTimeAsync(3_000)
    for (let i = 0; i < 10; i++) {
      store.pollSoon()
      await vi.advanceTimersByTimeAsync(100)
    }
    await vi.advanceTimersByTimeAsync(20_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    expect(mockCommentsList).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('runs once more after a scheduled poll that was already out', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    const answer = deferred<unknown>()
    mockSyncGet.mockReturnValueOnce(answer.promise)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    store.pollSoon()
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(1_000)
    answer.resolve(syncResponse())
    await vi.advanceTimersByTimeAsync(9_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('runs once more after a poll that started when the tab came back into view', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    const answer = deferred<unknown>()
    mockSyncGet.mockReturnValueOnce(answer.promise)

    await vi.advanceTimersByTimeAsync(15_000)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(12_000)
    answer.resolve(syncResponse())
    await vi.advanceTimersByTimeAsync(9_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('keeps the signal when the scheduled moment falls inside a poll from coming back into view', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    const answer = deferred<unknown>()
    mockSyncGet.mockReturnValueOnce(answer.promise)

    await vi.advanceTimersByTimeAsync(28_000)
    document.dispatchEvent(new Event('visibilitychange'))
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    answer.resolve(syncResponse())
    await vi.advanceTimersByTimeAsync(9_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('leaves a poll from coming back into view alone when no signal came', async () => {
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)

    await vi.advanceTimersByTimeAsync(4_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(6_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('does not fetch inside the Retry-After of a 429', async () => {
    const store = await pollingStore()
    mockSyncGet.mockRejectedValueOnce(new FakeApiError('Te veel verzoeken', 429, 60))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(15_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(20_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('does not fetch while the tab is out of view, and catches up when it returns', async () => {
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)
    mockSyncGet.mockClear()

    setVisibility('hidden')
    await vi.advanceTimersByTimeAsync(15_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockSyncGet).not.toHaveBeenCalled()

    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('does not fetch after the session expired', async () => {
    const store = await pollingStore()
    mockSyncGet.mockRejectedValueOnce(new FakeSessionExpiredError())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(1)
  })

  it('does not fetch after reset(), nor carry the signal into the next assessment', async () => {
    const store = await pollingStore()
    store.reset()

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockSyncGet).not.toHaveBeenCalled()

    store.assessmentId = 'assessment-2'
    store.setLiveConnected(true)
    store.startPolling()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('does not fetch when polling stopped while a signalled poll was out', async () => {
    const store = await pollingStore()
    const answer = deferred<unknown>()
    mockSyncGet.mockReturnValueOnce(answer.promise)
    await vi.advanceTimersByTimeAsync(10_000)

    store.pollSoon()
    store.reset()
    answer.resolve(syncResponse())
    store.assessmentId = 'assessment-2'
    await vi.advanceTimersByTimeAsync(60_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(1)
  })
})

describe('setLiveConnected() - the poll as a safety net', () => {
  async function pollingStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    vi.useFakeTimers()
    store.startPolling()
    return store
  }

  it('polls every thirty seconds while the live connection is up', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(4)
    store.stopPolling()
  })

  it('polls every ten seconds without a live connection, as before', async () => {
    const store = await pollingStore()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(6)
    store.stopPolling()
  })

  it('polls at once when the connection comes up after a quiet spell', async () => {
    const store = await pollingStore()
    setHidden(true)
    await vi.advanceTimersByTimeAsync(25_000)
    setHidden(false)
    expect(mockSyncGet).not.toHaveBeenCalled()

    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(0)

    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('goes back to ten seconds the moment the connection drops', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(4_000)
    store.setLiveConnected(false)
    await vi.advanceTimersByTimeAsync(5_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('polls at once when the connection drops more than ten seconds after the last poll', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)

    await vi.advanceTimersByTimeAsync(20_000)
    store.setLiveConnected(false)
    await vi.advanceTimersByTimeAsync(0)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('does not ask more often than every ten seconds when the connection flaps', async () => {
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)
    mockSyncGet.mockClear()

    for (let i = 0; i < 30; i++) {
      store.setLiveConnected(i % 2 === 0)
      await vi.advanceTimersByTimeAsync(1_000)
    }

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('ignores a state that did not change', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)

    await vi.advanceTimersByTimeAsync(15_000)
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(14_999)

    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    store.stopPolling()
  })

  it('starts the next assessment on the ten second interval', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    store.reset()

    store.assessmentId = 'assessment-2'
    store.startPolling()
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  function setHidden(hidden: boolean) {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (hidden ? 'hidden' : 'visible'),
    })
  }

  afterEach(() => setHidden(false))
})

describe('the wait of a signalled poll - the tabs of one save do not ask at once', () => {
  async function pollingStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    vi.useFakeTimers()
    store.startPolling()
    return store
  }

  async function connectedAndQuiet() {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(22_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    return store
  }

  it.each([
    [0.25, 250],
    [0.5, 500],
    [0.999, 999],
  ])('waits its share of a second before it fetches: %f of it is %i ms', async (share, wait) => {
    const store = await connectedAndQuiet()
    vi.mocked(Math.random).mockReturnValue(share)

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(wait - 1)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('adds the wait to the ten seconds between two polls', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.mocked(Math.random).mockReturnValue(0.5)

    await vi.advanceTimersByTimeAsync(4_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(6_499)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('draws a wait for every poll, not one for the tab', async () => {
    const store = await connectedAndQuiet()

    vi.mocked(Math.random).mockReturnValue(0.2)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(200)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(15_000)
    vi.mocked(Math.random).mockReturnValue(0.8)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(799)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('does not start the wait again for every further signal', async () => {
    const store = await connectedAndQuiet()
    vi.mocked(Math.random).mockReturnValue(0.5)
    store.pollSoon()

    vi.mocked(Math.random).mockReturnValue(0.9)
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(100)
      store.pollSoon()
    }
    await vi.advanceTimersByTimeAsync(99)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('takes a signal again once the poll it brought forward has run', async () => {
    const store = await connectedAndQuiet()
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(0)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('adds nothing to the timer of a tab without a live connection', async () => {
    const store = await pollingStore()
    vi.mocked(Math.random).mockReturnValue(0.999)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('adds nothing to the safety net of a connected tab', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    vi.mocked(Math.random).mockReturnValue(0.999)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('never waits longer than ten seconds and its share for a signalled poll, whenever the signal comes', async () => {
    const store = await pollingStore()
    store.setLiveConnected(true)
    vi.mocked(Math.random).mockReturnValue(0.999)
    await vi.advanceTimersByTimeAsync(11_000)

    for (const quiet of [0, 1, 3_000, 9_999, 10_000, 17_000, 29_000]) {
      await vi.advanceTimersByTimeAsync(quiet)
      mockSyncGet.mockClear()
      store.pollSoon()
      await vi.advanceTimersByTimeAsync(10_999)
      expect(mockSyncGet, `signal ${quiet} ms after the last poll`).toHaveBeenCalledTimes(1)
    }
    store.stopPolling()
  })
})

describe('a poll that missed - the next one comes after ten seconds, live connection or not', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    })
  }

  afterEach(() => setVisibility('visible'))

  async function connectedStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    vi.useFakeTimers()
    setVisibility('visible')
    store.startPolling()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    return store
  }

  it('asks again ten seconds after the poll of a signal failed, and shows the change then', async () => {
    const store = await connectedStore()
    await vi.advanceTimersByTimeAsync(4_000)
    mockSyncGet.mockRejectedValueOnce(new Error('netwerk weg'))
    mockSyncGet.mockResolvedValue(syncResponse({ version: 2 }))

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    expect(store.assessmentVersion).toBe(1)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    expect(store.assessmentVersion).toBe(2)
    store.stopPolling()
  })

  it('goes back to thirty seconds after the poll that made up for it', async () => {
    const store = await connectedStore()
    mockSyncGet.mockRejectedValueOnce(new Error('netwerk weg'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(4)
    store.stopPolling()
  })

  it('tells the reader twenty seconds after the first failed poll, as without a live connection', async () => {
    const store = await connectedStore()
    mockSyncGet.mockRejectedValue(new Error('netwerk weg'))
    await vi.advanceTimersByTimeAsync(4_000)

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(19_999)
    expect(store.syncFailing).toBe(false)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(4)
    expect(store.syncFailing).toBe(true)
    store.stopPolling()
  })

  it('keeps asking every ten seconds for as long as the polls fail', async () => {
    const store = await connectedStore()
    mockSyncGet.mockRejectedValue(new Error('netwerk weg'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(8)
    store.stopPolling()
  })

  it('fetches the comments again after ten seconds when a change of this tab overlapped the poll', async () => {
    const store = await connectedStore()
    await vi.advanceTimersByTimeAsync(12_000)
    let answerList!: (value: unknown) => void
    mockSyncGet.mockResolvedValue(syncResponse({ commentCount: 1 }))
    mockCommentsList.mockReturnValueOnce(new Promise((resolve) => { answerList = resolve }))
    mockCommentsList.mockResolvedValue(commentsResponse({ comments: [makeThread({ id: 'van-collega' })] }))
    mockCommentsResolve.mockRejectedValue(new FakeApiError('Conflict', 409))

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(0)
    await store.resolveThread('bestaat-niet').catch(() => {})
    answerList(commentsResponse({ comments: [makeThread({ id: 'van-collega' })] }))
    await vi.advanceTimersByTimeAsync(9_999)
    expect(store.threads).toEqual([])
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    expect(store.threads.map((t) => t.id)).toEqual(['van-collega'])
    await vi.advanceTimersByTimeAsync(29_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('does not leave a failed poll from coming back into view to the thirty seconds that were set', async () => {
    const store = await connectedStore()
    await vi.advanceTimersByTimeAsync(5_000)
    mockSyncGet.mockRejectedValueOnce(new Error('netwerk weg'))

    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('leaves the ten second timer of a tab without a live connection where it was', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    vi.useFakeTimers()
    setVisibility('visible')
    store.startPolling()
    await vi.advanceTimersByTimeAsync(4_000)
    mockSyncGet.mockRejectedValueOnce(new Error('netwerk weg'))

    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(6_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it('polls within ten seconds of the end of a Retry-After, also when a signal came inside it', async () => {
    const store = await connectedStore()
    mockSyncGet.mockRejectedValueOnce(new FakeApiError('Te veel verzoeken', 429, 25))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(12_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(12_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_001)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('does not carry a miss into the next assessment', async () => {
    const store = await connectedStore()
    mockSyncGet.mockRejectedValueOnce(new Error('netwerk weg'))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.reset()

    store.assessmentId = 'assessment-2'
    store.setLiveConnected(true)
    store.startPolling()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })

  it('keeps the ten seconds in the next assessment while a Retry-After still runs, and no longer than that', async () => {
    const store = await connectedStore()
    mockSyncGet.mockRejectedValueOnce(new FakeApiError('Te veel verzoeken', 429, 25))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.reset()

    store.assessmentId = 'assessment-2'
    store.setLiveConnected(true)
    store.startPolling()
    await vi.advanceTimersByTimeAsync(12_000)
    store.pollSoon()
    await vi.advanceTimersByTimeAsync(12_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_001)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)

    // That poll was answered, so the long interval is back.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(4)
    store.stopPolling()
  })
})

describe('a system clock that is set - the poll measures time that has passed', () => {
  async function connectedStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    vi.useFakeTimers({ now: Date.parse('2026-04-12T12:00:00Z') })
    store.startPolling()
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    return store
  }

  it.each([
    ['five seconds', 5_000],
    ['a minute', 60_000],
    ['an hour', 3_600_000],
  ])('keeps polling when the clock is set back %s: a signal is followed ten seconds after the last poll', async (_, step) => {
    const store = await connectedStore()
    vi.setSystemTime(Date.now() - step)
    await vi.advanceTimersByTimeAsync(2_000)

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(7_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.setLiveConnected(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(4)
    store.stopPolling()
  })

  it('keeps two polls ten seconds apart when the clock is set forward an hour', async () => {
    const store = await connectedStore()
    vi.setSystemTime(Date.now() + 3_600_000)
    await vi.advanceTimersByTimeAsync(2_000)

    store.pollSoon()
    await vi.advanceTimersByTimeAsync(7_999)
    expect(mockSyncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    store.stopPolling()
  })

  it.each([
    ['back', -3_600_000],
    ['forward', 3_600_000],
  ])('ends a Retry-After when its seconds have passed, with the clock set %s an hour meanwhile', async (_, step) => {
    const store = await connectedStore()
    mockSyncGet.mockRejectedValueOnce(new FakeApiError('Te veel verzoeken', 429, 25))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + step)

    await vi.advanceTimersByTimeAsync(20_000)
    expect(mockSyncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockSyncGet).toHaveBeenCalledTimes(3)
    store.stopPolling()
  })
})

describe('polledAt - when the server last answered a poll', () => {
  it('is set by every poll the server answers, and by nothing else', async () => {
    const store = await freshStore()
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    await store.load('assessment-1')
    expect(store.polledAt).toBeNull()
    vi.useFakeTimers({ now: new Date('2026-04-12T12:00:00.000Z') })
    store.startPolling()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.polledAt).toBe(Date.parse('2026-04-12T12:00:10.000Z'))

    mockSyncGet.mockRejectedValue(new FakeApiError('Forbidden', 403))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(store.polledAt).toBe(Date.parse('2026-04-12T12:00:10.000Z'))

    mockSyncGet.mockResolvedValue(syncResponse())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(store.polledAt).toBe(Date.parse('2026-04-12T12:00:40.000Z'))

    store.reset()
    expect(store.polledAt).toBeNull()
  })

  it('stays as it was when the comments of that poll could not be fetched', async () => {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockRejectedValue(new FakeApiError('Forbidden', 403))
    vi.useFakeTimers()
    store.startPolling()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(store.polledAt).toBeNull()
    store.stopPolling()
  })
})

describe('the mark on a poll that says whether the tab has its live connection', () => {
  async function pollingStore() {
    const store = await freshStore()
    store.assessmentId = 'assessment-1'
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    vi.useFakeTimers()
    store.startPolling()
    return store
  }

  const marks = () => mockSyncGet.mock.calls.map(([, live]) => live)

  it('sends no mark with the switch off, connected or not', async () => {
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)
    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(40_000)

    expect(mockSyncGet.mock.calls.length).toBeGreaterThan(1)
    expect(mockSyncGet.mock.calls.every((call) => call[0] === 'assessment-1')).toBe(true)
    expect(marks().every((live) => live === undefined)).toBe(true)
    store.stopPolling()
  })

  it('says wanted while the switch is on and the connection is not there', async () => {
    liveConfig.liveEnabled = true
    const store = await pollingStore()

    await vi.advanceTimersByTimeAsync(30_000)

    expect(marks()).toEqual(['wanted', 'wanted', 'wanted'])
    store.stopPolling()
  })

  it('says connected while the connection is up, and wanted again once it is gone', async () => {
    liveConfig.liveEnabled = true
    const store = await pollingStore()
    await vi.advanceTimersByTimeAsync(10_000)

    store.setLiveConnected(true)
    await vi.advanceTimersByTimeAsync(40_000)
    store.setLiveConnected(false)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(marks()).toEqual(['wanted', 'connected', 'connected', 'wanted'])
    store.stopPolling()
  })

  it('says wanted again on the next assessment, until its own connection is up', async () => {
    liveConfig.liveEnabled = true
    const store = await pollingStore()
    store.setLiveConnected(true)
    store.reset()

    store.assessmentId = 'assessment-2'
    store.startPolling()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockSyncGet.mock.calls).toEqual([['assessment-2', 'wanted']])
    store.stopPolling()
  })

  it('leaves the first fetch of an assessment unmarked: no tab has its connection by then', async () => {
    liveConfig.liveEnabled = true
    mockSyncGet.mockResolvedValue(syncResponse())
    mockCommentsList.mockResolvedValue(commentsResponse())
    const store = await freshStore()

    await store.load('assessment-1')

    expect(mockSyncGet.mock.calls).toEqual([['assessment-1']])
  })
})
