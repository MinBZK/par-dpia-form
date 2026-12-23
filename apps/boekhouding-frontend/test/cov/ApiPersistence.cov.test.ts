/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { effectScope, nextTick, watch } from 'vue'
import {
  useTaskStore,
  useAnswerStore,
  useSchemaStore,
  FormType,
  OUTPUT_SCHEMA_URL,
} from '@overheid-assessment/core'

// ApiError/SessionExpiredError must be real classes so `instanceof` checks inside ApiPersistence work.
const mockGet = vi.fn()
const mockUpdate = vi.fn()

class MockApiError extends Error {
  status: number
  retryAfterSeconds?: number
  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
  }
}
class MockSessionExpiredError extends Error {
  constructor() {
    super('Sessie verlopen')
    this.name = 'SessionExpiredError'
  }
}

vi.mock('../../src/api', () => ({
  assessments: {
    get: (...args: unknown[]) => mockGet(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
  },
  ApiError: MockApiError,
  SessionExpiredError: MockSessionExpiredError,
}))

function buildSchema(urn: string) {
  return {
    name: 'Test',
    urn,
    version: '3.0',
    description: 'Test schema',
    tasks: [
      {
        id: '0',
        task: 'Inleiding',
        type: ['task_group'],
        is_official_id: false,
        tasks: [
          { id: '0.1', task: 'Titel van de verwerking', type: ['text_input'], is_official_id: true },
        ],
      },
      {
        id: '1',
        task: 'Beschrijving',
        type: ['task_group'],
        is_official_id: false,
        tasks: [
          { id: '1.1', task: 'Beschrijf de verwerking', type: ['open_text'], is_official_id: true },
        ],
      },
      {
        id: '2',
        task: 'Persoonsgegevens',
        type: ['task_group'],
        is_official_id: false,
        tasks: [
          {
            id: '2.1',
            task: 'Categorieën',
            type: ['task_group'],
            repeatable: true,
            is_official_id: true,
            tasks: [
              { id: '2.1.1', task: 'Soort gegeven', type: ['text_input'], is_official_id: true },
              { id: '2.1.2', task: 'Betrokkenen', type: ['text_input'], is_official_id: true },
            ],
          },
        ],
      },
    ],
  }
}

function initStores() {
  const schemaStore = useSchemaStore()
  schemaStore.init({ dpia: buildSchema('urn:nl:dpia:3.0'), preScan: buildSchema('urn:nl:prescan:1.0') })

  const taskStore = useTaskStore()
  taskStore.setActiveNamespace(FormType.DPIA)
  taskStore.init(buildSchema('urn:nl:dpia:3.0').tasks as never)
  taskStore.isInitialized[FormType.DPIA] = true

  const answerStore = useAnswerStore()
  answerStore.setActiveNamespace(FormType.DPIA)

  return { schemaStore, taskStore, answerStore }
}

function getResponse(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    currentVersion: 1,
    updatedAt: '2026-04-12T12:00:00.000Z',
    state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: {} },
    ...overrides,
  }
}

// Every editor a test makes is torn down after it. One that stays alive keeps its
// listener on the document, its watchers and its timers, and saves through the
// mocks of a later test.
const editorsOfThisTest: (() => void)[] = []

async function loadModule() {
  const module = await import('../../src/ApiPersistence')
  const createApiPersistence: typeof module.createApiPersistence = (...args) => {
    const p = module.createApiPersistence(...args)
    const scope = effectScope()
    const setupWatchers = p.setupWatchers
    const teardowns: (() => void)[] = []
    p.setupWatchers = () => {
      const teardown = scope.run(setupWatchers)!
      teardowns.push(teardown)
      return teardown
    }
    editorsOfThisTest.push(() => {
      // Only the teardown marks an editor as gone, also one that never watched.
      if (teardowns.length === 0) p.setupWatchers()
      teardowns.forEach(teardown => teardown())
      scope.stop()
    })
    return p
  }
  return { createApiPersistence }
}

beforeEach(() => {
  setActivePinia(createPinia())
  mockGet.mockReset()
  mockUpdate.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  editorsOfThisTest.splice(0).forEach(tearDown => tearDown())
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('createApiPersistence — shape', () => {
  it('returns persistence provider, conflictState and sync', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')

    expect(typeof p.saveAppState).toBe('function')
    expect(typeof p.loadAppState).toBe('function')
    expect(typeof p.applyAppState).toBe('function')
    expect(typeof p.clearSavedState).toBe('function')
    expect(typeof p.setupWatchers).toBe('function')
    expect(typeof p.flushSave).toBe('function')
    expect(typeof p.restoreUiState).toBe('function')
    expect(typeof p.snapshotBaseline).toBe('function')
    expect(p.conflictState.active).toBe(false)
    expect(p.sync.knownVersion.value).toBeUndefined()
    expect(p.sync.hasDeferredChanges()).toBe(false)
  })

  it('accepts an explicit namespace argument (pinnedNamespace branch)', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1', FormType.DPIA)
    expect(p).toBeDefined()
  })
})

describe('loadAppState', () => {
  it('loads server state and tracks version / updatedAt', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, updatedAt: '2026-04-12T14:00:00.000Z' }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)

    expect(state).not.toBeNull()
    expect(p.sync.knownVersion.value).toBe(5)
    expect(p.sync.knownUpdatedAt.value).toBe('2026-04-12T14:00:00.000Z')
  })

  it('pins the active namespace when none was provided', async () => {
    const { taskStore } = initStores()
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    mockGet.mockResolvedValueOnce(getResponse({
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:prescan:1.0' }, answers: {} },
    }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.PRE_SCAN)
    expect(mockGet).toHaveBeenCalledWith('a1')
  })

  it('does not re-pin when namespace was supplied to the factory', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse())
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1', FormType.DPIA)
    const state = await p.loadAppState(FormType.DPIA)
    expect(state).not.toBeNull()
  })

  it('returns null and sets empty baseline for a new/empty assessment', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({ state: {} }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state).toBeNull()
  })

  it('returns null when state is undefined (falsy)', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({ state: undefined }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state).toBeNull()
  })

  it('logs and returns null when the API throws', async () => {
    initStores()
    mockGet.mockRejectedValueOnce(new Error('netwerkfout'))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state).toBeNull()
    expect(console.error).toHaveBeenCalled()
  })
})

describe('normalizeServerResponse (via loadAppState)', () => {
  it('returns empty state when server data has no metadata', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({ state: { answers: { '1.1': { value: 'x' } } } }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state).toEqual({ metadata: { createdAt: expect.any(String) }, answers: {} })
  })

  it('handles the old namespace-wrapped answers format', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { [FormType.DPIA]: { '1.1': { value: 'genest' } }, [FormType.PRE_SCAN]: {} },
        taskState: { [FormType.DPIA]: { completedRootTaskIds: ['0'] } },
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state!.answers['1.1']).toEqual({ value: 'genest' })
    expect(state!.metadata.completedTasks).toEqual(['0'])
  })

  it('handles namespaced format falling back to metadata.completedTasks', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0', completedTasks: ['1'] },
        answers: { [FormType.PRE_SCAN]: { '0.1': { value: 'Klantenadministratie' } } },
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state!.answers).toEqual({})
    expect(state!.metadata.completedTasks).toEqual(['1'])
  })

  it('handles the flat (non-namespaced) format with completedTasks', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0', completedTasks: ['0', '1'] },
        answers: { '1.1': { value: 'plat' } },
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state!.answers['1.1']).toEqual({ value: 'plat' })
    expect(state!.metadata.completedTasks).toEqual(['0', '1'])
  })

  it('omits completedTasks when none are present (flat format)', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: 'plat' } },
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect('completedTasks' in state!.metadata).toBe(false)
  })

  it('still works when the schema store has no URN for a namespace (getUrn throws)', async () => {
    setActivePinia(createPinia())
    const taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    const answerStore = useAnswerStore()
    answerStore.setActiveNamespace(FormType.DPIA)
    useSchemaStore()

    mockGet.mockResolvedValueOnce(getResponse({
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: 'x' } },
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1', FormType.DPIA)
    const state = await p.loadAppState(FormType.DPIA)
    expect(state!.answers['1.1']).toEqual({ value: 'x' })
  })
})

describe('applyAppState', () => {
  it('applies state to the stores', async () => {
    const { answerStore, taskStore } = initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')

    p.applyAppState({
      metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0', completedTasks: ['0'] },
      answers: { '1.1': { value: 'toegepast' } as never },
    })

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'toegepast' })
    expect(taskStore.completedRootTaskIds[FormType.DPIA].has('0')).toBe(true)
  })
})

describe('snapshotBaseline + restorePendingFromSession', () => {
  it('captures a baseline and restores pending session changes', async () => {
    const { answerStore } = initStores()
    sessionStorage.setItem('pending:a1', JSON.stringify([
      ['1.1', { key: '1.1', value: { value: 'uit sessie' } }],
      ['completed.0', { key: 'completed.0', value: true }],
      ['del', { key: 'del', value: null }],
    ]))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.snapshotBaseline()

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'uit sessie' })
    expect(answerStore.answers[FormType.DPIA]['del']).toBeUndefined()
  })

  it('ignores malformed session JSON', async () => {
    initStores()
    sessionStorage.setItem('pending:a1', '{not json')
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(() => p.snapshotBaseline()).not.toThrow()
  })

  it('returns early when no pending session entry exists', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(() => p.snapshotBaseline()).not.toThrow()
  })
})

describe('saveUiState / restoreUiState (via setupWatchers)', () => {
  it('saves currentRootTaskId to localStorage when initialized', async () => {
    const { taskStore } = initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const teardown = p.setupWatchers()

    taskStore.currentRootTaskId[FormType.DPIA] = '2'
    await nextTick()

    const raw = localStorage.getItem('ui:a1')
    expect(raw).not.toBeNull()
    expect(JSON.parse(raw!).currentRootTaskId).toBe('2')
    teardown()
  })

  it('does not save UI state when the namespace is not initialized', async () => {
    const { taskStore } = initStores()
    taskStore.isInitialized[FormType.DPIA] = false
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const teardown = p.setupWatchers()

    taskStore.currentRootTaskId[FormType.DPIA] = '2'
    await nextTick()

    expect(localStorage.getItem('ui:a1')).toBeNull()
    teardown()
  })

  it('restoreUiState applies saved currentRootTaskId', async () => {
    const { taskStore } = initStores()
    localStorage.setItem('ui:a1', JSON.stringify({ currentRootTaskId: '1' }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.restoreUiState()
    expect(taskStore.currentRootTaskId[FormType.DPIA]).toBe('1')
  })

  it('restoreUiState returns early when nothing saved', async () => {
    const { taskStore } = initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.restoreUiState()
    expect(taskStore.currentRootTaskId[FormType.DPIA]).toBe('0')
  })

  it('restoreUiState ignores empty currentRootTaskId', async () => {
    initStores()
    localStorage.setItem('ui:a1', JSON.stringify({ currentRootTaskId: '' }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(() => p.restoreUiState()).not.toThrow()
  })

  it('restoreUiState ignores malformed JSON', async () => {
    initStores()
    localStorage.setItem('ui:a1', '{bad')
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(() => p.restoreUiState()).not.toThrow()
  })
})

describe('setupWatchers — answers / instances / visibility / teardown', () => {
  it('schedules a debounced save when answers change', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse())
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'gewijzigd', lastEditedAt: 't' }
    await nextTick()
    await vi.runAllTimersAsync()

    expect(mockUpdate).toHaveBeenCalled()
    teardown()
  })

  it('does not schedule a save when the namespace is not initialized', async () => {
    vi.useFakeTimers()
    const { answerStore, taskStore } = initStores()
    taskStore.isInitialized[FormType.DPIA] = false

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    await Promise.resolve()
    vi.advanceTimersByTime(500)
    await vi.runAllTimersAsync()

    expect(mockUpdate).not.toHaveBeenCalled()
    teardown()
  })

  it('marks instances dirty and saves when taskInstances change (initialized)', async () => {
    vi.useFakeTimers()
    const { taskStore } = initStores()
    mockGet.mockResolvedValue(getResponse())
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    const teardown = p.setupWatchers()

    taskStore.addRepeatableTaskInstance('2.1')
    await nextTick()
    await vi.runAllTimersAsync()

    expect(mockUpdate).toHaveBeenCalled()
    teardown()
  })

  it('does not mark instances dirty when not initialized', async () => {
    vi.useFakeTimers()
    const { taskStore } = initStores()
    taskStore.isInitialized[FormType.DPIA] = false

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const teardown = p.setupWatchers()

    taskStore.taskInstances[FormType.DPIA]['ghost'] = {
      id: 'ghost', taskId: 'x', groupId: 'g', parentInstanceId: null, childInstanceIds: [],
    }
    await Promise.resolve()
    vi.advanceTimersByTime(500)
    await vi.runAllTimersAsync()

    expect(mockUpdate).not.toHaveBeenCalled()
    teardown()
  })

  it('flushes a pending debounce on visibilitychange=hidden and saves', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse())
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'zichtbaarheid', lastEditedAt: 't' }
    await nextTick()

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.runAllTimersAsync()

    expect(mockUpdate).toHaveBeenCalled()
    teardown()
  })

  it('ignores visibilitychange when there is no pending debounce', async () => {
    vi.useFakeTimers()
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const teardown = p.setupWatchers()

    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.runAllTimersAsync()

    expect(mockUpdate).not.toHaveBeenCalled()
    teardown()
  })

  it('teardown clears a pending debounce timer', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse())

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'pending', lastEditedAt: 't' }
    await Promise.resolve()
    teardown()
    vi.advanceTimersByTime(500)
    await vi.runAllTimersAsync()

    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('flushSave', () => {
  it('saves a scheduled debounce immediately, exactly once', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse())
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'vlak voor Volgende', lastEditedAt: 't' }
    await nextTick()
    expect(mockUpdate).not.toHaveBeenCalled()

    p.flushSave()

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][1].answers['1.1']).toEqual(
      expect.objectContaining({ value: 'vlak voor Volgende' }),
    )

    vi.advanceTimersByTime(500)
    await vi.runAllTimersAsync()
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    teardown()
  })

  it('does not save when no debounce is scheduled', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse())
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'al opgeslagen', lastEditedAt: 't' }
    await nextTick()
    await vi.runAllTimersAsync()
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    p.flushSave()
    await vi.runAllTimersAsync()

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    teardown()
  })

  it('is a no-op when nothing is scheduled', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(() => p.flushSave()).not.toThrow()
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('clearSavedState', () => {
  it('clears server state and localStorage', async () => {
    initStores()
    localStorage.setItem('ui:a1', JSON.stringify({ currentRootTaskId: '2' }))
    mockUpdate.mockResolvedValueOnce(getResponse())
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.clearSavedState(FormType.DPIA)
    expect(mockUpdate).toHaveBeenCalledWith('a1', expect.objectContaining({
      $schema: OUTPUT_SCHEMA_URL,
      answers: {},
      metadata: expect.objectContaining({
        createdAt: expect.any(String),
        urn: expect.stringContaining('urn:nl:dpia'),
      }),
    }))
    expect(localStorage.getItem('ui:a1')).toBeNull()
  })

  it('logs when clearing fails', async () => {
    initStores()
    mockUpdate.mockRejectedValueOnce(new Error('boom'))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.clearSavedState(FormType.DPIA)
    expect(console.error).toHaveBeenCalled()
  })
})

describe('saveAppState — early returns', () => {
  it('returns early when active namespace differs from pinned namespace', async () => {
    const { taskStore } = initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1', FormType.DPIA)
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    await p.saveAppState()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('returns early when there are no pending changes and instances are clean', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    await p.saveAppState()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('returns early when knownVersion is undefined (never loaded)', async () => {
    const { answerStore } = initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.snapshotBaseline()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'verandering', lastEditedAt: 't' }
    await p.saveAppState()
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('saveAppState — success path', () => {
  it('moves the time of the last own save, which the poll compares', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1, updatedAt: '2026-04-12T12:00:00.000Z' }))
    mockUpdate.mockResolvedValueOnce({ currentVersion: 2 })
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    await p.saveAppState()

    expect(p.sync.knownUpdatedAt.value).not.toBe('2026-04-12T12:00:00.000Z')
  })

  it('persists pending changes and updates known version', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 4 }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 5 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'nieuw antwoord', lastEditedAt: 't' }
    await p.saveAppState()

    expect(mockUpdate).toHaveBeenCalledWith('a1', expect.objectContaining({ $schema: expect.any(String) }), { expectedVersion: 4 })
    expect(p.sync.knownVersion.value).toBe(5)
  })

  it('saves when only instances are dirty (no field changes)', async () => {
    vi.useFakeTimers()
    const { taskStore } = initStores()
    mockGet.mockResolvedValue(getResponse({ currentVersion: 1 }))
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    taskStore.addRepeatableTaskInstance('2.1')
    await nextTick()
    await vi.runAllTimersAsync()

    expect(mockUpdate).toHaveBeenCalled()
    teardown()
  })

  it('handles a server update that does not return a new version', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 4 }))
    mockUpdate.mockResolvedValueOnce(undefined)

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'antwoord', lastEditedAt: 't' }
    await p.saveAppState()
    expect(p.sync.knownVersion.value).toBe(4)
  })

  it('includes _prescanAnswers when the active namespace is DPIA and prescan data exists', async () => {
    const { answerStore } = initStores()
    answerStore.answers[FormType.PRE_SCAN]['0.1'] = { value: 'prescan waarde', lastEditedAt: 't' }
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'nieuw', lastEditedAt: 't' }
    await p.saveAppState()

    const payload = mockUpdate.mock.calls[0][1]
    expect(payload._prescanAnswers).toEqual({ '0.1': { value: 'prescan waarde', lastEditedAt: 't' } })
  })

  it('builds grouped answers for repeatable tasks (buildApiState groupAnswers branch)', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['2.1.1[0]'] = { value: 'E-mail', lastEditedAt: 't' }
    await p.saveAppState()

    const payload = mockUpdate.mock.calls[0][1]
    expect(Array.isArray(payload.answers['2.1'])).toBe(true)
  })

  it('emits completedTasks in metadata when tasks are completed', async () => {
    const { taskStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    taskStore.completedRootTaskIds[FormType.DPIA] = new Set(['1', '0'])
    await p.saveAppState()

    const payload = mockUpdate.mock.calls[0][1]
    expect(payload.metadata.completedTasks).toEqual(['0', '1'])
  })
})

