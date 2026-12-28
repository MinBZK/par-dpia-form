import { buildInstanceId, parseInstanceId, type TaskStoreType, type FlatTask } from '../stores/tasks'
import type { AnswerStoreType, AnswerValue } from '../stores/answers'
import { normalizeValue, shouldShowTask } from './dependency'
import { getPlainTextWithoutDefinitions } from './stripHtml'

export type ImpactReason = 'sync_cascade' | 'conditional_hidden'

export interface ImpactedAnswer {
  /** Full instance id, e.g. "6.1.1.1[2]" */
  instanceId: string
  /** Task id without index, e.g. "6.1.1.1" */
  taskId: string
  /** Current stored answer value (never null — only entries with a value are reported). */
  value: AnswerValue
  /** Why this answer is impacted. */
  reason: ImpactReason
}

export interface ImpactSummary {
  total: number
  /** Breakdown per root section (e.g. "6") for dialog display. */
  bySection: Array<{
    sectionId: string
    /** Heading as shown, e.g. "Sectie 6. Betrokken partijen" or "Deel 1 – Waarom?" */
    sectionLabel: string
    count: number
    fieldNames: string[]
  }>
}

export function hasValue(value: AnswerValue | null | undefined): boolean {
  if (value == null) return false
  if (typeof value === 'string') return value !== ''
  if (Array.isArray(value)) return value.length > 0
  return true
}

function sectionLabel(sectionId: string, taskStore: TaskStoreType): string {
  try {
    const task = taskStore.taskById(sectionId)
    const name = getPlainTextWithoutDefinitions(task.task)
    return task.is_official_id === false ? name : `Sectie ${sectionId}. ${name}`
  } catch {
    return `Sectie ${sectionId}`
  }
}

function fieldName(taskId: string, taskStore: TaskStoreType): string {
  try {
    const task = taskStore.taskById(taskId)
    return getPlainTextWithoutDefinitions(task.task)
  } catch {
    return taskId
  }
}

/**
 * Summarise impacted answers grouped per root section, for warning dialogs.
 */
export function summariseImpact(
  items: ImpactedAnswer[],
  taskStore: TaskStoreType,
): ImpactSummary {
  const grouped = new Map<string, { label: string; fields: string[] }>()
  for (const item of items) {
    const section = taskStore.getRootTaskId(item.taskId)
    const entry = grouped.get(section) ?? {
      label: sectionLabel(section, taskStore),
      fields: [],
    }
    entry.fields.push(fieldName(item.taskId, taskStore))
    grouped.set(section, entry)
  }
  return {
    total: items.length,
    bySection: Array.from(grouped, ([sectionId, { label, fields }]) => ({
      sectionId,
      sectionLabel: label,
      count: fields.length,
      fieldNames: Array.from(new Set(fields)).sort(),
    })).sort((a, b) => Number(a.sectionId) - Number(b.sectionId)),
  }
}

function collectDescendantInstances(
  instanceId: string,
  taskStore: TaskStoreType,
): string[] {
  const result: string[] = [instanceId]
  const instance = taskStore.getInstanceById(instanceId)
  if (!instance) return result
  for (const childId of instance.childInstanceIds) {
    result.push(...collectDescendantInstances(childId, taskStore))
  }
  return result
}

/**
 * Every instance that goes when `instanceId` is deleted: the instance itself,
 * its descendants, and the sync_instances targets that map to one of those by
 * the same _index. Recursive, because cascades can chain (3.1 → 6.1 → 7.1).
 */
export function collectDeletedInstances(
  instanceId: string,
  taskStore: TaskStoreType,
): string[] {
  const targets = Object.values(taskStore.flatTasks[taskStore.activeNamespace]).flatMap((task) => {
    // A plain field stays when its source goes: only rows follow their source.
    const sourceId = task.dependencies?.find((d) => d.type === 'instance_mapping')?.source?.id
    return task.repeatable && sourceId ? [{ taskId: task.id, sourceId }] : []
  })

  const queue: string[] = [instanceId]
  const deleted = new Set<string>()
  while (queue.length > 0) {
    for (const id of collectDescendantInstances(queue.shift()!, taskStore)) {
      if (deleted.has(id)) continue
      deleted.add(id)

      const { taskId, index } = parseInstanceId(id)
      for (const target of targets) {
        if (target.sourceId !== taskId) continue
        const targetInstance = taskStore.getInstanceById(buildInstanceId(target.taskId, index))
        if (targetInstance) queue.push(targetInstance.id)
      }
    }
  }
  return Array.from(deleted)
}

