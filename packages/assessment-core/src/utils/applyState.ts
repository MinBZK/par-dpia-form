import type { AssessmentState, GroupedAnswerValue, IndexedGroupElement } from '../models/assessmentState'
import { FormType } from '../models/dpia'
import { useSchemaStore } from '../stores/schemas'
import type { FlatTask, TaskStoreType } from '../stores/tasks'
import type { Answer, AnswerStoreType } from '../stores/answers'
import { buildInstanceId, parseInstanceId } from '../stores/tasks'
import { flattenGroupedAnswers } from './groupedAnswers'
import { hasValue } from './impactedAnswers'
import { isValidTaskId, sanitizeAnswers } from './sanitizeState'
import { migrateOptionValueAnswers } from './stateMigration'
import { syncMappedInstances } from './syncMappedInstances'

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

interface StoredRow {
  /** The index of the parent row, where the stored state names one. */
  parentIndex?: number
  isFilled: boolean
}

/** The rows of a repeatable task that the answers mention, by index. */
function collectRows(
  taskId: string,
  task: FlatTask,
  tasks: Record<string, FlatTask>,
  answers: Record<string, Answer>,
  groupedAnswers: Record<string, GroupedAnswerValue> | undefined,
): Map<number, StoredRow> {
  const rows = new Map<number, StoredRow>()

  // A nested repeatable numbers its own rows: they say nothing about this task.
  const ownFieldIds = new Set(task.childrenIds.filter((id) => !tasks[id]?.repeatable))
  if (task.childrenIds.length === 0) ownFieldIds.add(taskId)

  for (const [key, answer] of Object.entries(answers)) {
    const { taskId: fieldId, index } = parseInstanceId(key)
    if (index === undefined || !ownFieldIds.has(fieldId)) continue
    rows.set(index, { isFilled: rows.get(index)?.isFilled || hasValue(answer.value) })
  }

  // Grouped answers include empty instances
  const groupedValue = groupedAnswers?.[taskId]
  if (Array.isArray(groupedValue)) {
    for (const element of groupedValue as IndexedGroupElement[]) {
      const parentIndex = task.parentId ? element[task.parentId] : undefined
      rows.set(element._index, {
        parentIndex: typeof parentIndex === 'number' ? parentIndex : undefined,
        isFilled: rows.get(element._index)?.isFilled ?? false,
      })
    }
  }

  return rows
}

/** Put the rows of a repeatable nested in a repeatable under their parent rows. */
function rebuildNestedInstances(
  taskId: string,
  parentTaskId: string,
  rows: Map<number, StoredRow>,
  taskStore: TaskStoreType,
): void {
  // The parent rows follow their source. Sources come first in the
  // definitions, so theirs are complete by now.
  syncMappedInstances(parentTaskId, taskStore)

  const parentIds = taskStore.getInstanceIdsForTask(parentTaskId)
  if (rows.size === 0 || parentIds.length === 0) return

  const parentIdOf = new Map<string, string>()
  for (const [index, row] of Array.from(rows).sort(([a], [b]) => a - b)) {
    const parentId = buildInstanceId(parentTaskId, row.parentIndex ?? index)
    // States saved before rows named their parent leave it out for every row, so
    // the owner can be unknown. Show an answer under the first parent row then,
    // rather than not at all. Empty rows without an owner are leftovers (#21).
    if (parentIds.includes(parentId)) parentIdOf.set(buildInstanceId(taskId, index), parentId)
    else if (row.isFilled) parentIdOf.set(buildInstanceId(taskId, index), parentIds[0])
  }

  // A default row stays only under a parent row that has no stored rows.
  const filledParentIds = new Set<string | null>(parentIdOf.values())
  for (const instance of taskStore.getInstancesForTask(taskId)) {
    const parentId = parentIdOf.get(instance.id)
    if (parentId ? parentId !== instance.parentInstanceId : filledParentIds.has(instance.parentInstanceId)) {
      taskStore.removeRepeatableTaskInstance(instance.id)
    }
  }
  for (const [instanceId, parentId] of parentIdOf) {
    if (!taskStore.getInstanceById(instanceId)) {
      taskStore.addRepeatableTaskInstance(taskId, parentId, parseInstanceId(instanceId).index)
    }
  }
  for (const parentId of parentIds) {
    if (taskStore.getInstanceIdsForTask(taskId, parentId).length === 0) {
      taskStore.addRepeatableTaskInstance(taskId, parentId)
    }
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

    const rows = collectRows(taskId, task, tasks, answers, groupedAnswers)

    if (task.parentId && tasks[task.parentId]?.repeatable) {
      rebuildNestedInstances(taskId, task.parentId, rows, taskStore)
      continue
    }

    for (const index of Array.from(rows.keys()).sort((a, b) => a - b)) {
      if (taskStore.getInstanceById(buildInstanceId(taskId, index))) continue
      taskStore.addRepeatableTaskInstance(taskId, task.parentId || undefined, index)
    }

    // Remove default instance (index 0) if it has no answers but other indices do.
    // This happens when a user deleted the first repeatable group.
    if (rows.size > 0 && !rows.has(0)) {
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