describe('saveAppState — one PUT at a time', () => {
  it('queues a second save instead of sending it alongside the first', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse({ currentVersion: 4 }))

    let releaseFirst: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = resolve }))
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 6 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eerste', lastEditedAt: 't' }
    const first = p.saveAppState()
    await Promise.resolve()

    // Second edit while the first PUT is still in flight.
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'tweede', lastEditedAt: 't' }
    await p.saveAppState()
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    releaseFirst!(getResponse({ currentVersion: 5 }))
    await first
    await vi.runAllTimersAsync()

    // The queued save went out on its own, with the version the first one returned.
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 5 })
    vi.useRealTimers()
  })

  it('does not queue anything when no save is in flight', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse({ currentVersion: 4 }))
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 5 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eenmalig', lastEditedAt: 't' }
    await p.saveAppState()
    await p.saveAppState()

    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })
})

describe('saveAppState — error handling', () => {
  it('persists pending to session on SessionExpiredError', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    mockUpdate.mockRejectedValueOnce(new MockSessionExpiredError())

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'verloren sessie', lastEditedAt: 't' }
    await p.saveAppState()

    const raw = sessionStorage.getItem('pending:a1')
    expect(raw).not.toBeNull()
    expect(raw).toContain('1.1')
  })

  it('writes the list anew when a later save finds the session over again, with what waits by then', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    mockUpdate.mockRejectedValue(new MockSessionExpiredError())
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eerste', lastEditedAt: 't' }
    await p.saveAppState()
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'daarna getypt', lastEditedAt: 't' }
    await p.saveAppState()

    expect(sessionStorage.getItem('pending:a1')).toContain('daarna getypt')
  })

  it('logs an unexpected non-409 ApiError', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    await p.saveAppState()
    expect(console.error).toHaveBeenCalled()
  })

  it('logs a generic (non-API) error', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    mockUpdate.mockRejectedValueOnce(new Error('iets ging mis'))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    await p.saveAppState()
    expect(console.error).toHaveBeenCalledWith('Failed to save form state to API:', expect.any(Error))
  })
})

describe('saveAppState — failure state and retry', () => {
  async function persistenceWithPendingChange() {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    return p
  }

  it('stays quiet after a single failure, so one blip does not alarm the user', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))
    const p = await persistenceWithPendingChange()

    await p.saveAppState()

    expect(p.sync.saveFailing.value).toBe(false)
  })

  it('reports failing once the first retry also fails', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Serverfout', 500))
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await vi.advanceTimersByTimeAsync(5000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.saveFailing.value).toBe(true)
  })

  it('escalates the delay when retries keep failing', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Serverfout', 500))
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await vi.advanceTimersByTimeAsync(5000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(10000)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
  })

  it('clears the failure state when a retry succeeds', async () => {
    vi.useFakeTimers()
    mockUpdate
      .mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      .mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      .mockResolvedValueOnce({ currentVersion: 2 })
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await vi.advanceTimersByTimeAsync(5000)
    expect(p.sync.saveFailing.value).toBe(true)

    await vi.advanceTimersByTimeAsync(15000)

    expect(p.sync.saveFailing.value).toBe(false)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('waits the Retry-After interval on a 429 instead of the default backoff', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Te veel verzoeken', 429, 30))
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(25000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
  })

  it('retrySaveNow() saves immediately and cancels the scheduled retry', async () => {
    vi.useFakeTimers()
    mockUpdate
      .mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      .mockResolvedValueOnce({ currentVersion: 2 })
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await p.sync.retrySaveNow()
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(60000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
  })

  it('retrySaveNow() simply saves when no retry is pending', async () => {
    vi.useFakeTimers()
    mockUpdate.mockResolvedValue({ currentVersion: 2 })
    const p = await persistenceWithPendingChange()

    await p.sync.retrySaveNow()

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.saveFailing.value).toBe(false)
  })

  it('schedules no retry when the session expired — logging in again drives the recovery', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockSessionExpiredError())
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await vi.advanceTimersByTimeAsync(60000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.saveFailing.value).toBe(false)
  })

  it('reports unsaved changes while a debounced save is still waiting to run', async () => {
    vi.useFakeTimers()
    mockUpdate.mockResolvedValue({ currentVersion: 2 })
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'net getypt', lastEditedAt: 't' }
    await nextTick()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('cancels a scheduled retry when a later save succeeds first', async () => {
    vi.useFakeTimers()
    mockUpdate
      .mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      .mockResolvedValueOnce({ currentVersion: 2 })
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await p.saveAppState()
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(60000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.saveFailing.value).toBe(false)
  })

  it('replaces a pending retry when a second attempt fails in the meantime', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Serverfout', 500))
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    await p.saveAppState()
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    // The first attempt's 5s timer must be gone, not left to fire alongside the
    // second attempt's 15s one.
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(10000)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
  })

  it('drops a pending retry when the editor tears down its watchers', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Serverfout', 500))
    const p = await persistenceWithPendingChange()
    const teardown = p.setupWatchers()

    await p.saveAppState()
    teardown()
    await vi.advanceTimersByTimeAsync(60000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('reports unsaved changes while a save is outstanding', async () => {
    vi.useFakeTimers()
    mockUpdate
      .mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      .mockResolvedValueOnce({ currentVersion: 2 })
    const p = await persistenceWithPendingChange()

    await p.saveAppState()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(5000)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })
})

describe('handleConflict (409) — auto-merge (no field overlap)', () => {
  it('auto-merges when the colleague changed a different field', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn wijziging', lastEditedAt: 't' }

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '0.1': { value: 'collega veld' } },
      },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 10 }))

    await p.saveAppState()

    expect(p.conflictState.active).toBe(false)
    expect(p.sync.knownVersion.value).toBe(10)
    expect(answerStore.answers[FormType.DPIA]['0.1']).toEqual({ value: 'collega veld' })
    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'mijn wijziging', lastEditedAt: 't' })
  })

  it('tries again with the version of the server when the server has no state to merge with', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 4, state: null }))
    mockUpdate.mockResolvedValueOnce({ currentVersion: 5 })

    await p.saveAppState()
    expect(p.conflictState.active).toBe(false)
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(5000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 4 })
    expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('x')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('aborts conflict handling when the conflict GET fails with SessionExpiredError', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockRejectedValueOnce(new MockSessionExpiredError())

    await p.saveAppState()
    expect(p.conflictState.active).toBe(false)
    expect(JSON.parse(sessionStorage.getItem('pending:a1')!)).toEqual([
      ['1.1', { key: '1.1', value: { value: 'x', lastEditedAt: 't' } }],
    ])
    // The login takes it from here: this is no failed save, and nothing tries again.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('counts a conflict it cannot look into as a failed save, and tries again', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockRejectedValueOnce(new Error('GET kapot'))

    await expect(p.saveAppState()).resolves.toBeUndefined()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)
    expect(p.sync.saveFailing.value).toBe(false)

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockRejectedValueOnce(new Error('GET kapot'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.saveFailing.value).toBe(true)

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 9, state: serverState({ '0.1': { value: 'van een collega' } }) }))
    mockUpdate.mockResolvedValueOnce({ currentVersion: 10 })
    await vi.advanceTimersByTimeAsync(15_000)

    expect(mockUpdate).toHaveBeenCalledTimes(4)
    expect(mockUpdate.mock.calls[3][1].answers['1.1'].value).toBe('x')
    expect(p.sync.saveFailing.value).toBe(false)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('clears a pending debounce timer on conflict', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    await nextTick()

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 10 }))

    await p.saveAppState()
    await vi.runAllTimersAsync()

    expect(p.conflictState.active).toBe(false)
    teardown()
  })

  it('handles update returning no version during auto-merge', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockResolvedValueOnce(undefined)

    await p.saveAppState()
    expect(p.sync.knownVersion.value).toBe(9)
  })
})

describe('handleConflict (409) — auto-merge retry failures', () => {
  it('aborts when the merged-state retry fails with SessionExpiredError', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockRejectedValueOnce(new MockSessionExpiredError())

    await p.saveAppState()
    expect(p.conflictState.active).toBe(false)
    // Only this user's edit: the server already holds what the colleague changed.
    expect(JSON.parse(sessionStorage.getItem('pending:a1')!)).toEqual([
      ['1.1', { key: '1.1', value: { value: 'mijn', lastEditedAt: 't' } }],
    ])
    // The login takes it from here: this is no failed save, and nothing tries again.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
  })

  it('still sends the edit when the merge failed and the server holds no answers to replace the form with', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0', completedTasks: ['0'] }, answers: {} },
    }))
    mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))
    mockUpdate.mockResolvedValueOnce({ currentVersion: 10 })

    await p.saveAppState()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)

    expect(mockUpdate).toHaveBeenCalledTimes(3)
    expect(mockUpdate.mock.calls[2][1].answers['1.1'].value).toBe('mijn')
    expect(mockUpdate.mock.calls[2][2]).toEqual({ expectedVersion: 9 })
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('recurses into handleConflict when the merged-state retry returns 409 again', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 11,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))

    await p.saveAppState()
    expect(p.sync.knownVersion.value).toBe(12)
  })

  it('logs when the merged-state retry fails with a generic error', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockRejectedValueOnce(new Error('retry kapot'))

    await p.saveAppState()
    expect(console.error).toHaveBeenCalledWith('Failed to save merged state:', expect.any(Error))
  })

  it('reports and retries when the merged-state retry fails with a generic error', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockRejectedValueOnce(new Error('retry kapot'))

    await p.saveAppState()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    const callsBeforeRetry = mockUpdate.mock.calls.length
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))
    await vi.advanceTimersByTimeAsync(5000)

    expect(mockUpdate.mock.calls.length).toBeGreaterThan(callsBeforeRetry)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('clears an earlier save failure once the auto-merge lands', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))
    await p.saveAppState()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'ander' } } },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))
    await vi.advanceTimersByTimeAsync(5000)

    expect(p.sync.knownVersion.value).toBe(12)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })
})

describe('handleConflict (409) — true conflict → dialog + resolution', () => {
  async function setupConflict() {
    const { answerStore, taskStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn tekst', lastEditedAt: 't' }
    taskStore.completedRootTaskIds[FormType.DPIA] = new Set(['1'])

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: 'collega tekst' } },
      },
    }))
    await p.saveAppState()
    await nextTick()
    return { p, answerStore, taskStore }
  }

  it('opens the conflict dialog with formatted fields', async () => {
    const { p } = await setupConflict()
    expect(p.conflictState.active).toBe(true)
    expect(p.conflictState.fields.length).toBeGreaterThan(0)
    const field = p.conflictState.fields.find(f => f.fieldId === '1.1')!
    expect(field).toBeDefined()
    expect(field.label).toContain('1.1')
    expect(field.myFormatted).toContain('mijn tekst')
    expect(field.theirFormatted).toContain('collega tekst')
  })

  it('resolves choosing "mine" and persists the resolved state', async () => {
    const { p, answerStore } = await setupConflict()
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()

    expect(p.conflictState.active).toBe(false)
    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'mijn tekst', lastEditedAt: 't' })
  })

  it('resolves choosing "theirs"', async () => {
    const { p, answerStore } = await setupConflict()
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))

    p.conflictState.resolve(new Map([['1.1', 'theirs']]))
    await nextTick()
    await Promise.resolve()

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'collega tekst' })
    expect(p.sync.knownVersion.value).toBe(12)
  })

  it('handles update returning no version during resolution', async () => {
    const { p } = await setupConflict()
    mockUpdate.mockResolvedValueOnce(undefined)
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()
    expect(p.sync.knownVersion.value).toBe(9)
  })

  it('recurses into handleConflict when the resolution save returns 409', async () => {
    const { p } = await setupConflict()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 20,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: 'collega tekst' }, '0.1': { value: 'iets anders' } },
      },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 21 }))

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await new Promise(resolve => setTimeout(resolve))

    expect(p.conflictState.active).toBe(false)
    expect(p.sync.knownVersion.value).toBe(21)
  })

  it('asks again when the colleague changed the chosen field once more in the meantime', async () => {
    const { p } = await setupConflict()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 20,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: 'collega, nog een keer' } },
      },
    }))

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await new Promise(resolve => setTimeout(resolve))

    expect(p.conflictState.active).toBe(true)
    const field = p.conflictState.fields.find(f => f.fieldId === '1.1')!
    expect(field.myFormatted).toContain('mijn tekst')
    expect(field.theirFormatted).toContain('collega, nog een keer')
  })

  it('logs when the resolution save fails with a generic error', async () => {
    const { p } = await setupConflict()
    mockUpdate.mockRejectedValueOnce(new Error('resolve kapot'))

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()

    expect(console.error).toHaveBeenCalledWith('Failed to save resolved state:', expect.any(Error))
  })

  it('reports and retries when the resolution save fails with a generic error', async () => {
    vi.useFakeTimers()
    const { p } = await setupConflict()
    mockUpdate.mockRejectedValueOnce(new Error('resolve kapot'))

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()

    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    const callsBeforeRetry = mockUpdate.mock.calls.length
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))
    await vi.advanceTimersByTimeAsync(5000)

    expect(mockUpdate.mock.calls.length).toBeGreaterThan(callsBeforeRetry)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('stays quiet when the resolution save hits an expired session', async () => {
    const { p } = await setupConflict()
    mockUpdate.mockRejectedValueOnce(new MockSessionExpiredError())

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()

    expect(p.sync.saveFailing.value).toBe(false)
    expect(console.error).not.toHaveBeenCalledWith('Failed to save resolved state:', expect.anything())
    expect(JSON.parse(sessionStorage.getItem('pending:a1')!)).toEqual([
      ['1.1', { key: '1.1', value: { value: 'mijn tekst', lastEditedAt: 't' } }],
      ['completed.1', { key: 'completed.1', value: true }],
    ])
  })

  it('clears an earlier save failure once the resolution lands', async () => {
    const { p } = await setupConflict()
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()

    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('resolve() is a no-op when there is no pending resolveCallback', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(() => p.conflictState.resolve(new Map())).not.toThrow()
  })
})

