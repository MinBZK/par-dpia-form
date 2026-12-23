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

  it('returns early during conflict when server has no state', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockResolvedValueOnce(getResponse({ state: null }))

    await p.saveAppState()
    expect(p.conflictState.active).toBe(false)
  })

  it('aborts conflict handling when the conflict GET fails with SessionExpiredError', async () => {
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
  })

  it('rethrows when the conflict GET fails with a non-session error', async () => {
    const { answerStore } = initStores()
    mockGet.mockResolvedValueOnce(getResponse({ currentVersion: 1 }))
    const { createApiPersistence } = await loadModule()
    const p = createApiPersistence('a1')
    await p.loadAppState(FormType.DPIA)
    p.snapshotBaseline()

    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'x', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('Conflict', 409))
    mockGet.mockRejectedValueOnce(new Error('GET kapot'))

    await expect(p.saveAppState()).rejects.toThrow('GET kapot')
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
      state: { metadata: { createdAt: '2026-01-01', urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': { value: 'iets anders' } } },
    }))
    mockUpdate.mockResolvedValueOnce(getResponse({ currentVersion: 21 }))

    p.conflictState.resolve(new Map([['1.1', 'mine']]))
    await nextTick()
    await Promise.resolve()
    await Promise.resolve()
    await nextTick()

    expect(p.sync.knownVersion.value).toBe(21)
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
  it('ignores a "mine" choice for a field absent from pendingChanges', async () => {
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
  it('ignores a "mine" choice for a field absent from pendingChanges', async () => {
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

  it('abandons a conflict merge when the next editor loads during the fetch', async () => {
    const { answerStore, createApiPersistence, first } = await twoEditors()
    answerStore.answers[FormType.DPIA]['1.1'] = { value: 'mijn', lastEditedAt: 't' }
    mockUpdate.mockRejectedValueOnce(new MockApiError('conflict', 409))
    let release!: (v: unknown) => void
    mockGet.mockReturnValueOnce(new Promise(resolve => { release = resolve }))

    const savePromise = first.saveAppState()
    await Promise.resolve()
    mockGet.mockResolvedValueOnce(getResponse({ id: 'second', currentVersion: 4 }))
    await createApiPersistence('second').loadAppState(FormType.DPIA)
    release(getResponse({ currentVersion: 2 }))
    await savePromise

    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(mockUpdate.mock.calls[0][0]).toBe('first')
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

function teardownTimers() {
  vi.runOnlyPendingTimers()
}
