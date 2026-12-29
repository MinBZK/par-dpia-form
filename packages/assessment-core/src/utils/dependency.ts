import { type FormType } from '../models/dpia'
import { type AnswerValue } from '../stores/answers'
import { type FlatTask, type TaskInstance, type TaskStoreType } from '../stores/tasks'
import { type AnswerStoreType } from '../stores/answers'

export function normalizeValue(value: string): string | boolean | null {
  if (value.toLowerCase() === 'true') {
    return true
  } else if (value.toLowerCase() === 'false') {
    return false
  } else if (value === 'null' || value === '') {
    return null
  }
  return value
}

export function hasInstanceMapping(task: FlatTask): boolean {
  return task.dependencies?.some((dep) => dep.type === 'instance_mapping') || false
}

/** The repeatable task that this repeatable task is nested in, if it is in one. */
export function getParentGroupId(task: FlatTask | undefined, tasks: Record<string, FlatTask>): string | undefined {
  const parent = tasks[task?.parentId ?? '']
  return task?.repeatable && parent?.repeatable ? parent.id : undefined
}

/** The repeatable task whose rows this task follows, if it follows one. */
export function getMappedGroupId(task: FlatTask, tasks: Record<string, FlatTask>): string | null | undefined {
  const sourceId = task.dependencies?.find((dep) => dep.type === 'instance_mapping')?.source?.id
  const source = tasks[sourceId ?? '']
  return source?.repeatable ? source.id : source?.parentId
}

/**
 * Whether the conditions on the task itself hold. `conditionAnswer` says what
 * the answer to a condition question counts as, undefined when it has no
 * instance for this row.
 */
function conditionsHold(
  task: FlatTask,
  conditionAnswer: (conditionTaskId: string) => AnswerValue | undefined,
): boolean {
  // If there are no dependencies or dependencies are void we should show task.
  if (!task.dependencies || task.dependencies.length === 0) {
    return true
  }

  for (const dependency of task.dependencies) {
    if (dependency.type == 'conditional') {
      // If the condition is void we should show task.
      if (!dependency.condition) {
        return true
      }

      const { id: conditionTaskId, operator, value } = dependency.condition
      const action = dependency.action
      if (value === null || value === undefined) {
        throw new Error(`Dependency on task ${conditionTaskId} with operator ${operator} cannot have void value`)
      }

      const conditionValue = conditionAnswer(conditionTaskId)
      if (conditionValue === undefined) {
        continue
      }

      // We need to parse the conditionValue if it is a string.
      let normalizedValue: AnswerValue | boolean = conditionValue
      if (typeof conditionValue === 'string') {
        normalizedValue = normalizeValue(conditionValue)
      }

      let conditionMet = false
      if (operator === 'equals') {
        conditionMet = normalizedValue === value
      } else if (operator === 'any') {
        conditionMet = true
      } else if (operator === 'contains') {
        if (!Array.isArray(normalizedValue)) {
          conditionMet = normalizedValue === value
        } else {
          conditionMet = normalizedValue.includes(value as string)
        }
      } else {
        // Add more operators if needed.
        throw new Error(`got an unsuported operator ${operator}`)
      }

      // If the action is 'show' and the condition is non-void and is not met,
      // we should not show task.
      if (action === 'show' && !conditionMet) {
        return false
      }
    }
  }

  // We exhausted all possibilities of to not show task, so we should show task.
  return true
}

/**
 * The one rule for what counts: a question is shown when its own conditions hold
 * and every group around it is shown. The answer to a question that is not shown
 * counts as no answer, so a condition on it does not hold either.
 * `namespace` is the form the question is in, the open form unless given.
 */
export function shouldShowTask(
  taskId: string,
  instanceId: string,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
  namespace: FormType = taskStore.activeNamespace,
): boolean {
  return isShown(taskId, instanceId, taskStore, answerStore, namespace, new Map())
}

/** Whether a question outside any row has instances, and none of them is shown. */
export function isHidden(task: FlatTask, taskStore: TaskStoreType, answerStore: AnswerStoreType): boolean {
  const instanceIds = taskStore.getInstanceIdsForTask(task.id)
  return instanceIds.length > 0 && !instanceIds.some(id => shouldShowTask(task.id, id, taskStore, answerStore))
}

function isShown(
  taskId: string,
  instanceId: string,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
  namespace: FormType,
  known: Map<string, boolean>,
): boolean {
  const task = taskStore.getTasksFromNamespace(namespace)[taskId]
  const instances = taskStore.getTaskInstancesFromNamespace(namespace)
  const instance = instances[instanceId]
  if (!instance) return true

  const knownResult = known.get(instanceId)
  if (knownResult !== undefined) return knownResult
  // Conditions that point back at this question find it shown, so a cycle ends.
  known.set(instanceId, true)

  const isInstanceShown = (other: TaskInstance) =>
    isShown(other.taskId, other.id, taskStore, answerStore, namespace, known)

  const ownConditionsHold = conditionsHold(task, (conditionTaskId) => {
    // Outside a repeatable the instance id is the task id. Such a question holds
    // for every row, while findRelatedInstance only looks within one row.
    const relatedInstance =
      instances[conditionTaskId] ??
      taskStore.findRelatedInstance(conditionTaskId, instanceId, namespace)
    if (!relatedInstance) return undefined
    return isInstanceShown(relatedInstance)
      ? answerStore.getAnswerFromNamespace(namespace, relatedInstance.id)
      : null
  })
  const parent = instance.parentInstanceId && instances[instance.parentInstanceId]
  const shown = ownConditionsHold && (!parent || isInstanceShown(parent))
  known.set(instanceId, shown)
  return shown
}

/**
 * Whether the task's own conditions hold on the stored answers, shown or not.
 * Not a rule for what is shown: it decides when an answer that left the store
 * goes back in, and waiting for the questions around it would lose the answer.
 */
export function storedConditionsHold(
  taskId: string,
  instanceId: string,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
): boolean {
  return conditionsHold(taskStore.taskById(taskId), (conditionTaskId) => {
    const relatedInstance = taskStore.findRelatedInstance(conditionTaskId, instanceId)
    return relatedInstance ? answerStore.getAnswer(relatedInstance.id) : undefined
  })
}