describe('handleRemoteChange', () => {
  async function loaded() {
    const fixtures = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    return { p, ...fixtures }
  }

  it('returns empty result when a conflict dialog is already open', async () => {
    const { p, answerStore, taskStore } = await loaded()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    taskStore.completedRootTaskIds[FormType.DPIA] = new Set(['1'])
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'collega' } } },
    }))
    await p.saveAppState()
    await nextTick()
    expect(p.conflictState.active).toBe(true)

    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(0)
    expect(result.activeSectionChanges).toEqual([])
  })

  it('syncs versions only when there is no content diff', async () => {
    const { p } = await loaded()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 7,
      updatedAt: '2026-04-12T15:00:00.000Z',
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: {} },
    }))

    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(0)
    expect(p.sync.knownVersion.value).toBe(7)
    expect(p.sync.knownUpdatedAt.value).toBe('2026-04-12T15:00:00.000Z')
  })

  it('returns empty result and aborts when fetch throws SessionExpiredError', async () => {
    const { p } = await loaded()
    mockGet.mockRejectedValueOnce(new MockSessionExpiredError())
    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(0)
  })

  it('rethrows when the fetch throws a non-session error', async () => {
    const { p } = await loaded()
    mockGet.mockRejectedValueOnce(new Error('netwerk kapot'))
    await expect(p.sync.handleRemoteChange('1')).rejects.toThrow('netwerk kapot')
  })

  it('returns empty result when fresh state is absent', async () => {
    const { p } = await loaded()
    mockGet.mockResolvedValueOnce(getResponse({ state: null }))
    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(0)
  })

  it('merges background-section changes immediately and defers active-section changes', async () => {
    const { p } = await loaded()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      updatedAt: '2026-04-12T16:00:00.000Z',
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '0.1': { value: 'achtergrond' }, '1.1': { value: 'actief' } },
      },
    }))

    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(1)
    expect(result.backgroundSectionLabels.length).toBe(1)
    expect(result.activeSectionChanges.length).toBe(1)
    expect(result.activeSectionFieldLabels.length).toBe(1)
    expect(p.sync.hasDeferredChanges()).toBe(true)
    expect(p.sync.knownVersion.value).toBe(8)
  })

  it('does not save again after a background merge when nothing of its own is pending', async () => {
    vi.useFakeTimers()
    const { p } = await loaded()
    const teardown = p.setupWatchers()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '0.1': { value: 'achtergrond' } },
      },
    }))
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 9 }))

    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(1)
    await vi.runAllTimersAsync()
    expect(mockUpdate).not.toHaveBeenCalled()
    teardown()
  })

  it('still sends an edit made before the poll once the background change is merged', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await loaded()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn lokaal', lastEditedAt: 't' }
    await Promise.resolve()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '0.1': { value: 'achtergrond' } },
      },
    }))
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 9 }))

    await p.sync.handleRemoteChange('1')
    await vi.runAllTimersAsync()
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    const sent = mockUpdate.mock.calls[0][1] as { answers: Record<string, { value: unknown }> }
    expect(sent.answers['1.1'].value).toBe('mijn lokaal')
    expect(sent.answers['0.1'].value).toBe('achtergrond')
    expect(mockUpdate.mock.calls[0][2]).toEqual({ expectedVersion: 8 })
    teardown()
  })

  it('takes a colleague’s cleared answer and completed section into the baseline', async () => {
    vi.useFakeTimers()
    const { answerStore, taskStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 1,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '0.1': { value: 'weg', lastEditedAt: 't' } },
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.applyAppState((await p.loadAppState(FormType.DPIA))!)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0', completedTasks: ['0'] }, answers: {} },
    }))
    const result = await p.sync.handleRemoteChange('1')
    await vi.runAllTimersAsync()

    expect(result.backgroundMerged).toBe(2)
    expect(answerStore.answers[FormType.DPIA]['0.1']).toBeUndefined()
    expect(taskStore.completedRootTaskIds[FormType.DPIA].has('0')).toBe(true)
    expect(mockUpdate).not.toHaveBeenCalled()
    teardown()
  })

  it('treats a completed-task change as a section change (getRootTaskForField completed branch)', async () => {
    const { p } = await loaded()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0', completedTasks: ['1'] },
        answers: {},
      },
    }))
    const result = await p.sync.handleRemoteChange('1')
    expect(result.activeSectionChanges.some(c => c.fieldId === 'completed.1')).toBe(true)
  })

  it('handles an unknown field id against an empty (PRE_SCAN) task map', async () => {
    initStores()
    const taskStore = useTaskStore()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 1,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:prescan:1.0' }, answers: {} },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1', FormType.PRE_SCAN)
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    await p.loadAppState(FormType.PRE_SCAN)
    p.snapshotBaseline()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:prescan:1.0' },
        answers: { '9.9': { value: 'onbekend veld' } },
      },
    }))
    const result = await p.sync.handleRemoteChange('does-not-match')
    expect(result.backgroundMerged).toBe(1)
    expect(result.backgroundSectionLabels).toEqual(['9.9'])
  })

  it('walks the parent chain to find the root for a nested field', async () => {
    const { p } = await loaded()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '2.1': [{ _index: 0, '2.1.1': { value: 'genest' } }] },
      },
    }))
    const result = await p.sync.handleRemoteChange('9')
    expect(result.backgroundMerged).toBe(1)
    expect(result.backgroundSectionLabels.length).toBe(1)
  })
})

describe('applyDeferredChanges + applyDeferredOnNavigate + hasDeferredChanges', () => {
  async function loadedWithDeferred(activeFieldValue = 'collega actief') {
    const fixtures = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      updatedAt: '2026-04-12T16:00:00.000Z',
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: activeFieldValue } },
      },
    }))
    const result = await p.sync.handleRemoteChange('1')
    return { p, result, ...fixtures }
  }

  it('returns merged when no deferred changes exist', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(await p.sync.applyDeferredChanges()).toBe('merged')
  })

  it('returns stale when changeId does not match', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(await p.sync.applyDeferredChanges(999)).toBe('stale')
  })

  it('applies deferred changes (no conflict) and schedules a save', async () => {
    vi.useFakeTimers()
    const { p, result, answerStore } = await loadedWithDeferred()
    expect(p.sync.hasDeferredChanges()).toBe(true)
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 9 }))

    const outcome = await p.sync.applyDeferredChanges(result.changeId)
    expect(outcome).toBe('merged')
    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'collega actief' })
    expect(p.sync.knownVersion.value).toBe(8)
    await vi.runAllTimersAsync()
    expect(p.sync.hasDeferredChanges()).toBe(false)
  })

  it('opens the conflict dialog when the user changed the same deferred field differently', async () => {
    const { p, result, answerStore } = await loadedWithDeferred('collega waarde')
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn waarde', lastEditedAt: 't' }

    const outcome = await p.sync.applyDeferredChanges(result.changeId)
    await nextTick()
    expect(outcome).toBe('conflict')
    expect(p.conflictState.active).toBe(true)
    expect(p.conflictState.fields.some(f => f.fieldId === '1.1')).toBe(true)
  })

  it('merges deferred when the user changed the same field to the SAME value (no conflict)', async () => {
    vi.useFakeTimers()
    const { p, result, answerStore } = await loadedWithDeferred('zelfde waarde')
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'zelfde waarde' }
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 9 }))

    const outcome = await p.sync.applyDeferredChanges(result.changeId)
    expect(outcome).toBe('merged')
    await vi.runAllTimersAsync()
    teardownTimers()
  })

  it('resolves a deferred conflict via the dialog (mine)', async () => {
    const { p, result, answerStore } = await loadedWithDeferred('collega waarde')
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn waarde', lastEditedAt: 't' }
    await p.sync.applyDeferredChanges(result.changeId)
    await nextTick()
    expect(p.conflictState.active).toBe(true)

    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 20 }))
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()

    expect(p.conflictState.active).toBe(false)
    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'mijn waarde', lastEditedAt: 't' })
    expect(p.sync.knownVersion.value).toBe(8)
  })

  it('resolves a deferred conflict via the dialog (theirs)', async () => {
    const { p, result, answerStore } = await loadedWithDeferred('collega waarde')
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn waarde', lastEditedAt: 't' }
    await p.sync.applyDeferredChanges(result.changeId)
    await nextTick()

    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 20 }))
    p.conflictState.resolve(new Map([['1.1', 'theirs']]))
    await nextTick()
    await Promise.resolve()

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'collega waarde' })
  })

  it('guards against concurrent invocations (applyingDeferred)', async () => {
    const { p, result } = await loadedWithDeferred()
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 9 }))
    const first = p.sync.applyDeferredChanges(result.changeId)
    const second = p.sync.applyDeferredChanges(result.changeId)
    const [, r2] = await Promise.all([first, second])
    expect(r2).toBe('stale')
  })

  it('applyDeferredOnNavigate silently applies deferred changes', async () => {
    const { p, answerStore } = await loadedWithDeferred()
    expect(p.sync.hasDeferredChanges()).toBe(true)
    p.sync.applyDeferredOnNavigate()
    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'collega actief' })
    expect(p.sync.knownVersion.value).toBe(8)
    expect(p.sync.hasDeferredChanges()).toBe(false)
  })

  it('applyDeferredOnNavigate is a no-op without deferred changes', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    expect(() => p.sync.applyDeferredOnNavigate()).not.toThrow()
  })
})

describe('saveAppState with deferred changes (handles them first)', () => {
  it('processes deferred changes before saving (merged path)', async () => {
    vi.useFakeTimers()
    const fixtures = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: 'collega' } },
      },
    }))
    await p.sync.handleRemoteChange('1')
    expect(p.sync.hasDeferredChanges()).toBe(true)

    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 9 }))
    await p.saveAppState()
    await vi.runAllTimersAsync()
    expect(fixtures.answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'collega' })
  })
})

describe('waitForSaveComplete (via handleRemoteChange during in-flight save)', () => {
  it('waits for an in-flight save to finish before fetching fresh state', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }

    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    mockUpdate.mockImplementationOnce(async () => {
      await gate
      return getResponse({ currentVersion: 2 })
    })

    const savePromise = p.saveAppState()
    await Promise.resolve()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 2,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'mijn' } } },
    }))
    const remotePromise = p.sync.handleRemoteChange('1')

    release()
    await savePromise
    const result = await remotePromise
    expect(result).toBeDefined()
  })
})

describe('formatConflictValue (via conflict dialog field formatting)', () => {
  async function conflictWith(
    myValue: unknown,
    theirValue: unknown,
    fieldId: string,
  ) {
    const { answerStore, taskStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA][fieldId] = myValue as never
    taskStore.completedRootTaskIds[FormType.DPIA] = new Set(['1'])

    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { [fieldId]: theirValue },
      },
    }))
    await p.saveAppState()
    await nextTick()
    return p
  }

  it('formats wrapped boolean values as Ja/Nee', async () => {
    const p = await conflictWith({ value: true }, { value: false }, '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('Ja')
    expect(f.theirFormatted).toBe('Nee')
  })

  it('formats wrapped string-boolean values as Ja/Nee', async () => {
    const p = await conflictWith({ value: 'true' }, { value: 'false' }, '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('Ja')
    expect(f.theirFormatted).toBe('Nee')
  })

  it('formats wrapped empty arrays as "Geen selectie" and non-empty arrays as a list', async () => {
    const p = await conflictWith({ value: [] }, { value: ['<b>A</b>', 'B'] }, '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('Geen selectie')
    expect(f.theirFormatted).toContain('<li>')
    expect(f.theirFormatted).toContain('A')
    expect(f.theirFormatted).not.toContain('<b>')
  })

  it('formats wrapped string values with HTML escaped and newlines as <br>', async () => {
    const p = await conflictWith({ value: 'regel1\nregel2' }, { value: 'andere <i>tekst</i>' }, '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toContain('<br>')
    expect(f.theirFormatted).toContain('andere')
  })

  it('formats plain string "true"/"false" values', async () => {
    const p = await conflictWith('true', 'false', '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('Ja')
    expect(f.theirFormatted).toBe('Nee')
  })

  it('formats a plain non-boolean string with HTML escaped', async () => {
    const p = await conflictWith('plain a', 'plain b', '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('plain a')
    expect(f.theirFormatted).toBe('plain b')
  })

  it('formats an empty plain string as "Leeg"', async () => {
    const p = await conflictWith('', 'iets', '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('Leeg')
  })

  it('formats null/undefined values as "Leeg" and primitive booleans', async () => {
    const p = await conflictWith(true, null, '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('Ja')
    expect(f.theirFormatted).toBe('Leeg')
  })

  it('formats a bare boolean false (non-completed field) as "Nee"', async () => {
    const p = await conflictWith(false, true, '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('Nee')
    expect(f.theirFormatted).toBe('Ja')
  })

  it('formats a non-string, non-boolean, non-object scalar via JSON.stringify', async () => {
    const p = await conflictWith(42, 43, '1.1')
    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.myFormatted).toBe('42')
    expect(f.theirFormatted).toBe('43')
  })
})

describe('getFieldLabel — truncation and unknown fields', () => {
  it('truncates a very long task label to 80 chars with ellipsis', async () => {
    setActivePinia(createPinia())
    const longText = 'A'.repeat(120)
    const schemaStore = useSchemaStore()
    const schema = {
      name: 'Test', urn: 'urn:nl:dpia:3.0', version: '3.0', description: 'd',
      tasks: [
        { id: '0', task: 'Inleiding', type: ['task_group'], tasks: [] },
        { id: '1', task: 'Sectie', type: ['task_group'], is_official_id: false, tasks: [
          { id: '1.1', task: longText, type: ['text_input'], is_official_id: true },
        ] },
      ],
    }
    schemaStore.init({ dpia: schema, preScan: schema })
    const taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    taskStore.init(schema.tasks as never)
    taskStore.isInitialized[FormType.DPIA] = true
    const answerStore = useAnswerStore()
    answerStore.setActiveNamespace(FormType.DPIA)

    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'collega' } } },
    }))
    await p.saveAppState()
    await nextTick()

    const f = p.conflictState.fields.find(x => x.fieldId === '1.1')!
    expect(f.label.endsWith('...')).toBe(true)
    expect(f.label).toBe('1.1. ' + 'A'.repeat(77) + '...')
  })

  it('falls back to the fieldId when the task is unknown', async () => {
    const { answerStore, taskStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['99.9'] = { value: 'mijn', lastEditedAt: 't' }
    taskStore.completedRootTaskIds[FormType.DPIA] = new Set(['1'])
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '99.9': { value: 'collega' } } },
    }))
    await p.saveAppState()
    await nextTick()

    const f = p.conflictState.fields.find(x => x.fieldId === '99.9')!
    expect(f.label).toBe('99.9')
  })
})

describe('getSectionLabel truncation (via handleRemoteChange background label)', () => {
  it('truncates section labels longer than 60 characters', async () => {
    setActivePinia(createPinia())
    const longSection = 'B'.repeat(100)
    const schema = {
      name: 'Test', urn: 'urn:nl:dpia:3.0', version: '3.0', description: 'd',
      tasks: [
        { id: '0', task: longSection, type: ['task_group'], is_official_id: false, tasks: [
          { id: '0.1', task: 'Veld', type: ['text_input'], is_official_id: true },
        ] },
        { id: '1', task: 'Sectie 1', type: ['task_group'], is_official_id: false, tasks: [
          { id: '1.1', task: 'Veld', type: ['text_input'], is_official_id: true },
        ] },
      ],
    }
    const schemaStore = useSchemaStore()
    schemaStore.init({ dpia: schema, preScan: schema })
    const taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    taskStore.init(schema.tasks as never)
    taskStore.isInitialized[FormType.DPIA] = true
    const answerStore = useAnswerStore()
    answerStore.setActiveNamespace(FormType.DPIA)

    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'achtergrond' } } },
    }))
    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundSectionLabels[0].endsWith('...')).toBe(true)
    expect(result.backgroundSectionLabels[0].length).toBe(60)
  })
})

