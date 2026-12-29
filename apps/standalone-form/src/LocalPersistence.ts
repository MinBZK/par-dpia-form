import { computed, reactive, watch, type Ref } from 'vue'
import {
  useAnswerStore,
  useTaskStore,
  useSchemaStore,
  FormType,
  OUTPUT_SCHEMA_URL,
  type PersistenceProvider,
  type SaveStatus,
  type AssessmentState,
  type GroupedAnswerValue,
  migrateStateV1toV2,
  applyStateToStores,
  groupAnswers,
} from '@overheid-assessment/core'

/** Loosely-typed shape of state read from storage: it may be a current flat
 *  state, or an older namespaced/taskState format handled during migration. */
interface LoadedState {
  metadata?: { urn?: string; createdAt?: string; completedTasks?: string[] }
  answers?: Record<string, GroupedAnswerValue | Record<string, GroupedAnswerValue>>
  taskState?: Record<string, { completedRootTaskIds?: string[] }>
  _prescanAnswers?: AssessmentState['_prescanAnswers']
}

/** Persistence provider with standalone-only extras for the landing page. */
export interface LocalPersistence extends PersistenceProvider {
  /** Whether a non-empty saved state exists for the given assessment type. */
  hasSavedState(namespace: FormType): boolean
  /** Only there when storing fails: that it works is what a user expects. */
  saveStatus: Readonly<Ref<SaveStatus | undefined>>
  /** Take the pre-scan a DPIA was started from out of the stores, to make room
   *  for the user's own. The DPIA brings it back from storage when it opens. */
  dropPreScanOfDpia(): void
}

const hasKeys = (record?: object): boolean => Object.keys(record ?? {}).length > 0

function getStorageKey(namespace: string): string {
  return `app_state_${namespace}`
}

function getUiStorageKey(namespace: string): string {
  return `ui_state_${namespace}`
}

