import type { AssessmentState, GroupedAnswerValue, IndexedGroupElement } from '../models/assessmentState'
import { FormType } from '../models/dpia'
import { useSchemaStore } from '../stores/schemas'
import type { TaskStoreType } from '../stores/tasks'
import type { Answer, AnswerStoreType } from '../stores/answers'
import { parseInstanceId } from '../stores/tasks'
import { flattenGroupedAnswers } from './groupedAnswers'
import { isValidTaskId, sanitizeAnswers } from './sanitizeState'
import { migrateOptionValueAnswers } from './stateMigration'

/**
 * Apply an AssessmentState to the task and answer stores.
 * The state uses the unified format (no namespace wrapping).
 * Flattens grouped answers and writes to the active namespace.
 */
export function applyStateToStores(
  state: AssessmentState,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
): void {
  if (state._prescanAnswers) applyPreScan(state._prescanAnswers, taskStore, answerStore)

  const ns = taskStore.activeNamespace

  // Apply completedTasks. An id the server would refuse is left out, or every
  // save of this state would fail.
  const completed: unknown = state.metadata?.completedTasks
  const completedIds = Array.isArray(completed) ? completed.filter(isValidTaskId) : []
  if (completedIds.length) {
    taskStore.completedRootTaskIds[ns] = new Set(completedIds)
  }

  // Flatten grouped answers if present, then apply
  const answers = state.answers || {}
  if (Object.keys(answers).length > 0) {
    const flat = Object.values(answers).some(v => Array.isArray(v))
      ? flattenGroupedAnswers(answers as Record<string, GroupedAnswerValue>)
      : answers

    // Sanitize here as well as on import: this is the single point every state
    // passes through (import, server load, browser storage).
    const { answers: safe } = sanitizeAnswers(flat as Record<string, unknown>)

    answerStore.answers[ns] = migrateOptionValueAnswers(
      safe as Record<string, Answer>,
      taskStore.flatTasks[ns],
    )
  }
}

/**
 * Rebuild repeatable task instances from answer keys and grouped answers.
 * After init() creates default instances (1 per repeatable, index 0),
 * this scans answers for additional indices and creates matching instances.
 *
 * When groupedAnswers is provided (the original un-flattened state),
 * empty instances (with _index but no child answers) are also preserved.
 */
export function rebuildRepeatableInstances(
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
  groupedAnswers?: Record<string, GroupedAnswerValue>,
): void {
  const ns = taskStore.activeNamespace
  const answers = answerStore.answers[ns] || {}
  const tasks = taskStore.flatTasks[ns]

  for (const [taskId, task] of Object.entries(tasks)) {
    if (!task.repeatable) continue

    // Nested repeatables under a repeatable parent are already created by
    // createTaskInstance's child propagation; re-adding them here would
    // overwrite their parent link with a task id instead of an instance id.
    const parentTask = task.parentId ? tasks[task.parentId] : undefined
    if (parentTask?.repeatable) continue

    const indices = new Set<number>()

    // Collect indices from flat answer keys
    for (const childId of task.childrenIds) {
      for (const key of Object.keys(answers)) {
        const parsed = parseInstanceId(key)
        if (parsed.taskId === childId && parsed.index !== undefined) {
          indices.add(parsed.index)
        }
      }
    }

    // Also collect indices from grouped answers (includes empty instances)
    if (groupedAnswers) {
      const groupedValue = groupedAnswers[taskId]
      if (Array.isArray(groupedValue)) {
        for (const element of groupedValue as IndexedGroupElement[]) {
          indices.add(element._index)
        }
      }
    }

    for (const index of Array.from(indices).sort((a, b) => a - b)) {
      if (index === 0) continue
      taskStore.addRepeatableTaskInstance(taskId, task.parentId || undefined, index)
    }

    // Remove default instance (index 0) if it has no answers but other indices do.
    // This happens when a user deleted the first repeatable group.
    if (indices.size > 0 && !indices.has(0)) {
      const defaultInstanceId = `${taskId}[0]`
      taskStore.removeRepeatableTaskInstance(defaultInstanceId)
    }
  }
}

/** Put a pre-scan next to the open DPIA, where the references of its questions look. */
function applyPreScan(
  answers: Record<string, GroupedAnswerValue>,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
): void {
  const open = taskStore.activeNamespace
  taskStore.setActiveNamespace(FormType.PRE_SCAN)
  answerStore.setActiveNamespace(FormType.PRE_SCAN)
  taskStore.init(useSchemaStore().getSchema(FormType.PRE_SCAN)!.tasks, true)
  applyStateToStores({ metadata: { createdAt: '' }, answers }, taskStore, answerStore)
  taskStore.setActiveNamespace(open)
  answerStore.setActiveNamespace(open)
}