describe('PRE_SCAN namespace branches', () => {
  function initPreScanOnly() {
    setActivePinia(createPinia())
    const schemaStore = useSchemaStore()
    schemaStore.init({ dpia: buildSchema('urn:nl:dpia:3.0'), preScan: buildSchema('urn:nl:prescan:1.0') })
    const taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    // Deliberately no taskStore.init() for PRE_SCAN, leaving flatTasks[PRE_SCAN] = {}.
    taskStore.isInitialized[FormType.PRE_SCAN] = true
    const answerStore = useAnswerStore()
    answerStore.setActiveNamespace(FormType.PRE_SCAN)
    return { schemaStore, taskStore, answerStore }
  }

  it('saves a PRE_SCAN assessment (ns !== DPIA, empty flatTasks → ungrouped answers)', async () => {
    const { answerStore } = initPreScanOnly()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 1,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:prescan:1.0' }, answers: {} },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1', FormType.PRE_SCAN)
    await p.loadAppState(FormType.PRE_SCAN)
    p.snapshotBaseline()

    answerStore.answers[FormType.PRE_SCAN]['0.1'] = { value: 'prescan antwoord', lastEditedAt: 't' }
    await p.saveAppState()

    const payload = mockUpdate.mock.calls[0][1]
    expect(payload.answers['0.1']).toEqual({ value: 'prescan antwoord', lastEditedAt: 't' })
    expect('_prescanAnswers' in payload).toBe(false)
  })
})

describe('getRootTaskForField returns null when the namespace task map is missing', () => {
  it('routes a remote change to the background bucket with no section label', async () => {
    initStores()
    const taskStore = useTaskStore()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    delete (taskStore.flatTasks as Record<string, unknown>)[FormType.DPIA]

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'wijziging' } } },
    }))
    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(1)
    expect(result.backgroundSectionLabels).toEqual([])
  })
})

describe('normalizeServerResponse additional branches', () => {
  it('handles server metadata without an answers key', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' } },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state!.answers).toEqual({})
  })

  it('namespaced format with neither taskState nor metadata completedTasks → empty', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { [FormType.DPIA]: { '1.1': { value: 'genest' } } },
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const state = await p.loadAppState(FormType.DPIA)
    expect(state!.answers['1.1']).toEqual({ value: 'genest' })
    expect('completedTasks' in state!.metadata).toBe(false)
  })
})

describe('applyFieldChange — un-complete branch (background remote change)', () => {
  it('removes a completed task when a colleague un-completes a background section', async () => {
    const { taskStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 1,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0', completedTasks: ['0'] },
        answers: {},
      },
    }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    const loaded = await p.loadAppState(FormType.DPIA)
    p.applyAppState(loaded!)
    p.snapshotBaseline()
    expect(taskStore.completedRootTaskIds[FormType.DPIA].has('0')).toBe(true)

    const answerStore = useAnswerStore()
    delete (answerStore.answers as Record<string, unknown>)[FormType.DPIA]

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: {} },
    }))
    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(1)
    expect(taskStore.completedRootTaskIds[FormType.DPIA].has('0')).toBe(false)
  })
})

describe('handleConflict — overlapping field with equal values (no conflict)', () => {
  it('does not treat an identically-changed field as a conflict', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'samen' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'samen' } } },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 10 }))

    await p.saveAppState()
    expect(p.conflictState.active).toBe(false)
    expect(p.sync.knownVersion.value).toBe(10)
  })
})

describe('handleConflict — resolution with a non-pending fieldId (mine)', () => {
  it('ignores a "mine" choice for a field the dialog did not ask about', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 9,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'collega' } } },
    }))
    await p.saveAppState()
    await nextTick()

    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 12 }))
    p.conflictState.resolve(new Map([['1.1', 'mine'], ['phantom', 'mine']]))
    await nextTick()
    await Promise.resolve()

    expect(p.conflictState.active).toBe(false)
  })
})

describe('applyDeferredChangesInner — resolution with a non-pending fieldId (mine)', () => {
  it('ignores a "mine" choice for a field the dialog did not ask about', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const answerStore = useAnswerStore()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '1.1': { value: 'collega' } } },
    }))
    const remote = await p.sync.handleRemoteChange('1')
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }

    await p.sync.applyDeferredChanges(remote.changeId)
    await nextTick()
    expect(p.conflictState.active).toBe(true)

    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 20 }))
    p.conflictState.resolve(new Map([['1.1', 'mine'], ['phantom', 'mine']]))
    await nextTick()
    await Promise.resolve()
    expect(p.conflictState.active).toBe(false)
  })
})

describe('debouncedSave — clears an existing timer on re-trigger', () => {
  it('replaces a live debounce timer when triggered twice', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    mockGet.mockResolvedValue(getResponse({ currentVersion: 1 }))
    mockUpdate.mockResolvedValue(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eerste', lastEditedAt: 't' }
    await nextTick()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'tweede', lastEditedAt: 't2' }
    await nextTick()

    await vi.runAllTimersAsync()
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    teardown()
  })
})

describe('buildState / getRootTaskForField with null pinnedNamespace', () => {
  it('uses the active namespace when no namespace was pinned (handleRemoteChange before load)', async () => {
    initStores()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 3,
      updatedAt: '2026-04-12T20:00:00.000Z',
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '0.1': { value: 'achtergrond veld' } },
      },
    }))
    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(1)
    expect(result.backgroundSectionLabels.length).toBe(1)
  })
})

describe('buildApiState with a missing flatTasks map', () => {
  it('falls back to {} for flatTasks and passes answers through ungrouped', async () => {
    setActivePinia(createPinia())
    const schemaStore = useSchemaStore()
    schemaStore.init({ dpia: buildSchema('urn:nl:dpia:3.0'), preScan: buildSchema('urn:nl:prescan:1.0') })
    const taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    taskStore.isInitialized[FormType.PRE_SCAN] = true
    const answerStore = useAnswerStore()
    answerStore.setActiveNamespace(FormType.PRE_SCAN)

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 1,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:prescan:1.0' }, answers: {} },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 2 }))

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1', FormType.PRE_SCAN)
    await p.loadAppState(FormType.PRE_SCAN)
    p.snapshotBaseline()

    delete (taskStore.flatTasks as Record<string, unknown>)[FormType.PRE_SCAN]

    answerStore.answers[FormType.PRE_SCAN]['0.1'] = { value: 'x', lastEditedAt: 't' }
    await p.saveAppState()

    const payload = mockUpdate.mock.calls[0][1]
    expect(payload.answers['0.1']).toEqual({ value: 'x', lastEditedAt: 't' })
  })
})

describe('applyFieldChange — initializes a missing answers namespace', () => {
  it('creates answers[ns] when applying a background field to an empty namespace', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    delete (answerStore.answers as Record<string, unknown>)[FormType.DPIA]

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'achtergrond' } } },
    }))
    await p.sync.handleRemoteChange('1')
    expect(answerStore.answers[FormType.DPIA]['0.1']).toEqual({ value: 'achtergrond' })
  })
})

describe('getRootTaskForField — empty taskId yields null', () => {
  it('returns null for an empty-string field id', async () => {
    initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 8,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '': { value: 'leeg id' } } },
    }))
    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(1)
    expect(result.backgroundSectionLabels).toEqual([])
  })
})

describe('buildApiState with null pinnedNamespace (save after an unpinned remote sync)', () => {
  it('uses the active namespace inside buildApiState when nothing was pinned', async () => {
    initStores()
    const answerStore = useAnswerStore()
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')

    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 3,
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'achtergrond' } } },
    }))
    await p.sync.handleRemoteChange('1')
    expect(p.sync.knownVersion.value).toBe(3)

    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 4 }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'nieuw', lastEditedAt: 't' }
    await p.saveAppState()

    expect(mockUpdate).toHaveBeenCalled()
    expect(p.sync.knownVersion.value).toBe(4)
  })
})

describe('persistPendingToSession — no pending changes (size === 0 early return)', () => {
  it('does not write to sessionStorage when a save expires after a row was added and removed again', async () => {
    vi.useFakeTimers()
    const { taskStore } = initStores()
    mockGet.mockResolvedValue(getResponse({ currentVersion: 1 }))
    mockUpdate.mockRejectedValue(new MockSessionExpiredError())

    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    taskStore.removeRepeatableTaskInstance(taskStore.addRepeatableTaskInstance('2.1'))
    await nextTick()
    await vi.runAllTimersAsync()

    expect(mockUpdate).toHaveBeenCalled()
    expect(sessionStorage.getItem('pending:a1')).toBeNull()
    teardown()
  })
})

describe('teardown stops late writes', () => {
  it('saveAppState does nothing after teardown', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()
    teardown()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'na de teardown', lastEditedAt: 't' }
    await p.saveAppState()

    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('keeps only the unsent edit when the session expires after the editor closed and the stores were emptied', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1, state: serverState({ '0.1': { value: 'stond er al' } }) }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.applyAppState((await p.loadAppState(FormType.DPIA))!)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'net voor het weggaan', lastEditedAt: 't' }
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))

    // What leaving the editor does: send what waits, stop, and the next page empties the stores.
    const saving = p.saveAppState()
    teardown()
    answerStore.reset()
    rejectSave(new MockSessionExpiredError())
    await saving

    // Read from the emptied stores, the entry would also say that 0.1 was cleared.
    expect(JSON.parse(sessionStorage.getItem('pending:a1')!)).toEqual([
      ['1.1', { key: '1.1', value: { value: 'net voor het weggaan', lastEditedAt: 't' } }],
    ])
  })

  it('leaves the list of a later visit alone when the session expires on a request of the closed editor', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eerste bezoek', lastEditedAt: 't' }
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))

    const saving = p.saveAppState()
    teardown()
    // The assessment was opened again, and that visit kept its own edits since.
    sessionStorage.setItem('pending:a1', 'de lijst van het latere bezoek')
    rejectSave(new MockSessionExpiredError())
    await saving

    expect(sessionStorage.getItem('pending:a1')).toBe('de lijst van het latere bezoek')
  })

  it('handleConflict abandons the merge when the fetch resolves after teardown', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('conflict', 409))
    let release!: (v: unknown) => void
    mockGet.mockReturnValueOnce(new Promise(resolve => { release = resolve }))

    const savePromise = p.saveAppState()
    await Promise.resolve()
    teardown()
    release(getResponse({ currentVersion: 2 }))
    await savePromise

    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('handleRemoteChange reports no changes when the fetch resolves after teardown', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()

    let release!: (v: unknown) => void
    mockGet.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const remotePromise = p.sync.handleRemoteChange('1')
    await Promise.resolve()
    teardown()
    release(getResponse({
      currentVersion: 2,
      state: {
        metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' },
        answers: { '1.1': { value: 'collega' } },
      },
    }))

    expect(await remotePromise).toMatchObject({ backgroundMerged: 0, activeSectionChanges: [] })
    expect(answerStore.answers[FormType.DPIA]['1.1']).toBeUndefined()
  })

  it('puts nothing into the emptied stores when a colleague had put back what a save of the closed editor took out', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    const loaded = { '1.1': { value: 'stond er al' } }
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1, state: serverState(loaded) }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.applyAppState((await p.loadAppState(FormType.DPIA))!)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()
    delete answerStore.answers[FormType.DPIA]['1.1']
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    const saving = p.saveAppState()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3, state: serverState({ ...loaded, '0.1': { value: 'hersteld' } }) }))
    const poll = p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    teardown()
    answerStore.reset()

    answerSave({ currentVersion: 2 })
    await saving

    expect(answerStore.answers[FormType.DPIA]).toEqual({})
  })
})

describe('an editor whose stores another editor has claimed', () => {
  async function twoEditors() {
    const { answerStore } = initStores()
    const { createApiPersistence } = await loadModule()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const first = createApiPersistence('first')
    await first.loadAppState(FormType.DPIA)
    first.snapshotBaseline()
    return { answerStore, createApiPersistence, first }
  }

  it('does not save once the next editor has loaded', async () => {
    const { answerStore, createApiPersistence, first } = await twoEditors()
    mockGet.mockResolvedValueOnce(getResponse({ id: 'second', currentVersion: 4 }))
    await createApiPersistence('second').loadAppState(FormType.DPIA)

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'van de tweede', lastEditedAt: 't' }
    await first.saveAppState()

    expect(mockUpdate).not.toHaveBeenCalled()
  })

  // The next assessment loads and fills the stores while a request of the first is still out.
  async function nextEditorTakesTheStores(
    answerStore: ReturnType<typeof useAnswerStore>,
    createApiPersistence: Awaited<ReturnType<typeof loadModule>>['createApiPersistence'],
  ) {
    mockGet.mockResolvedValueOnce(getResponse({ id: 'second', currentVersion: 4 }))
    await createApiPersistence('second').loadAppState(FormType.DPIA)
    answerStore.answers[FormType.DPIA] = { '0.1': { value: 'van de tweede beoordeling', lastEditedAt: 't' } }
  }

  const ownEditOnly = [['1.1', { key: '1.1', value: { value: 'mijn', lastEditedAt: 't' } }]]

  it('keeps only its own edit when the session expires during a save, after the next editor took the stores', async () => {
    const { answerStore, createApiPersistence, first } = await twoEditors()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))

    const saving = first.saveAppState()
    await nextEditorTakesTheStores(answerStore, createApiPersistence)
    rejectSave(new MockSessionExpiredError())
    await saving

    expect(JSON.parse(sessionStorage.getItem('pending:first')!)).toEqual(ownEditOnly)
    expect(sessionStorage.getItem('pending:second')).toBeNull()
  })

  it('keeps only its own edit when the session expires during the fetch after a conflict', async () => {
    const { answerStore, createApiPersistence, first } = await twoEditors()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('conflict', 409))
    let rejectFetch!: (error: unknown) => void
    mockGet.mockReturnValueOnce(new Promise((_, reject) => { rejectFetch = reject }))

    const saving = first.saveAppState()
    await new Promise(resolve => setTimeout(resolve))
    await nextEditorTakesTheStores(answerStore, createApiPersistence)
    rejectFetch(new MockSessionExpiredError())
    await saving

    expect(JSON.parse(sessionStorage.getItem('pending:first')!)).toEqual(ownEditOnly)
  })

  it('keeps only its own edit when the session expires during the save of a merge', async () => {
    const { answerStore, createApiPersistence, first } = await twoEditors()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: serverState({ '2.1': [{ _index: 0, '2.1.1': { value: 'van een collega' } }] }) }))
    let rejectMerge!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectMerge = reject }))

    const saving = first.saveAppState()
    await new Promise(resolve => setTimeout(resolve))
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    await nextEditorTakesTheStores(answerStore, createApiPersistence)
    rejectMerge(new MockSessionExpiredError())
    await saving

    expect(JSON.parse(sessionStorage.getItem('pending:first')!)).toEqual(ownEditOnly)
  })

  it('keeps what the user chose when the session expires during the save of that choice', async () => {
    const { answerStore, createApiPersistence, first } = await twoEditors()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'ook mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    await first.saveAppState()
    await nextTick()
    expect(first.conflictState.active).toBe(true)
    let rejectChoice!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectChoice = reject }))

    first.conflictState.resolve(new Map([['1.1', 'theirs']]))
    await nextEditorTakesTheStores(answerStore, createApiPersistence)
    rejectChoice(new MockSessionExpiredError())
    await new Promise(resolve => setTimeout(resolve))

    // Not the answer the user gave up for the colleague's.
    expect(JSON.parse(sessionStorage.getItem('pending:first')!)).toEqual([
      ['0.1', { key: '0.1', value: { value: 'ook mijn', lastEditedAt: 't' } }],
    ])
  })

  it('abandons a conflict merge when the next editor loads during the fetch', async () => {
    const { answerStore, createApiPersistence, first } = await twoEditors()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('conflict', 409))
    let release!: (v: unknown) => void
    mockGet.mockReturnValueOnce(new Promise(resolve => { release = resolve }))

    const savePromise = first.saveAppState()
    await new Promise(resolve => setTimeout(resolve))
    mockGet.mockResolvedValueOnce(getResponse({ id: 'second', currentVersion: 4 }))
    await createApiPersistence('second').loadAppState(FormType.DPIA)
    release(getResponse({ currentVersion: 2 }))
    await savePromise

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][0]).toBe('first')
  })

  it('leaves a section of the next assessment ticked when a colleague unticked it in the first', async () => {
    vi.useFakeTimers()
    const { answerStore, createApiPersistence, first } = await twoEditors()
    const taskStore = useTaskStore()
    taskStore.toggleCompleteForTaskId('1')
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    const saving = first.saveAppState()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3, state: serverState({ '0.1': { value: 'hersteld' } }) }))
    const poll = first.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    // The next assessment has the same section ticked.
    await nextEditorTakesTheStores(answerStore, createApiPersistence)

    answerSave({ currentVersion: 2 })
    await saving

    expect(taskStore.completedRootTaskIds[FormType.DPIA].has('1')).toBe(true)
  })
})

