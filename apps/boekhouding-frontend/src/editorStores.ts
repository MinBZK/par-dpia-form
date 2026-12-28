import {
  FormType,
  OUTPUT_SCHEMA_URL,
  groupAnswers,
  hasInstanceMapping,
  hasValue,
  parseInstanceId,
  useAnswerStore,
  useSchemaStore,
  useTaskStore,
  type AssessmentState,
  type FlatTask,
} from '@overheid-assessment/core'
import { UI_STORAGE_PREFIX } from './storageKeys'

// The stores are shared by every editor in the tab. The editor that loaded last
// owns them, and an editor that is not the owner must not save: the stores then
// hold another assessment's answers, and its own version number still passes.
const storeOwners = new WeakMap<object, string>()

/** The stores of the form as the editor of one assessment reads them, whichever way it saves. */
export function useEditorStores(assessmentId: string, pinned?: FormType) {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()
  let pinnedNamespace = pinned ?? null

  const claimStores = () => storeOwners.set(answerStore, assessmentId)
  const ownsStores = () => (storeOwners.get(answerStore) ?? assessmentId) === assessmentId

  // Everything that is saved comes from this namespace, whatever temporary
  // switches there are (e.g. the pre-scan answers being put next to a DPIA).
  const editedNamespace = (): FormType => pinnedNamespace ?? taskStore.activeNamespace
  const pinNamespace = (namespace: FormType) => { pinnedNamespace = namespace }

  function definedTasks(): Record<string, FlatTask> {
    return taskStore.flatTasks[editedNamespace()] || {}
  }

  function parentOf(task: FlatTask | undefined): FlatTask | undefined {
    return definedTasks()[task?.parentId ?? '']
  }

  function buildMetadata(): AssessmentState['metadata'] {
    const ns = editedNamespace()
    const completedTasks = Array.from(taskStore.completedRootTaskIds[ns])
      .sort((a, b) => parseInt(a) - parseInt(b))
    return {
      createdAt: new Date().toISOString(),
      urn: useSchemaStore().getUrn(ns),
      ...(completedTasks.length > 0 && { completedTasks }),
    }
  }

  // Build state with grouped answers for API persistence
  function buildApiState(): Record<string, unknown> {
    const ns = editedNamespace()
    const flatTasks = definedTasks()
    const answers = { ...answerStore.answers[ns] }
    const apiState: Record<string, unknown> = {
      $schema: OUTPUT_SCHEMA_URL,
      metadata: buildMetadata(),
      answers: Object.keys(flatTasks).length > 0
        ? groupAnswers(answers, flatTasks, taskStore.taskInstances[ns])
        : answers,
    }

    // Preserve pre-scan answers in a separate field so usePreScanReferences
    // can cross-reference them after reload.
    if (ns === FormType.DPIA) {
      const prescanAnswers = answerStore.answers[FormType.PRE_SCAN]
      if (prescanAnswers && Object.keys(prescanAnswers).length > 0) {
        apiState._prescanAnswers = prescanAnswers
      }
    }

    return apiState
  }

  // The files walk the rows, so they lack an answer in a row that is not here,
  // and a load builds that row. A colleague's answer can come without its row:
  // in a row inside another row, or in one that this user removed.
  function hasAnswerWithoutRow(): boolean {
    const ns = taskStore.activeNamespace
    return Object.entries(answerStore.answers[ns]).some(([key, answer]) => {
      const { taskId, index } = parseInstanceId(key)
      const task = definedTasks()[taskId]
      const group = task?.repeatable ? task : parentOf(task)
      return index !== undefined && !!group?.repeatable && !hasInstanceMapping(group)
        && !taskStore.taskInstances[ns][key] && hasValue(answer.value)
    })
  }

  function saveUiState() {
    try {
      const ns = editedNamespace()
      // Don't overwrite saved section during store reset / initialization
      if (!taskStore.isInitialized[ns]) return
      localStorage.setItem(UI_STORAGE_PREFIX + assessmentId, JSON.stringify({
        currentRootTaskId: taskStore.currentRootTaskId[ns],
      }))
    } catch { /* localStorage may be unavailable */ }
  }

  function restoreUiState() {
    try {
      const raw = localStorage.getItem(UI_STORAGE_PREFIX + assessmentId)
      if (!raw) return
      const uiState = JSON.parse(raw)
      if (uiState.currentRootTaskId) {
        taskStore.currentRootTaskId[editedNamespace()] = uiState.currentRootTaskId
      }
    } catch { /* ignore parse errors */ }
  }

  return {
    claimStores,
    ownsStores,
    editedNamespace,
    pinNamespace,
    definedTasks,
    parentOf,
    buildMetadata,
    buildApiState,
    hasAnswerWithoutRow,
    saveUiState,
    restoreUiState,
  }
}