export function createLocalPersistence(): LocalPersistence {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()

  // Storage refuses a write when it is full or when the browser blocks it. The
  // answers on screen are then ahead of what a reload would bring back. Kept per
  // form: one provider serves all three, and the stores keep the answers of a
  // form that is not open.
  const failedForms = reactive(new Set<FormType>())
  const saveStatus = computed<SaveStatus | undefined>(() =>
    failedForms.has(taskStore.activeNamespace) ? { state: 'unsaved' } : undefined)

  // The pre-scan the DPIA was started from. It is kept with the DPIA, because
  // the browser can hold another pre-scan of its own.
  let preScanOfDpia: AssessmentState['_prescanAnswers']

  function saveAppState(): void {
    const ns = taskStore.activeNamespace
    try {
      const schemaStore = useSchemaStore()

      const flatAnswers = answerStore.answers[ns] || {}
      const flatTasks = taskStore.flatTasks[ns] || {}
      const completedTasks = Array.from(taskStore.completedRootTaskIds[ns])
        .sort((a, b) => parseInt(a) - parseInt(b))

      // Save in unified format (same as API/export)
      const state: AssessmentState = {
        $schema: OUTPUT_SCHEMA_URL,
        metadata: {
          createdAt: new Date().toISOString(),
          urn: schemaStore.getUrn(ns),
          ...(completedTasks.length > 0 && { completedTasks }),
        },
        answers: Object.keys(flatTasks).length > 0
          ? groupAnswers(flatAnswers, flatTasks, taskStore.taskInstances[ns])
          : flatAnswers,
        ...(ns === FormType.DPIA && preScanOfDpia && { _prescanAnswers: preScanOfDpia }),
      }

      localStorage.setItem(getStorageKey(ns), JSON.stringify(state))
      failedForms.delete(ns)
    } catch (error) {
      console.error('Failed to save app state to local storage:', error)
      failedForms.add(ns)
    }
    // Where the user was in the form is a convenience: losing it loses no work.
    try {
      localStorage.setItem(getUiStorageKey(ns), JSON.stringify({
        currentRootTaskId: taskStore.currentRootTaskId[ns],
      }))
    } catch (error) {
      console.error('Failed to save the place in the form to local storage:', error)
    }
  }

  function loadAppState(): AssessmentState | null {
    try {
      const ns = taskStore.activeNamespace
      const stateData = localStorage.getItem(getStorageKey(ns))
      if (!stateData) return null

      const schemaStore = useSchemaStore()
      const urnLookup: Record<string, string> = {}
      try { urnLookup[FormType.DPIA] = schemaStore.getUrn(FormType.DPIA) } catch { /* */ }
      try { urnLookup[FormType.PRE_SCAN] = schemaStore.getUrn(FormType.PRE_SCAN) } catch { /* */ }

      const raw = JSON.parse(stateData) as AssessmentState
      const migrated = migrateStateV1toV2(raw, urnLookup) as LoadedState

      const answers = migrated.answers || {}
      const metadata = migrated.metadata || {}

      // Old format: answers wrapped in namespace key
      const isNamespaced = answers[FormType.DPIA] || answers[FormType.PRE_SCAN]

      let resolvedAnswers: Record<string, GroupedAnswerValue>
      let completedTasks: string[]

      if (isNamespaced) {
        resolvedAnswers = (answers[ns] as Record<string, GroupedAnswerValue>) || {}
        completedTasks = migrated.taskState?.[ns]?.completedRootTaskIds
          || metadata.completedTasks || []
      } else {
        resolvedAnswers = answers as Record<string, GroupedAnswerValue>
        completedTasks = metadata.completedTasks || []
      }

      const state: AssessmentState = {
        metadata: {
          urn: metadata.urn,
          createdAt: metadata.createdAt || new Date().toISOString(),
          ...(completedTasks.length > 0 && { completedTasks }),
        },
        answers: resolvedAnswers,
        ...(migrated._prescanAnswers && { _prescanAnswers: migrated._prescanAnswers }),
      }

      if (hasKeys(state.answers) || hasKeys(state._prescanAnswers)) {
        // The form puts this in place of what the stores hold, so the screen
        // and storage agree again. Without it the stores keep what was typed.
        failedForms.delete(ns)
        return state
      }
    } catch (error) {
      console.error('Failed to load app state from local storage:', error)
    }
    return null
  }

  function applyAppState(state: AssessmentState): void {
    if (taskStore.activeNamespace === FormType.DPIA) preScanOfDpia = state._prescanAnswers
    applyStateToStores(state, taskStore, answerStore)
  }

  function hasSavedState(namespace: FormType): boolean {
    try {
      const data = localStorage.getItem(getStorageKey(namespace))
      if (!data) return false
      const parsed = JSON.parse(data) as { answers?: Record<string, unknown>; _prescanAnswers?: object }
      const answers = parsed.answers ?? {}
      // Old caches namespace their answers; current format stores them flat.
      const scoped = (answers[namespace] as Record<string, unknown> | undefined) ?? answers
      return hasKeys(scoped) || hasKeys(parsed._prescanAnswers)
    } catch {
      return false
    }
  }

  function dropPreScanOfDpia(): void {
    if (!preScanOfDpia) return
    preScanOfDpia = undefined
    answerStore.answers[FormType.PRE_SCAN] = {}
  }

  function clearSavedState(namespace?: FormType): void {
    const ns = namespace ?? taskStore.activeNamespace
    localStorage.removeItem(getStorageKey(ns))
    localStorage.removeItem(getUiStorageKey(ns))
    failedForms.delete(ns)
    if (ns === FormType.DPIA) dropPreScanOfDpia()
  }

  function setupWatchers(): void {
    watch(
      [() => taskStore.currentRootTaskId, () => taskStore.completedRootTaskIds, () => answerStore.answers, () => taskStore.taskInstances],
      () => {
        if (taskStore.isInitialized[taskStore.activeNamespace]) {
          saveAppState()
        }
      },
      { deep: true },
    )
  }

  function restoreUiState(): void {
    try {
      const ns = taskStore.activeNamespace
      const uiData = localStorage.getItem(getUiStorageKey(ns))
      if (uiData) {
        const uiState = JSON.parse(uiData)
        if (uiState.currentRootTaskId) {
          taskStore.currentRootTaskId[ns] = uiState.currentRootTaskId
        }
      } else {
        // Fallback: recover from old DPIASnapshot format
        const stateData = localStorage.getItem(getStorageKey(ns))
        if (stateData) {
          const raw = JSON.parse(stateData)
          const legacyTaskId = raw?.taskState?.[ns]?.currentRootTaskId
          if (legacyTaskId) {
            taskStore.currentRootTaskId[ns] = legacyTaskId
          }
        }
      }
    } catch { /* ignore */ }
  }

  return {
    saveAppState,
    loadAppState,
    applyAppState,
    hasSavedState,
    dropPreScanOfDpia,
    clearSavedState,
    setupWatchers,
    restoreUiState,
    saveStatus,
  }
}