async function watchedPersistence() {
  const fixtures = initStores()
  mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
  const { createApiPersistence } = await loadModule()
  const p = createApiPersistence('a1')
  await p.loadAppState(FormType.DPIA)
  p.snapshotBaseline()
  const teardown = p.setupWatchers()
  return { p, teardown, ...fixtures }
}

function serverState(answers: Record<string, unknown>) {
  return { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers }
}

describe('hasUnsavedChanges: set only while something of this user is not on the server', () => {
  it('clears after a save pass that found nothing to send: a section ticked as complete and unticked again', async () => {
    vi.useFakeTimers()
    const { p, taskStore } = await watchedPersistence()

    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).not.toHaveBeenCalled()
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('does send a text that was typed and cleared again: the field now holds an empty answer', async () => {
    vi.useFakeTimers()
    mockUpdate.mockResolvedValue({ currentVersion: 2 })
    const { p, answerStore } = await watchedPersistence()

    answerStore.setAnswer('1.1', 'toch niet')
    await nextTick()
    answerStore.setAnswer('1.1', '')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][1].answers['1.1'].value).toBe('')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('clears after a merged change of a colleague, which is nothing of this user to save', async () => {
    vi.useFakeTimers()
    const { p } = await watchedPersistence()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 2,
      state: serverState({ '0.1': { value: 'van een collega' } }),
    }))

    await p.sync.handleRemoteChange('1')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).not.toHaveBeenCalled()
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('ends a failure once the change that could not be saved is taken back', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Serverfout', 500))
    const { p, taskStore } = await watchedPersistence()

    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(5000)
    expect(p.sync.saveFailing.value).toBe(true)

    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)

    expect(p.sync.saveFailing.value).toBe(false)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
    // The retry that was waiting has nothing left to do.
    await vi.advanceTimersByTimeAsync(60000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
  })

  it('stays set for an edit made while the previous save was under way', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    let release!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 3 })

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eerste', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'tweede', lastEditedAt: 't' }
    await nextTick()
    release({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(0)
    // The first save is in. The second edit still waits for its own.
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })
})

describe('handleRemoteChange: a save it cancelled is not forgotten', () => {
  async function withEditWaitingForItsSave() {
    vi.useFakeTimers()
    const fixtures = await watchedPersistence()
    mockUpdate.mockResolvedValue({ currentVersion: 3 })
    fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'net getypt', lastEditedAt: 't' }
    await nextTick()
    return fixtures
  }

  it('sends the edit when the poll found nothing new', async () => {
    const { p } = await withEditWaitingForItsSave()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2 }))

    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][2]).toEqual({ expectedVersion: 2 })
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('sends the edit when the assessment had no state on the server yet', async () => {
    const { p } = await withEditWaitingForItsSave()
    mockGet.mockResolvedValueOnce(getResponse({ state: null }))

    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('sends the edit when the poll could not reach the server', async () => {
    const { p } = await withEditWaitingForItsSave()
    mockGet.mockRejectedValueOnce(new Error('netwerk kapot'))

    await expect(p.sync.handleRemoteChange('1')).rejects.toThrow('netwerk kapot')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('keeps the edit for after the login when the poll found the session expired', async () => {
    const { p } = await withEditWaitingForItsSave()
    mockGet.mockRejectedValueOnce(new MockSessionExpiredError())
    mockUpdate.mockReset()
    mockUpdate.mockRejectedValue(new MockSessionExpiredError())

    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(500)

    expect(sessionStorage.getItem('pending:a1')).toContain('net getypt')
  })

  it('settles the flag at once when the cancelled save had nothing to send', async () => {
    vi.useFakeTimers()
    const { p, taskStore } = await watchedPersistence()
    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    expect(p.sync.hasUnsavedChanges.value).toBe(true)
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2 }))

    await p.sync.handleRemoteChange('1')

    expect(p.sync.hasUnsavedChanges.value).toBe(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('schedules nothing when the editor was torn down during the poll', async () => {
    const { p, teardown } = await withEditWaitingForItsSave()
    let release!: (value: unknown) => void
    mockGet.mockReturnValueOnce(new Promise((resolve) => { release = resolve }))

    const poll = p.sync.handleRemoteChange('1')
    await Promise.resolve()
    teardown()
    release(getResponse({ currentVersion: 2 }))
    await poll

    // Not even a timer: nothing is left that could fire into the next editor.
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})

describe('handleRemoteChange: it resumes saving only where a save belongs', () => {
  it('sends nothing behind a conflict dialog that opened while the poll was waiting', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    // The first GET is the one that finds the conflict, the second is the poll's own.
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 5,
      state: serverState({ '1.1': { value: 'van een collega' } }),
    }))
    mockGet.mockRejectedValueOnce(new Error('netwerk kapot'))
    const poll = expect(p.sync.handleRemoteChange('1')).rejects.toThrow('netwerk kapot')
    rejectSave(new MockApiError('Conflict', 409))
    await vi.advanceTimersByTimeAsync(0)
    await poll
    expect(p.conflictState.active).toBe(true)
    const dialog: boolean[] = []
    watch(() => p.conflictState.active, (active) => dialog.push(active), { flush: 'sync' })

    await vi.advanceTimersByTimeAsync(5000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(dialog).toEqual([])
    expect(p.sync.hasUnsavedChanges.value).toBe(true)
  })

  it('still sends a change made during a save that outlasts the poll', async () => {
    vi.useFakeTimers()
    const { p, taskStore } = await watchedPersistence()
    let release!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 3 })

    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    // Unticked again while the first save is still on its way.
    taskStore.toggleCompleteForTaskId('1')
    await nextTick()

    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const poll = p.sync.handleRemoteChange('0')
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    release({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(1000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[0][1].metadata.completedTasks).toEqual(['1'])
    expect(mockUpdate.mock.calls[1][1].metadata.completedTasks).toBeUndefined()
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  describe('leaves a retry that has to wait to its own timer', () => {
    it.each([
      ['fails', () => mockGet.mockRejectedValueOnce(new Error('netwerk kapot'))],
      ['brings no state', () => mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: null }))],
      ['finds no change', () => mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))],
    ])('when the poll %s', async (_exit, answerThePoll) => {
      vi.useFakeTimers()
      mockUpdate.mockRejectedValue(new MockApiError('Te veel verzoeken', 429, 60))
      const { p, answerStore } = await watchedPersistence()
      answerStore.answers[FormType.DPIA]['1.1'] = { value: 'antwoord', lastEditedAt: 't' }
      await nextTick()
      await vi.advanceTimersByTimeAsync(500)
      expect(mockUpdate).toHaveBeenCalledTimes(1)

      answerThePoll()
      await p.sync.handleRemoteChange('1').catch(() => {})
      await vi.advanceTimersByTimeAsync(30_000)

      expect(mockUpdate).toHaveBeenCalledTimes(1)
      expect(p.sync.saveFailing.value).toBe(false)

      await vi.advanceTimersByTimeAsync(30_000)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
    })
  })

  it('does not leave an unsent edit to the retry when the poll brings a change of a colleague', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Te veel verzoeken', 429, 60))
    mockUpdate.mockResolvedValue({ currentVersion: 3 })
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    // Nothing is typed after the failure, so no save waits that the poll could cancel.
    await vi.advanceTimersByTimeAsync(1000)

    // In the open section: nothing is written into the form that would ask for a save.
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 2,
      state: serverState({ '0.1': { value: 'van een collega' } }),
    }))
    await p.sync.handleRemoteChange('0')
    // The editor can be left long before the retry, and the retry goes with it.
    await vi.advanceTimersByTimeAsync(2000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
  })

  describe('gives back the save it cancelled, also ahead of a retry that waits', () => {
    async function withEditTypedOnWhileARetryWaits() {
      vi.useFakeTimers()
      mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      mockUpdate.mockResolvedValue({ currentVersion: 3 })
      const fixtures = await watchedPersistence()
      fixtures.answerStore.answers[FormType.DPIA]['0.1'] = { value: 'eerste', lastEditedAt: 't' }
      await nextTick()
      await vi.advanceTimersByTimeAsync(500)
      expect(mockUpdate).toHaveBeenCalledTimes(1)
      // The save of this edit is the one the poll cancels.
      fixtures.answerStore.answers[FormType.DPIA]['0.1'] = { value: 'eerste en tweede', lastEditedAt: 't' }
      await nextTick()
      return fixtures
    }

    it.each([
      ['fails', () => mockGet.mockRejectedValueOnce(new Error('netwerk kapot'))],
      ['brings no state', () => mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: null }))],
      ['finds no change', () => mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))],
      ['finds a change in the open section only', () => mockGet.mockResolvedValueOnce(getResponse({
        currentVersion: 2,
        state: serverState({ '1.1': { value: 'van een collega' } }),
      }))],
    ])('when the poll %s', async (_exit, answerThePoll) => {
      const { p } = await withEditTypedOnWhileARetryWaits()
      answerThePoll()

      await p.sync.handleRemoteChange('1').catch(() => {})
      // The editor can be left before the retry at 5.5 s, and the retry goes with it.
      await vi.advanceTimersByTimeAsync(2000)

      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][1].answers['0.1'].value).toBe('eerste en tweede')
    })
  })

  it('gives back a save that an earlier poll took and never answered', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Te veel verzoeken', 429, 60))
    mockUpdate.mockResolvedValue({ currentVersion: 3 })
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'eerste', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'eerste en tweede', lastEditedAt: 't' }
    await nextTick()
    mockGet.mockReturnValueOnce(new Promise(() => {}))
    void p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(100)

    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers['0.1'].value).toBe('eerste en tweede')
  })

  it('gives a save back once: the next poll leaves the retry of that save alone', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Te veel verzoeken', 429, 60))
    const { p, answerStore } = await watchedPersistence()
    mockGet.mockResolvedValue(getResponse({ currentVersion: 1 }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'antwoord', lastEditedAt: 't' }
    await nextTick()
    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('owes no save any more once a conflict dialog has taken the edits over', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))
    mockUpdate.mockRejectedValue(new MockApiError('Te veel verzoeken', 429, 60))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    // The save of this edit is the one the poll cancels.
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'ook mijn', lastEditedAt: 't' }
    await nextTick()

    // The first GET is the one that finds the conflict, the second is the poll's own.
    const fromColleague = getResponse({ currentVersion: 5, state: serverState({ '1.1': { value: 'van een collega' } }) })
    mockGet.mockResolvedValueOnce(fromColleague)
    mockGet.mockRejectedValueOnce(new Error('netwerk kapot'))
    const poll = p.sync.handleRemoteChange('1').catch(() => {})
    rejectSave(new MockApiError('Conflict', 409))
    await vi.advanceTimersByTimeAsync(0)
    await poll
    expect(p.conflictState.active).toBe(true)

    // The choice is sent, and so is the write to the form that it made. Both are
    // refused, and a retry waits for a minute.
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(1000)
    const sent = mockUpdate.mock.calls.length
    expect(sent).toBeGreaterThan(1)

    mockGet.mockResolvedValueOnce(fromColleague)
    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockUpdate).toHaveBeenCalledTimes(sent)
  })

  it('does not give back a save that the step change took before it', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValue(new MockApiError('Te veel verzoeken', 429, 60))
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'antwoord', lastEditedAt: 't' }
    await nextTick()
    p.flushSave()
    await vi.advanceTimersByTimeAsync(0)
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('sends an edit that nothing else was going to send, once the poll brings a version to save against', async () => {
    vi.useFakeTimers()
    mockUpdate.mockResolvedValue({ currentVersion: 5 })
    const { answerStore } = initStores()
    mockGet.mockRejectedValueOnce(new MockApiError('Storing', 503))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()
    p.setupWatchers()
    // Typed in a form that did not load: its save pass had no version to save against.
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'getypt', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).not.toHaveBeenCalled()

    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 4 }))
    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][1].answers['1.1'].value).toBe('getypt')
    expect(mockUpdate.mock.calls[0][2]).toEqual({ expectedVersion: 4 })
  })

  it('sends the own edit when the poll only found changes in the open section', async () => {
    vi.useFakeTimers()
    mockUpdate.mockResolvedValue({ currentVersion: 3 })
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'net getypt', lastEditedAt: 't' }
    await nextTick()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 2,
      state: serverState({ '1.1': { value: 'van een collega' } }),
    }))

    const result = await p.sync.handleRemoteChange('1')
    expect(result.activeSectionChanges).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][1].answers['0.1'].value).toBe('net getypt')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('sends an added group when the poll cancelled its save', async () => {
    vi.useFakeTimers()
    mockUpdate.mockResolvedValue({ currentVersion: 3 })
    const { p, taskStore } = await watchedPersistence()
    taskStore.addRepeatableTaskInstance('2.1')
    await nextTick()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))

    await p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][1].answers['2.1']).toHaveLength(2)
  })
})

describe('a save that got through ends the failure before it', () => {
  it('counts failures from zero again, so one new failure stays a blip', async () => {
    vi.useFakeTimers()
    mockUpdate
      .mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      .mockResolvedValueOnce({ currentVersion: 2 })
      .mockRejectedValueOnce(new MockApiError('Serverfout', 500))
      .mockResolvedValueOnce({ currentVersion: 3 })
    const { p, answerStore } = await watchedPersistence()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eerste', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'tweede', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
    expect(p.sync.saveFailing.value).toBe(false)

    // And the wait before the retry is the first one again, not the second.
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(4)
  })

  it('takes the retry that was waiting off the clock', async () => {
    vi.useFakeTimers()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))
    mockUpdate.mockResolvedValue({ currentVersion: 2 })
    const { answerStore } = await watchedPersistence()

    // Fails at 0.5 s, so a retry waits for 5.5 s.
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'eerste', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    // The next edit gets through at 1.5 s.
    await vi.advanceTimersByTimeAsync(500)
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'tweede', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    // An edit at 5.4 s belongs to its own debounce, not to the old retry at 5.5 s.
    await vi.advanceTimersByTimeAsync(3900)
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'derde', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(300)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
  })
})

describe('a resume of a poll that waits behind a request comes back as what it was', () => {
  async function withPollBehindTheSave(answerOfThePoll: Record<string, unknown>, openSection: string) {
    vi.useFakeTimers()
    const fixtures = await watchedPersistence()
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))
    fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    mockGet.mockResolvedValueOnce(getResponse(answerOfThePoll))
    const poll = fixtures.p.sync.handleRemoteChange(openSection)
    // The poll waits two seconds for the save and then goes on without it.
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    return { ...fixtures, rejectSave }
  }

  it('leaves the retry of that request alone when the poll had no save to give back', async () => {
    const { p, rejectSave } = await withPollBehindTheSave({ currentVersion: 1 }, '1')
    mockUpdate.mockRejectedValue(new MockApiError('Te veel verzoeken', 429, 60))

    rejectSave(new MockApiError('Te veel verzoeken', 429, 60))
    await vi.advanceTimersByTimeAsync(30_000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.saveFailing.value).toBe(false)
  })

  it('settles the state when that request failed and the edit was taken back meanwhile', async () => {
    const { p, answerStore, rejectSave } = await withPollBehindTheSave({ currentVersion: 1 }, '1')
    delete answerStore.answers[FormType.DPIA]['1.1']
    await nextTick()

    rejectSave(new MockApiError('Serverfout', 500))
    await vi.advanceTimersByTimeAsync(0)

    expect(p.sync.hasUnsavedChanges.value).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('still gets its save after a change of a colleague, ahead of the retry of that request', async () => {
    // In the open section: nothing is written into the form that would ask for a save.
    const { rejectSave } = await withPollBehindTheSave(
      { currentVersion: 2, state: serverState({ '0.1': { value: 'van een collega' } }) }, '0')
    mockUpdate.mockResolvedValue({ currentVersion: 3 })

    rejectSave(new MockApiError('Te veel verzoeken', 429, 60))
    await vi.advanceTimersByTimeAsync(2000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
  })

  it('comes back once: a later request does not put off the save of what is typed during it', async () => {
    const { answerStore, rejectSave } = await withPollBehindTheSave({ currentVersion: 1 }, '1')
    let release!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 3 })
    rejectSave(new MockApiError('Serverfout', 500))
    // The retry goes out and is still on its way when the next answer is typed.
    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'later', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)

    release({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(300)

    expect(mockUpdate).toHaveBeenCalledTimes(3)
    expect(mockUpdate.mock.calls[2][1].answers['0.1'].value).toBe('later')
  })
})

