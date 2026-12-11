import { watch } from 'vue'
import {
  useAnswerStore,
  useTaskStore,
  useSchemaStore,
  FormType,
  OUTPUT_SCHEMA_URL,
  type PersistenceProvider,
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
}

/** Persistence provider with standalone-only extras for the landing page. */
export interface LocalPersistence extends PersistenceProvider {
  /** Whether a non-empty saved state exists for the given assessment type. */
  hasSavedState(namespace: FormType): boolean
  /** Reads localStorage synchronously, so no promise. */
  loadAppState(namespace?: FormType): AssessmentState | null
  /** Remember that this form was started from the pre-scan in this browser. */
  linkPrescan(namespace: FormType): void
  /** Whether this form shows the pre-scan in this browser as its source. */
  isPrescanLinked(namespace: FormType): boolean
  unlinkPrescan(namespace: FormType): void
}

function getStorageKey(namespace: string): string {
  return `app_state_${namespace}`
}

function getUiStorageKey(namespace: string): string {
  return `ui_state_${namespace}`
}

function getPrescanLinkKey(namespace: string): string {
  return `linked_prescan_${namespace}`
}

export function createLocalPersistence(): LocalPersistence {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()

  function saveAppState(): void {
    try {
      const ns = taskStore.activeNamespace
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
      }

      localStorage.setItem(getStorageKey(ns), JSON.stringify(state))
      localStorage.setItem(getUiStorageKey(ns), JSON.stringify({
        currentRootTaskId: taskStore.currentRootTaskId[ns],
      }))
    } catch (error) {
      console.error('Failed to save app state to local storage:', error)
    }
  }

  // Reads the active form unless told otherwise; the DPIA and the IAMA also read
  // each other's saved state to show it next to their own questions.
  function loadAppState(namespace?: FormType): AssessmentState | null {
    try {
      const ns = namespace ?? taskStore.activeNamespace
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
      }

      if (Object.keys(state.answers).length > 0) {
        return state
      }
    } catch (error) {
      console.error('Failed to load app state from local storage:', error)
    }
    return null
  }

  function applyAppState(state: AssessmentState): void {
    applyStateToStores(state, taskStore, answerStore)
  }

  function hasSavedState(namespace: FormType): boolean {
    try {
      const data = localStorage.getItem(getStorageKey(namespace))
      if (!data) return false
      const parsed = JSON.parse(data) as { answers?: Record<string, unknown> }
      const answers = parsed.answers ?? {}
      // Old caches namespace their answers; current format stores them flat.
      const scoped = (answers[namespace] as Record<string, unknown> | undefined) ?? answers
      return Object.keys(scoped).length > 0
    } catch {
      return false
    }
  }

  function clearSavedState(namespace?: FormType): void {
    const ns = namespace ?? taskStore.activeNamespace
    localStorage.removeItem(getStorageKey(ns))
    localStorage.removeItem(getUiStorageKey(ns))
    // A form started anew no longer comes from the pre-scan.
    localStorage.removeItem(getPrescanLinkKey(ns))
    if (ns === FormType.PRE_SCAN) {
      // A new pre-scan is about another processing: the DPIA and IAMA started
      // from the old one must not show its answers.
      localStorage.removeItem(getPrescanLinkKey(FormType.DPIA))
      localStorage.removeItem(getPrescanLinkKey(FormType.IAMA))
    } else if (taskStore.activeNamespace === ns) {
      // Started anew from within the form (Form.vue, handleReset): the pre-scan
      // still in memory would otherwise prefill the empty form right away.
      answerStore.answers[FormType.PRE_SCAN] = {}
    }
  }

  function linkPrescan(namespace: FormType): void {
    localStorage.setItem(getPrescanLinkKey(namespace), 'true')
  }

  function unlinkPrescan(namespace: FormType): void {
    localStorage.removeItem(getPrescanLinkKey(namespace))
  }

  function isPrescanLinked(namespace: FormType): boolean {
    return localStorage.getItem(getPrescanLinkKey(namespace)) === 'true'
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
    clearSavedState,
    linkPrescan,
    isPrescanLinked,
    unlinkPrescan,
    setupWatchers,
    restoreUiState,
  }
}