/** Find the answers that will be lost when `instanceId` is deleted. */
export function findImpactedByDelete(
  instanceId: string,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
): ImpactedAnswer[] {
  if (parseInstanceId(instanceId).index === undefined) return []

  const answers = answerStore.answers[taskStore.activeNamespace] || {}
  return collectDeletedInstances(instanceId, taskStore).flatMap((id) => {
    const value = answers[id]?.value
    if (!hasValue(value)) return []
    return [{ instanceId: id, taskId: parseInstanceId(id).taskId, value, reason: 'sync_cascade' as const }]
  })
}

/**
 * Find currently-visible answers that would become hidden if `conditionInstanceId`
 * had the hypothetical value `nextValue` instead of its current value.
 *
 * Walks every task with a conditional dependency whose condition id matches
 * the changed field's taskId, and checks storedConditionsHold against a cloned
 * answerStore-view where the change has been applied.
 */
export function findImpactedByConditionalChange(
  conditionInstanceId: string,
  nextValue: AnswerValue,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
): ImpactedAnswer[] {
  const ns = taskStore.activeNamespace
  const flatTasks = taskStore.flatTasks[ns]
  const answers = answerStore.answers[ns] || {}
  const parsed = parseInstanceId(conditionInstanceId)
  const conditionTaskId = parsed.taskId

  const dependentTasks: FlatTask[] = Object.values(flatTasks).filter((t) =>
    t.dependencies?.some(
      (d) => d.type === 'conditional' && d.condition?.id === conditionTaskId,
    ),
  )
  if (dependentTasks.length === 0) return []

  const originalValue = answerStore.getAnswer(conditionInstanceId)
  if (originalValue === nextValue) return []

  const impacted: ImpactedAnswer[] = []
  for (const task of dependentTasks) {
    const instances = taskStore.getInstancesForTask(task.id)
    for (const instance of instances) {
      const instanceParsed = parseInstanceId(instance.id)
      if (
        parsed.index !== undefined &&
        instanceParsed.index !== undefined &&
        instanceParsed.index !== parsed.index
      ) continue

      const answer = answers[instance.id]
      if (!hasValue(answer?.value)) continue

      if (wouldBeHiddenUnder(task, instance.id, conditionInstanceId, nextValue, taskStore, answerStore)) {
        impacted.push({
          instanceId: instance.id,
          taskId: task.id,
          value: answer.value,
          reason: 'conditional_hidden',
        })
      }
    }
  }
  return impacted
}

/**
 * Reimplementation of `storedConditionsHold` that uses an
 * overridden value for a specific condition instance. Avoids mutating the
 * shared answer store (and triggering Vue reactivity) during what's really
 * a read-only "what if" computation.
 */
function wouldBeHiddenUnder(
  task: FlatTask,
  instanceId: string,
  overrideInstanceId: string,
  overrideValue: AnswerValue,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
): boolean {
  /* istanbul ignore if @preserve -- defensive: wouldBeHiddenUnder is only ever called from findImpactedByConditionalChange with a task whose dependencies array already matched the conditional filter, so task.dependencies is never falsy here */
  if (!task.dependencies) return false
  for (const dep of task.dependencies) {
    if (dep.type !== 'conditional' || !dep.condition) continue

    const { id: conditionTaskId, operator, value } = dep.condition
    if (value === null || value === undefined) continue

    const relatedInstance = taskStore.findRelatedInstance(conditionTaskId, instanceId)
    if (!relatedInstance) continue

    const rawValue =
      relatedInstance.id === overrideInstanceId
        ? overrideValue
        : answerStore.getAnswer(relatedInstance.id)

    const normalized =
      typeof rawValue === 'string' ? normalizeValue(rawValue) : rawValue

    let conditionMet = false
    if (operator === 'equals') conditionMet = normalized === value
    else if (operator === 'any') conditionMet = true
    else if (operator === 'contains') {
      conditionMet = Array.isArray(normalized)
        ? normalized.includes(value as string)
        : normalized === value
    }

    if (dep.action === 'show' && !conditionMet) return true
  }
  return false
}

/**
 * Filter an answer record to those that are currently visible according to
 * shouldShowTask. Used by the JSON exporter to match the PDF/Markdown filter
 * semantics — hidden answers must never leak through a shareable export.
 */
export function filterVisibleAnswers<T>(
  answers: Record<string, T>,
  taskStore: TaskStoreType,
  answerStore: AnswerStoreType,
): Record<string, T> {
  const ns = taskStore.activeNamespace
  const tasks = taskStore.flatTasks[ns] ?? {}
  const result: Record<string, T> = {}
  for (const [instanceId, value] of Object.entries(answers)) {
    const { taskId } = parseInstanceId(instanceId)
    // If the task isn't registered (e.g. stale answers from a schema change),
    // keep the answer — dropping it silently would be data-loss on export.
    if (!tasks[taskId]) {
      result[instanceId] = value
      continue
    }
    if (shouldShowTask(taskId, instanceId, taskStore, answerStore)) {
      result[instanceId] = value
    }
  }
  return result
}