describe('the save queued behind a request follows the same rules', () => {
  async function withEditTypedDuringTheSave() {
    vi.useFakeTimers()
    const fixtures = await watchedPersistence()
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))
    fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    fixtures.answerStore.answers[FormType.DPIA]['0.1'] = { value: 'tijdens het opslaan', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    return { ...fixtures, rejectSave }
  }

  it('sends nothing behind the conflict dialog that the request ended in', async () => {
    const { p, rejectSave } = await withEditTypedDuringTheSave()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 5,
      state: serverState({ '1.1': { value: 'van een collega' } }),
    }))
    rejectSave(new MockApiError('Conflict', 409))
    await vi.advanceTimersByTimeAsync(0)
    expect(p.conflictState.active).toBe(true)
    const dialog: boolean[] = []
    watch(() => p.conflictState.active, (active) => dialog.push(active), { flush: 'sync' })

    await vi.advanceTimersByTimeAsync(5000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(dialog).toEqual([])
  })

  it('gets its save when the request failed, ahead of the retry that waits', async () => {
    const { p, rejectSave } = await withEditTypedDuringTheSave()
    mockUpdate.mockResolvedValue({ currentVersion: 2 })
    rejectSave(new MockApiError('Serverfout', 500))
    await vi.advanceTimersByTimeAsync(0)
    expect(mockUpdate).toHaveBeenCalledTimes(1)

    // The editor can be left before the retry at 5 s, and the retry goes with it.
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers['0.1'].value).toBe('tijdens het opslaan')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('comes back once: when its own save fails too, that one waits for its retry', async () => {
    const { rejectSave } = await withEditTypedDuringTheSave()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))
    mockUpdate.mockResolvedValue({ currentVersion: 2 })
    rejectSave(new MockApiError('Serverfout', 500))
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(4000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
  })
})

describe('a write to the form while a conflict question is open', () => {
  const serverHolds = (version: number, answers: Record<string, unknown>) => getResponse({
    currentVersion: version,
    state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers },
  })

  async function editorOn(answers: Record<string, unknown>) {
    vi.useFakeTimers()
    const fixtures = initStores()
    mockGet.mockResolvedValueOnce(serverHolds(1, answers))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.applyAppState((await p.loadAppState(FormType.DPIA))!)
    p.snapshotBaseline()
    const teardown = p.setupWatchers()
    return { p, teardown, ...fixtures }
  }
  const asked = (p: { conflictState: { fields: { fieldId: string }[] } }) => p.conflictState.fields.map(field => field.fieldId)

  it('is not sent along with the choice unasked: its save meets the conflict, and the question comes back with every field', async () => {
    const { p, answerStore, teardown } = await editorOn({ '1.1': { value: 'stond er' }, '0.1': { value: 'titel' } })
    mockUpdate.mockRejectedValue(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValue(serverHolds(2, { '1.1': { value: 'van een collega' }, '0.1': { value: 'titel van een collega' } }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'van mij' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(asked(p)).toEqual(['1.1'])

    // As a date field does that commits its value when the dialog takes the focus.
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'mijn titel' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)

    expect(p.conflictState.active).toBe(true)
    expect(asked(p).sort()).toEqual(['0.1', '1.1'])
    teardown()
  })

  it('does not overwrite what the colleague changed in that field, when it lands just before the choice', async () => {
    const { p, answerStore, teardown } = await editorOn({ '1.1': { value: 'stond er' }, '0.1': { value: 'titel' } })
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(serverHolds(2, { '1.1': { value: 'van een collega' }, '0.1': { value: 'titel van een collega' } }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'van mij' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(asked(p)).toEqual(['1.1'])
    mockUpdate.mockResolvedValue({ currentVersion: 3 })

    // Nobody was asked about the title, so the choice does not carry this write.
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'mijn titel' }
    await nextTick()
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(60_000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers).toEqual({ '1.1': { value: 'van mij' }, '0.1': { value: 'titel van een collega' } })
    teardown()
  })

  it('reaches the question about a change in the open section, with its newer value', async () => {
    const { p, answerStore, teardown } = await editorOn({ '1.1': { value: 'stond er' }, '0.1': { value: 'titel' } })
    mockGet.mockResolvedValueOnce(serverHolds(2, { '1.1': { value: 'van een collega' }, '0.1': { value: 'titel' } }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'van mij' }
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'titel 1' }
    await nextTick()
    await p.sync.handleRemoteChange('1')
    expect(await p.sync.applyDeferredChanges()).toBe('conflict')
    mockUpdate.mockResolvedValue({ currentVersion: 3 })

    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'titel 1 en meer' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).not.toHaveBeenCalled()

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][1].answers).toEqual({ '1.1': { value: 'van mij' }, '0.1': { value: 'titel 1 en meer' } })
    teardown()
  })

  it('does not change what a choice of "mine" keeps, which is the value the question showed', async () => {
    const { p, answerStore, teardown } = await editorOn({ '1.1': { value: 'stond er' } })
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(serverHolds(2, { '1.1': { value: 'van een collega' } }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'van mij' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(p.conflictState.fields[0].myFormatted).toBe('van mij')
    mockUpdate.mockResolvedValue({ currentVersion: 3 })

    // The save of this write finds nothing to send, and takes the field off the list of pending changes.
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'stond er' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(500)

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'van mij' })
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers).toEqual({ '1.1': { value: 'van mij' } })
    teardown()
  })
})

describe('an edit made while a merge is being sent', () => {
  it('is sent after an automatic merge, and counts as unsaved until then', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '0.1': { value: 'van een collega' } }) }))
    let release!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 7 })
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn, en verder getypt', lastEditedAt: 't2' }
    await nextTick()
    release({ currentVersion: 6 })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
    expect(mockUpdate.mock.calls[2][1].answers['1.1'].value).toBe('mijn, en verder getypt')
    expect(mockUpdate.mock.calls[2][2]).toEqual({ expectedVersion: 6 })
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('is sent after a choice in the conflict dialog, and counts as unsaved until then', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    await vi.advanceTimersByTimeAsync(500)
    expect(p.conflictState.active).toBe(true)
    let release!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 7 })

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'na de keuze getypt', lastEditedAt: 't2' }
    await nextTick()
    release({ currentVersion: 6 })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
    expect(mockUpdate.mock.calls[2][1].answers['0.1'].value).toBe('na de keuze getypt')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })
})

describe('a group added to a repeatable question', () => {
  function sentGroups(call: number) {
    return mockUpdate.mock.calls[call][1].answers['2.1']
  }

  it('is sent when it was added while a save was under way', async () => {
    vi.useFakeTimers()
    const { p, answerStore, taskStore } = await watchedPersistence()
    let release!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 3 })
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    const groupsBefore = sentGroups(0)

    taskStore.addRepeatableTaskInstance('2.1')
    await nextTick()
    release({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(sentGroups(1)).not.toEqual(groupsBefore)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('is sent again when the save of only that group failed', async () => {
    vi.useFakeTimers()
    const { p, taskStore } = await watchedPersistence()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))
    mockUpdate.mockResolvedValue({ currentVersion: 2 })

    taskStore.addRepeatableTaskInstance('2.1')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    await vi.advanceTimersByTimeAsync(5000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(sentGroups(1)).toEqual(sentGroups(0))
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('counts as saved once an automatic merge has sent it', async () => {
    vi.useFakeTimers()
    const { p, answerStore, taskStore } = await watchedPersistence()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '0.1': { value: 'van een collega' } }) }))
    mockUpdate.mockResolvedValue({ currentVersion: 6 })
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    taskStore.addRepeatableTaskInstance('2.1')
    await nextTick()

    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('counts as saved once a choice in the conflict dialog has sent it', async () => {
    vi.useFakeTimers()
    const { p, answerStore, taskStore } = await watchedPersistence()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    mockUpdate.mockResolvedValue({ currentVersion: 6 })
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    taskStore.addRepeatableTaskInstance('2.1')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(p.conflictState.active).toBe(true)

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })
})

describe('an edit made while the save that met a conflict was under way', () => {
  async function withEditTypedDuringTheSave() {
    vi.useFakeTimers()
    const fixtures = await watchedPersistence()
    let rejectSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))
    mockUpdate.mockResolvedValue({ currentVersion: 6 })
    fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    fixtures.answerStore.answers[FormType.DPIA]['0.1'] = { value: 'tijdens het opslaan', lastEditedAt: 't' }
    await nextTick()
    return { ...fixtures, rejectSave }
  }

  it('survives an automatic merge and is sent with it', async () => {
    const { p, answerStore, rejectSave } = await withEditTypedDuringTheSave()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 5,
      state: serverState({ '2.1': [{ _index: 0, '2.1.1': { value: 'van een collega' } }] }),
    }))
    rejectSave(new MockApiError('Conflict', 409))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]['0.1']).toEqual({ value: 'tijdens het opslaan', lastEditedAt: 't' })
    const sent = mockUpdate.mock.calls.at(-1)![1].answers
    expect(sent['0.1'].value).toBe('tijdens het opslaan')
    expect(sent['1.1'].value).toBe('mijn')
    expect(sent['2.1'][0]['2.1.1'].value).toBe('van een collega')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('survives the choice in the conflict dialog and is sent with it', async () => {
    const { p, answerStore, rejectSave } = await withEditTypedDuringTheSave()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 5,
      state: serverState({ '1.1': { value: 'van een collega' } }),
    }))
    rejectSave(new MockApiError('Conflict', 409))
    await vi.advanceTimersByTimeAsync(0)
    expect(p.conflictState.fields.map(field => field.fieldId)).toEqual(['1.1'])

    p.conflictState.resolve(new Map([['1.1', 'theirs']]))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]['0.1']).toEqual({ value: 'tijdens het opslaan', lastEditedAt: 't' })
    const sent = mockUpdate.mock.calls.at(-1)![1].answers
    expect(sent['0.1'].value).toBe('tijdens het opslaan')
    expect(sent['1.1'].value).toBe('van een collega')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })
})

describe('the question of [Bijwerken] while a save of this user is slow', () => {
  it('keeps the value the user chose, when that save was answered while the question was open', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    // A poll waits two seconds for a save that is out, and then goes on without it.
    const poll = p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    expect(await p.sync.applyDeferredChanges()).toBe('conflict')
    expect(p.conflictState.fields[0].myFormatted).toBe('mijn')
    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(0)
    // The server holds the value of the colleague by now, not that of the user.
    expect(p.sync.hasUnsavedChanges.value).toBe(true)
    mockUpdate.mockResolvedValue({ currentVersion: 4 })

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(500)

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'mijn', lastEditedAt: 't' })
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
    expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 3 })
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('takes the value of the colleague when the user chose that one', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    const poll = p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    expect(await p.sync.applyDeferredChanges()).toBe('conflict')
    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(0)

    p.conflictState.resolve(new Map([['1.1', 'theirs']]))
    await vi.advanceTimersByTimeAsync(500)

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'van een collega' })
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.knownVersion.value).toBe(3)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  describe('answered only after the user chose', () => {
    // The save of 'mijn' is out. A colleague saved version 3 over it, a poll held
    // that back, and [Bijwerken] asks which value stays.
    async function withTheChoiceMadeBeforeTheAnswer(choice: 'mine' | 'theirs') {
      vi.useFakeTimers()
      const fixtures = await watchedPersistence()
      let answerSave!: (value: unknown) => void
      mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
      mockUpdate.mockResolvedValue({ currentVersion: 4 })
      fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
      await nextTick()
      await vi.advanceTimersByTimeAsync(500)
      mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3, state: serverState({ '1.1': { value: 'van een collega' } }) }))
      const poll = fixtures.p.sync.handleRemoteChange('1')
      await vi.advanceTimersByTimeAsync(2000)
      await poll
      expect(await fixtures.p.sync.applyDeferredChanges()).toBe('conflict')
      fixtures.p.conflictState.resolve(new Map([['1.1', choice]]))
      await vi.advanceTimersByTimeAsync(500)
      expect(mockUpdate).toHaveBeenCalledTimes(1)
      return { ...fixtures, answerSave }
    }

    it('sends the value the user chose, and does not call it saved before that', async () => {
      const { p, answerStore, answerSave } = await withTheChoiceMadeBeforeTheAnswer('mine')

      answerSave({ currentVersion: 2 })
      await vi.advanceTimersByTimeAsync(0)
      expect(p.sync.hasUnsavedChanges.value).toBe(true)
      expect(p.sync.knownVersion.value).toBe(3)

      await vi.advanceTimersByTimeAsync(500)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
      expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 3 })
      expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'mijn', lastEditedAt: 't' })
      expect(p.sync.knownVersion.value).toBe(4)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('sends that value also when the late answer names no version', async () => {
      const { p, answerSave } = await withTheChoiceMadeBeforeTheAnswer('mine')

      answerSave({})
      await vi.advanceTimersByTimeAsync(500)

      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
      expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 3 })
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('sends nothing more when the user chose the value of the colleague, which the server holds', async () => {
      const { p, answerStore, answerSave } = await withTheChoiceMadeBeforeTheAnswer('theirs')

      answerSave({ currentVersion: 2 })
      await vi.advanceTimersByTimeAsync(10_000)

      expect(mockUpdate).toHaveBeenCalledTimes(1)
      expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'van een collega' })
      expect(p.sync.knownVersion.value).toBe(3)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })
  })
})

describe('a slow save that a colleague undid before its answer came', () => {
  // The user ticked a section as complete and a colleague unticked it. The poll
  // finds the state it knew, so it has nothing to take in or to offer.
  it('is not sent again over what the colleague did, and the next save goes with the version of the answer', async () => {
    vi.useFakeTimers()
    const { p, taskStore, answerStore } = await watchedPersistence()
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 4 })
    taskStore.toggleCompleteForTaskId('1')
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate.mock.calls[0][1].metadata.completedTasks).toEqual(['1'])
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3 }))
    const poll = p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    expect(p.sync.knownVersion.value).toBe(3)

    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
    // The server is at version 3 and refuses this one, and the merge that
    // follows a refusal takes in what the colleague did.
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'een ander veld', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 2 })
  })
})


describe('a slow save of which a colleague put the answer back, while something else changed with it', () => {
  // The server took 'mijn' as version 2. Then an owner restored an earlier
  // version: the answer is empty again as it was, and the title is another. A
  // poll compares with the state from before the save, and sees the title only.
  const restored = { '0.1': { value: 'hersteld' } }

  async function withASlowSaveOfAnAnswer() {
    vi.useFakeTimers()
    const fixtures = await watchedPersistence()
    let answerSave!: (value: unknown) => void
    let failSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve, reject) => {
      answerSave = resolve
      failSave = reject
    }))
    mockUpdate.mockResolvedValue({ currentVersion: 5 })
    fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    return { ...fixtures, answerSave, failSave }
  }

  // A poll waits two seconds for a save that is out, and then goes on without it.
  async function pollFinds(p: Awaited<ReturnType<typeof watchedPersistence>>['p'], currentVersion: number, answers: Record<string, unknown>, openSection = '1') {
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion, state: serverState(answers) }))
    const poll = p.sync.handleRemoteChange(openSection)
    await vi.advanceTimersByTimeAsync(2000)
    await poll
  }

  async function withTheAnswerPutBackBehindTheSave(openSection = '1') {
    const fixtures = await withASlowSaveOfAnAnswer()
    await pollFinds(fixtures.p, 3, restored, openSection)
    return fixtures
  }

  async function typeOn(answerStore: Awaited<ReturnType<typeof watchedPersistence>>['answerStore']) {
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn en meer', lastEditedAt: 't2' }
    await nextTick()
  }

  it('takes the answer out of the form again, and does not send it over what the colleague did', async () => {
    const { p, answerStore, answerSave } = await withTheAnswerPutBackBehindTheSave()

    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]).toEqual(restored)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.knownVersion.value).toBe(3)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('does so also when the other change is in the open section and was held back', async () => {
    const { p, answerStore, answerSave } = await withTheAnswerPutBackBehindTheSave('0')
    expect(p.sync.hasDeferredChanges()).toBe(true)

    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]).toEqual(restored)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.heldBackDropped.value).toBe(0)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('does so also after the user went on to another section', async () => {
    const { p, answerStore, answerSave } = await withTheAnswerPutBackBehindTheSave('0')
    p.sync.applyDeferredOnNavigate()

    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]).toEqual(restored)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('takes the answer out of a row again that this save added and the colleague removed', async () => {
    vi.useFakeTimers()
    const { p, answerStore, taskStore } = await watchedPersistence()
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    taskStore.addRepeatableTaskInstance('2.1')
    answerStore.answers[FormType.DPIA]['2.1.1[1]'] = { value: 'in een nieuwe rij', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate.mock.calls[0][1].answers['2.1']).toContainEqual({ _index: 1, '2.1.1': { value: 'in een nieuwe rij', lastEditedAt: 't' } })
    await pollFinds(p, 3, restored)

    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]).toEqual(restored)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('puts the answer of a row back that this save removed and the colleague restored', async () => {
    vi.useFakeTimers()
    const { answerStore } = initStores()
    const row = { '2.1': [{ _index: 0, '2.1.1': { value: 'stond in een rij' } }] }
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1, state: serverState(row) }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    p.applyAppState((await p.loadAppState(FormType.DPIA))!)
    p.snapshotBaseline()
    p.setupWatchers()
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    answerStore.answers[FormType.DPIA] = {}
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate.mock.calls[0][1].answers['2.1']).toBeUndefined()
    await pollFinds(p, 3, { ...row, ...restored })

    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]).toEqual({ '2.1.1[0]': { value: 'stond in een rij' }, ...restored })
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('does the same for a choice in the question of [Bijwerken] that was put back behind its save', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    await p.sync.handleRemoteChange('1')
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(p.conflictState.active).toBe(true)
    let answerChoice!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerChoice = resolve }))
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate.mock.calls[0][1].answers['1.1'].value).toBe('mijn')
    await pollFinds(p, 4, { '1.1': { value: 'van een collega' }, ...restored })

    answerChoice({ currentVersion: 3 })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]).toEqual({ '1.1': { value: 'van een collega' }, ...restored })
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  describe('when the user typed on in that answer', () => {
    it('asks which value stays, as after a refused save', async () => {
      const { p, answerStore, answerSave } = await withTheAnswerPutBackBehindTheSave()
      await typeOn(answerStore)
      mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
      mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3, state: serverState(restored) }))

      answerSave({ currentVersion: 2 })
      await vi.advanceTimersByTimeAsync(1000)

      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 2 })
      expect(p.conflictState.active).toBe(true)
      expect(p.conflictState.fields.map(field => [field.myFormatted, field.theirFormatted])).toEqual([
        ['mijn en meer', 'Leeg'],
      ])
    })

    it('leaves what a poll held back to that refused save, which brings the whole state', async () => {
      const { p, answerStore, answerSave } = await withTheAnswerPutBackBehindTheSave('0')
      await typeOn(answerStore)

      answerSave({ currentVersion: 2 })
      await vi.advanceTimersByTimeAsync(1000)

      expect(p.sync.heldBackDropped.value).toBe(1)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn en meer')
      expect(mockUpdate.mock.calls[1][1].answers['0.1']).toBeUndefined()
      expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 2 })
    })

    it('keeps to the state of the poll when the late answer names no version to go back to', async () => {
      const { p, answerStore, answerSave } = await withTheAnswerPutBackBehindTheSave('0')
      await typeOn(answerStore)

      answerSave({})
      await vi.advanceTimersByTimeAsync(2000)

      expect(p.sync.heldBackDropped.value).toBe(0)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][1].answers).toMatchObject({ '1.1': { value: 'mijn en meer' }, ...restored })
      expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 3 })
    })
  })

  describe('with a second poll before the answer', () => {
    it('sends nothing when that poll had brought the restored value into the form itself', async () => {
      const { p, answerStore, answerSave } = await withASlowSaveOfAnAnswer()
      await pollFinds(p, 3, { '1.1': { value: 'van een collega' } }, '0')
      expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'van een collega' })
      await pollFinds(p, 4, {}, '0')

      answerSave({ currentVersion: 2 })
      await vi.advanceTimersByTimeAsync(10_000)

      expect(answerStore.answers[FormType.DPIA]).toEqual({})
      expect(mockUpdate).toHaveBeenCalledTimes(1)
      expect(p.sync.knownVersion.value).toBe(4)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it.each([
      ['and nothing else', {}],
      ['and another section with it', restored],
    ])('takes the answer out also when the first poll had held a value back for it, %s', async (_, answers) => {
      const { p, answerStore, answerSave } = await withASlowSaveOfAnAnswer()
      await pollFinds(p, 3, { '1.1': { value: 'van een collega' } })
      expect(p.sync.hasDeferredChanges()).toBe(true)
      await pollFinds(p, 4, answers)
      expect(p.sync.hasDeferredChanges()).toBe(false)
      expect(p.sync.heldBackDropped.value).toBe(1)

      answerSave({ currentVersion: 2 })
      await vi.advanceTimersByTimeAsync(10_000)

      expect(answerStore.answers[FormType.DPIA]).toEqual(answers)
      expect(p.conflictState.active).toBe(false)
      expect(mockUpdate).toHaveBeenCalledTimes(1)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })
  })

  describe('with a late answer that fails', () => {
    it('sends the edit again with the version of the poll, without a question about a value that is gone', async () => {
      const { p, failSave } = await withASlowSaveOfAnAnswer()
      await pollFinds(p, 3, { '1.1': { value: 'van een collega' } })
      await pollFinds(p, 4, {})

      failSave(new MockApiError('Server error', 500))
      await vi.advanceTimersByTimeAsync(60_000)

      expect(p.conflictState.active).toBe(false)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
      expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 4 })
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('leaves the edit in the form, to send again, when a colleague put it back behind a save that failed', async () => {
      const { p, answerStore, failSave } = await withTheAnswerPutBackBehindTheSave()

      failSave(new MockApiError('Server error', 500))
      await vi.advanceTimersByTimeAsync(0)

      expect(answerStore.answers[FormType.DPIA]).toEqual({ '1.1': { value: 'mijn', lastEditedAt: 't' }, ...restored })
      expect(p.sync.hasUnsavedChanges.value).toBe(true)
    })
  })

  describe('with a poll that finds it put back only after the answer, where an earlier poll held a value back', () => {
    // By then nothing tells that the server had taken the edit. What was held
    // back stays, so the user is asked before the edit goes out again.
    it.each([
      ['and nothing else', {}],
      ['and another section with it', restored],
    ])('asks before the edit goes over what the colleague did, %s', async (_, answers) => {
      const { p, answerSave } = await withASlowSaveOfAnAnswer()
      await pollFinds(p, 3, { '1.1': { value: 'van een collega' } })
      answerSave({ currentVersion: 2 })
      await vi.advanceTimersByTimeAsync(0)

      await pollFinds(p, 4, answers)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(mockUpdate).toHaveBeenCalledTimes(1)
      expect(p.conflictState.active).toBe(true)
      expect(p.sync.hasUnsavedChanges.value).toBe(true)
    })
  })
})

describe('a save whose answer no later version has passed', () => {
  it('counts as saved when the answer names no version', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    mockUpdate.mockResolvedValueOnce({})
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()

    await vi.advanceTimersByTimeAsync(500)

    expect(p.sync.hasUnsavedChanges.value).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })

  it('counts as saved once it is answered, when a poll saw exactly what it wrote', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    let answerSave!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerSave = resolve }))
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: serverState({ '1.1': { value: 'mijn', lastEditedAt: 't' } }) }))
    const poll = p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)
    await poll

    answerSave({ currentVersion: 2 })
    await vi.advanceTimersByTimeAsync(0)

    expect(p.sync.hasUnsavedChanges.value).toBe(false)
    expect(p.sync.knownVersion.value).toBe(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mockUpdate).toHaveBeenCalledTimes(1)
  })
})

describe('the save of a choice in the conflict dialog takes its turn', () => {
  async function withTheQuestionOpen() {
    vi.useFakeTimers()
    const fixtures = await watchedPersistence()
    fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    await vi.advanceTimersByTimeAsync(500)
    expect(fixtures.p.conflictState.active).toBe(true)
    return fixtures
  }

  it('holds back an edit made while it is out, and that edit is sent once the choice is answered', async () => {
    const { p, answerStore } = await withTheQuestionOpen()
    let answerChoice!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerChoice = resolve }))
    mockUpdate.mockResolvedValue({ currentVersion: 7 })
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'na de keuze getypt', lastEditedAt: 't2' }
    await nextTick()

    // Sent now it would carry the version of the choice, and lose to it.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.hasUnsavedChanges.value).toBe(true)

    answerChoice({ currentVersion: 6 })
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(3)
    expect(mockUpdate.mock.calls[2][1].answers['0.1'].value).toBe('na de keuze getypt')
    expect(mockUpdate.mock.calls[2][2]).toEqual({ expectedVersion: 6 })
    expect(p.sync.knownVersion.value).toBe(7)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('sends an edit that waited behind it also when the choice itself failed, and the choice goes along', async () => {
    const { p, answerStore } = await withTheQuestionOpen()
    let failChoice!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { failChoice = reject }))
    mockUpdate.mockResolvedValue({ currentVersion: 6 })
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'na de keuze getypt', lastEditedAt: 't2' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    expect(mockUpdate).toHaveBeenCalledTimes(2)

    failChoice(new MockApiError('Serverfout', 500))
    await vi.advanceTimersByTimeAsync(500)

    expect(mockUpdate).toHaveBeenCalledTimes(3)
    expect(mockUpdate.mock.calls[2][1].answers).toMatchObject({ '1.1': { value: 'mijn' }, '0.1': { value: 'na de keuze getypt' } })
    expect(mockUpdate.mock.calls[2][2]).toEqual({ expectedVersion: 5 })
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
  })

  it('is waited for by a poll, as any save is', async () => {
    const { p } = await withTheQuestionOpen()
    let answerChoice!: (value: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerChoice = resolve }))
    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 6,
      state: serverState({ '1.1': { value: 'mijn', lastEditedAt: 't' } }),
    }))

    const poll = p.sync.handleRemoteChange('0')
    await vi.advanceTimersByTimeAsync(1000)
    expect(mockGet).toHaveBeenCalledTimes(2)
    answerChoice({ currentVersion: 6 })
    await poll

    expect(mockGet).toHaveBeenCalledTimes(3)
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  describe('with an answer so slow that a poll passes it', () => {
    // The choice for 'mijn' is out, and a poll gives up waiting for it.
    async function withAPollPastTheChoice(polled: { currentVersion: number; value: string; title?: string }) {
      const fixtures = await withTheQuestionOpen()
      let answerChoice!: (value: unknown) => void
      mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerChoice = resolve }))
      mockUpdate.mockResolvedValue({ currentVersion: 8 })
      fixtures.p.conflictState.resolve(new Map([['1.1', 'mine']]))
      await nextTick()
      mockGet.mockResolvedValueOnce(getResponse({
        currentVersion: polled.currentVersion,
        state: serverState({
          '1.1': { value: polled.value, lastEditedAt: 't' },
          ...(polled.title && { '0.1': { value: polled.title } }),
        }),
      }))
      const poll = fixtures.p.sync.handleRemoteChange('1')
      await vi.advanceTimersByTimeAsync(2000)
      await poll
      expect(fixtures.p.sync.hasDeferredChanges()).toBe(true)
      return { ...fixtures, answerChoice }
    }

    async function withAPollPastTheChoiceAndTypedOn(polled: { currentVersion: number; value: string; title?: string }) {
      const fixtures = await withAPollPastTheChoice(polled)
      fixtures.answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn en meer', lastEditedAt: 't2' }
      await nextTick()
      await vi.advanceTimersByTimeAsync(500)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      return fixtures
    }

    it('saves what the user typed on, without a question about the value the user chose', async () => {
      const { p, answerChoice } = await withAPollPastTheChoiceAndTypedOn({ currentVersion: 6, value: 'mijn' })

      answerChoice({ currentVersion: 6 })
      await vi.advanceTimersByTimeAsync(500)

      expect(p.conflictState.active).toBe(false)
      expect(mockUpdate).toHaveBeenCalledTimes(3)
      expect(mockUpdate.mock.calls[2][1].answers['1.1'].value).toBe('mijn en meer')
      expect(mockUpdate.mock.calls[2][2]).toEqual({ expectedVersion: 6 })
      expect(p.sync.hasDeferredChanges()).toBe(false)
      expect(p.sync.heldBackDropped.value).toBe(1)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('saves it without that question also when a colleague saved in another section meanwhile', async () => {
      const { p, answerChoice } = await withAPollPastTheChoiceAndTypedOn({ currentVersion: 7, value: 'mijn', title: 'van een collega' })

      answerChoice({ currentVersion: 6 })
      await vi.advanceTimersByTimeAsync(500)

      expect(p.conflictState.active).toBe(false)
      expect(mockUpdate).toHaveBeenCalledTimes(3)
      expect(mockUpdate.mock.calls[2][1].answers).toMatchObject({ '1.1': { value: 'mijn en meer' }, '0.1': { value: 'van een collega' } })
      expect(mockUpdate.mock.calls[2][2]).toEqual({ expectedVersion: 7 })
      expect(p.sync.heldBackDropped.value).toBe(1)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('counts the choice as saved once its answer is in, also when a colleague saved in another section meanwhile', async () => {
      const { p, answerChoice } = await withAPollPastTheChoice({ currentVersion: 7, value: 'mijn', title: 'van een collega' })
      expect(p.sync.hasUnsavedChanges.value).toBe(true)

      answerChoice({ currentVersion: 6 })
      await vi.advanceTimersByTimeAsync(0)

      expect(p.sync.hasUnsavedChanges.value).toBe(false)
      expect(p.sync.hasDeferredChanges()).toBe(false)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
    })

    it('still asks about a value that a colleague saved over the choice meanwhile', async () => {
      const { p, answerChoice } = await withAPollPastTheChoiceAndTypedOn({ currentVersion: 7, value: 'van een collega, later' })

      answerChoice({ currentVersion: 6 })
      await vi.advanceTimersByTimeAsync(500)

      expect(p.sync.heldBackDropped.value).toBe(0)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(p.conflictState.active).toBe(true)
      expect(p.conflictState.fields.map(field => [field.myFormatted, field.theirFormatted])).toEqual([
        ['mijn en meer', 'van een collega, later'],
      ])
      expect(p.sync.hasUnsavedChanges.value).toBe(true)
    })

    it('offers such a value again at the next poll, while it is still held back', async () => {
      const { p, answerChoice } = await withAPollPastTheChoice({ currentVersion: 7, value: 'van een collega, later' })
      answerChoice({ currentVersion: 6 })
      await vi.advanceTimersByTimeAsync(0)
      mockGet.mockResolvedValueOnce(getResponse({
        currentVersion: 7,
        state: serverState({ '1.1': { value: 'van een collega, later', lastEditedAt: 't' } }),
      }))

      const offered = await p.sync.handleRemoteChange('1')

      expect(offered.activeSectionChanges.map(change => change.fieldId)).toEqual(['1.1'])
    })


    it.each([
      ['and nothing else', {}],
      ['and another section with it', { '0.1': { value: 'titel van een collega' } }],
    ])('takes the value back that a colleague restored after that poll, %s', async (_, others) => {
      const { p, answerStore, answerChoice } = await withAPollPastTheChoice({ currentVersion: 6, value: 'mijn' })
      mockGet.mockResolvedValueOnce(getResponse({
        currentVersion: 7,
        state: serverState({ '1.1': { value: 'van een collega' }, ...others }),
      }))
      const secondPoll = p.sync.handleRemoteChange('1')
      await vi.advanceTimersByTimeAsync(2000)
      await secondPoll
      expect(p.sync.hasDeferredChanges()).toBe(false)
      expect(p.sync.heldBackDropped.value).toBe(1)

      answerChoice({ currentVersion: 6 })
      await vi.advanceTimersByTimeAsync(60_000)

      expect(answerStore.answers[FormType.DPIA]).toEqual({ '1.1': { value: 'van een collega' }, ...others })
      expect(p.sync.knownVersion.value).toBe(7)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('takes the value back also where the colleague had restored it before that poll, with another section changed', async () => {
      const { p, answerStore } = await withTheQuestionOpen()
      const restored = { '1.1': { value: 'van een collega' }, '0.1': { value: 'titel van een collega' } }
      let answerChoice!: (value: unknown) => void
      mockUpdate.mockImplementationOnce(() => new Promise((resolve) => { answerChoice = resolve }))
      p.conflictState.resolve(new Map([['1.1', 'mine']]))
      await nextTick()
      mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 7, state: serverState(restored) }))
      const poll = p.sync.handleRemoteChange('1')
      await vi.advanceTimersByTimeAsync(2000)
      await poll
      expect(p.sync.hasDeferredChanges()).toBe(false)

      answerChoice({ currentVersion: 6 })
      await vi.advanceTimersByTimeAsync(60_000)

      expect(answerStore.answers[FormType.DPIA]).toEqual(restored)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })
  })

  describe('made while a save is out, which left with the version from before the dialog', () => {
    async function withASaveOutAndTheChoiceMade() {
      const fixtures = await withTheQuestionOpen()
      let failSave!: (error: unknown) => void
      mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { failSave = reject }))
      mockUpdate.mockResolvedValue({ currentVersion: 6 })
      // As a date field does that commits its value when the dialog takes the focus.
      fixtures.answerStore.answers[FormType.DPIA]['0.1'] = { value: 'mijn titel', lastEditedAt: 't' }
      await nextTick()
      await vi.advanceTimersByTimeAsync(500)
      expect(mockUpdate).toHaveBeenCalledTimes(2)

      fixtures.p.conflictState.resolve(new Map([['1.1', 'mine']]))
      await vi.advanceTimersByTimeAsync(4000)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      return { ...fixtures, failSave }
    }
    const lastSent = () => ({ answers: mockUpdate.mock.calls.at(-1)![1].answers, options: mockUpdate.mock.calls.at(-1)![2] })

    it('is sent by the merge that follows when that save is refused', async () => {
      const { p, failSave } = await withASaveOutAndTheChoiceMade()
      mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '1.1': { value: 'van een collega' } }) }))

      failSave(new MockApiError('Conflict', 409))
      await vi.advanceTimersByTimeAsync(60_000)

      expect(mockUpdate).toHaveBeenCalledTimes(3)
      expect(lastSent().answers).toMatchObject({ '1.1': { value: 'mijn' }, '0.1': { value: 'mijn titel' } })
      expect(lastSent().options).toEqual({ expectedVersion: 5 })
      expect(p.conflictState.active).toBe(false)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('gets a save of its own when that save failed, ahead of the retry that waits', async () => {
      const { p, failSave } = await withASaveOutAndTheChoiceMade()

      failSave(new MockApiError('Serverfout', 500))
      await vi.advanceTimersByTimeAsync(500)

      expect(mockUpdate).toHaveBeenCalledTimes(3)
      expect(lastSent().answers).toMatchObject({ '1.1': { value: 'mijn' }, '0.1': { value: 'mijn titel' } })
      expect(lastSent().options).toEqual({ expectedVersion: 5 })
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('asks for that save itself, where no watcher of the stores does', async () => {
      vi.useFakeTimers()
      const { answerStore } = initStores()
      mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
      const { createApiPersistence } = await loadModule()
      const p = createApiPersistence('a1')
      await p.loadAppState(FormType.DPIA)
      p.snapshotBaseline()
      answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
      mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
      mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '1.1': { value: 'van een collega' } }) }))
      await p.saveAppState()
      await nextTick()
      let failSave!: (error: unknown) => void
      mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { failSave = reject }))
      mockUpdate.mockResolvedValue({ currentVersion: 6 })
      answerStore.answers[FormType.DPIA]['0.1'] = { value: 'mijn titel', lastEditedAt: 't' }
      const saveOut = p.saveAppState()
      p.conflictState.resolve(new Map([['1.1', 'mine']]))
      await nextTick()

      failSave(new MockApiError('Serverfout', 500))
      await saveOut
      await vi.advanceTimersByTimeAsync(500)

      expect(mockUpdate).toHaveBeenCalledTimes(3)
      expect(lastSent().answers).toMatchObject({ '1.1': { value: 'mijn' }, '0.1': { value: 'mijn titel' } })
      expect(lastSent().options).toEqual({ expectedVersion: 5 })
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    describe('when the editor is left while it waits', () => {
      it('counts as unsent until then, so that leaving the page asks first', async () => {
        const { p } = await withASaveOutAndTheChoiceMade()

        expect(p.sync.hasUnsavedChanges.value).toBe(true)
      })

      it('is sent at once, beside the save that will be refused', async () => {
        const { p, teardown, failSave } = await withASaveOutAndTheChoiceMade()

        p.flushSave()
        teardown()

        expect(mockUpdate).toHaveBeenCalledTimes(3)
        expect(lastSent().answers).toMatchObject({ '1.1': { value: 'mijn' }, '0.1': { value: 'mijn titel' } })
        expect(lastSent().options).toEqual({ expectedVersion: 5 })
        failSave(new MockApiError('Conflict', 409))
        await vi.advanceTimersByTimeAsync(60_000)
        expect(mockUpdate).toHaveBeenCalledTimes(3)
      })

      it('is not sent a second time when a save has carried it since', async () => {
        const { teardown, failSave } = await withASaveOutAndTheChoiceMade()
        failSave(new MockApiError('Serverfout', 500))
        await vi.advanceTimersByTimeAsync(500)
        expect(mockUpdate).toHaveBeenCalledTimes(3)

        teardown()

        expect(mockUpdate).toHaveBeenCalledTimes(3)
      })

      it('is kept for after the login when the session turns out to be over', async () => {
        const { teardown } = await withASaveOutAndTheChoiceMade()
        mockUpdate.mockRejectedValueOnce(new MockSessionExpiredError())

        teardown()
        await vi.advanceTimersByTimeAsync(0)

        expect(JSON.parse(sessionStorage.getItem('pending:a1')!)).toEqual([
          ['1.1', { key: '1.1', value: { value: 'mijn', lastEditedAt: 't' } }],
          ['0.1', { key: '0.1', value: { value: 'mijn titel', lastEditedAt: 't' } }],
        ])
      })

      it('is kept then with what the user typed after it', async () => {
        const { teardown, answerStore } = await withASaveOutAndTheChoiceMade()
        answerStore.answers[FormType.DPIA]['1.2'] = { value: 'nog iets', lastEditedAt: 't' }
        await nextTick()
        mockUpdate.mockRejectedValueOnce(new MockSessionExpiredError())

        teardown()
        await vi.advanceTimersByTimeAsync(0)

        expect(Object.fromEntries(JSON.parse(sessionStorage.getItem('pending:a1')!))).toEqual({
          '1.1': { key: '1.1', value: { value: 'mijn', lastEditedAt: 't' } },
          '0.1': { key: '0.1', value: { value: 'mijn titel', lastEditedAt: 't' } },
          '1.2': { key: '1.2', value: { value: 'nog iets', lastEditedAt: 't' } },
        })
      })

      it('is not tried again when that request fails, with the editor gone', async () => {
        const { teardown } = await withASaveOutAndTheChoiceMade()
        mockUpdate.mockRejectedValueOnce(new MockApiError('Serverfout', 500))

        teardown()
        await vi.advanceTimersByTimeAsync(60_000)

        expect(mockUpdate).toHaveBeenCalledTimes(3)
        expect(console.error).toHaveBeenCalledWith('Failed to save the choice on leaving the editor:', expect.any(MockApiError))
        expect(sessionStorage.getItem('pending:a1')).toBeNull()
      })

      it('leaves a later change of a colleague that a poll has held back since in place, and saves the rest', async () => {
        const { p, teardown } = await withASaveOutAndTheChoiceMade()
        mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 7, state: serverState({ '1.1': { value: 'van een collega, later' } }) }))
        const poll = p.sync.handleRemoteChange('1')
        await vi.advanceTimersByTimeAsync(2000)
        await poll
        expect(p.sync.hasDeferredChanges()).toBe(true)

        teardown()

        expect(mockUpdate).toHaveBeenCalledTimes(3)
        expect(lastSent().answers).toMatchObject({ '1.1': { value: 'van een collega, later' }, '0.1': { value: 'mijn titel' } })
        expect(lastSent().options).toEqual({ expectedVersion: 7 })
      })

      it('keeps only the rest for after the login then, when the session turns out to be over', async () => {
        const { p, teardown } = await withASaveOutAndTheChoiceMade()
        mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 7, state: serverState({ '1.1': { value: 'van een collega, later' } }) }))
        const poll = p.sync.handleRemoteChange('1')
        await vi.advanceTimersByTimeAsync(2000)
        await poll
        mockUpdate.mockRejectedValueOnce(new MockSessionExpiredError())

        teardown()
        await vi.advanceTimersByTimeAsync(0)

        expect(JSON.parse(sessionStorage.getItem('pending:a1')!)).toEqual([
          ['0.1', { key: '0.1', value: { value: 'mijn titel', lastEditedAt: 't' } }],
        ])
      })

      it('is not sent from stores that the next assessment has taken', async () => {
        const { teardown } = await withASaveOutAndTheChoiceMade()
        const { createApiPersistence } = await loadModule()
        mockGet.mockResolvedValueOnce(getResponse({ id: 'second', currentVersion: 4 }))
        await createApiPersistence('second').loadAppState(FormType.DPIA)

        teardown()

        expect(mockUpdate).toHaveBeenCalledTimes(2)
      })
    })
  })
})

describe('a change of a colleague that a poll held back, when a refused save brings the state of the server', () => {
  // A save of this user is out. A colleague saved version 2 meanwhile, and a poll
  // holds the change to field 1.1 of the open section back for [Bijwerken].
  async function withASlowSaveAndAChangeHeldBack(field: '0.1' | '1.1') {
    vi.useFakeTimers()
    const fixtures = await watchedPersistence()
    let refuseSave!: (error: unknown) => void
    mockUpdate.mockImplementationOnce(() => new Promise((_, reject) => { refuseSave = reject }))
    fixtures.answerStore.answers[FormType.DPIA][field] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    await vi.advanceTimersByTimeAsync(500)
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    const poll = fixtures.p.sync.handleRemoteChange('1')
    await vi.advanceTimersByTimeAsync(2000)
    await poll
    expect(fixtures.p.sync.hasDeferredChanges()).toBe(true)
    return { ...fixtures, refuseSave: () => refuseSave(new MockApiError('Conflict', 409)) }
  }

  it('leaves the value the user chose in the conflict dialog on the form, and saves it', async () => {
    const { p, answerStore, refuseSave } = await withASlowSaveAndAChangeHeldBack('1.1')
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 2, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    refuseSave()
    await vi.advanceTimersByTimeAsync(0)
    expect(p.conflictState.active).toBe(true)
    mockUpdate.mockResolvedValue({ currentVersion: 3 })

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'mijn', lastEditedAt: 't' })
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
    expect(mockUpdate.mock.calls[1][2]).toEqual({ expectedVersion: 2 })
    expect(p.sync.knownVersion.value).toBe(3)
    expect(p.sync.hasDeferredChanges()).toBe(false)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('shows what the server holds after a merge without a question, not the older value that was held back', async () => {
    const { p, answerStore, refuseSave } = await withASlowSaveAndAChangeHeldBack('0.1')
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3, state: serverState({ '1.1': { value: 'van een collega, later' } }) }))
    mockUpdate.mockResolvedValue({ currentVersion: 4 })
    expect(p.sync.heldBackDropped.value).toBe(0)

    refuseSave()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(p.conflictState.active).toBe(false)
    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'van een collega, later' })
    expect(mockUpdate).toHaveBeenCalledTimes(2)
    expect(mockUpdate.mock.calls[1][1].answers).toMatchObject({ '0.1': { value: 'mijn' }, '1.1': { value: 'van een collega, later' } })
    expect(p.sync.knownVersion.value).toBe(4)
    expect(p.sync.hasDeferredChanges()).toBe(false)
    // For the editor, whose offer to update has nothing left to offer.
    expect(p.sync.heldBackDropped.value).toBe(1)
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  describe('behind the question of [Bijwerken], which the colleague then took the ground from', () => {
    // The colleague put field 1.1 back as it was. The refused save then merges
    // without a question, and saves the value of this user as version 4.
    async function withTheQuestionOpenAndTheMergeBehindIt() {
      const fixtures = await withASlowSaveAndAChangeHeldBack('1.1')
      expect(await fixtures.p.sync.applyDeferredChanges()).toBe('conflict')
      mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 3 }))
      mockUpdate.mockResolvedValueOnce({ currentVersion: 4 })
      fixtures.refuseSave()
      await vi.advanceTimersByTimeAsync(0)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(mockUpdate.mock.calls[1][1].answers['1.1'].value).toBe('mijn')
      expect(fixtures.p.conflictState.active).toBe(true)
      return fixtures
    }

    it('keeps the version of that merge when the user chooses the own value', async () => {
      const { p, answerStore } = await withTheQuestionOpenAndTheMergeBehindIt()

      p.conflictState.resolve(new Map([['1.1', 'mine']]))
      await vi.advanceTimersByTimeAsync(10_000)

      expect(p.conflictState.active).toBe(false)
      expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'mijn', lastEditedAt: 't' })
      expect(p.sync.knownVersion.value).toBe(4)
      expect(mockUpdate).toHaveBeenCalledTimes(2)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })

    it('saves the value of the colleague that the question showed when the user chooses that one', async () => {
      const { p, answerStore } = await withTheQuestionOpenAndTheMergeBehindIt()
      mockUpdate.mockResolvedValueOnce({ currentVersion: 5 })

      p.conflictState.resolve(new Map([['1.1', 'theirs']]))
      await vi.advanceTimersByTimeAsync(10_000)

      expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'van een collega' })
      expect(mockUpdate).toHaveBeenCalledTimes(3)
      expect(mockUpdate.mock.calls[2][1].answers['1.1'].value).toBe('van een collega')
      expect(mockUpdate.mock.calls[2][2]).toEqual({ expectedVersion: 4 })
      expect(p.sync.knownVersion.value).toBe(5)
      expect(p.sync.hasUnsavedChanges.value).toBe(false)
    })
  })
})

describe('a second conflict on the way out of the first', () => {
  it('does not ask about a field the colleague changed twice and this user never touched', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '0.1': { value: 'collega, eerste keer' } }) }))
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 6, state: serverState({ '0.1': { value: 'collega, tweede keer' } }) }))
    mockUpdate.mockResolvedValue({ currentVersion: 7 })

    await vi.advanceTimersByTimeAsync(10_000)

    expect(p.conflictState.active).toBe(false)
    expect(mockUpdate).toHaveBeenCalledTimes(3)
    const sent = mockUpdate.mock.calls[2][1].answers
    expect(sent['0.1'].value).toBe('collega, tweede keer')
    expect(sent['1.1'].value).toBe('mijn')
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('does not bring back the value this user gave up in the dialog', async () => {
    vi.useFakeTimers()
    const { p, answerStore } = await watchedPersistence()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    await nextTick()
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 5, state: serverState({ '1.1': { value: 'van een collega' } }) }))
    await vi.advanceTimersByTimeAsync(500)
    expect(p.conflictState.active).toBe(true)
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({
      currentVersion: 6,
      state: serverState({ '1.1': { value: 'van een collega' }, '0.1': { value: 'ook van een collega' } }),
    }))
    mockUpdate.mockResolvedValue({ currentVersion: 7 })

    p.conflictState.resolve(new Map([['1.1', 'theirs']]))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(p.conflictState.active).toBe(false)
    expect(answerStore.answers[FormType.DPIA]['1.1']).toEqual({ value: 'van een collega' })
    expect(p.sync.hasUnsavedChanges.value).toBe(false)
  })
})

function teardownTimers() {
  vi.runOnlyPendingTimers()
}
