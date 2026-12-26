import { buildInstanceId, parseInstanceId, type TaskStoreType, type FlatTask } from '../stores/tasks'
import type { AnswerStoreType, AnswerValue } from '../stores/answers'
import { shouldShowTask } from './dependency'
import { getPlainTextWithoutDefinitions } from './stripHtml'

export type ImpactReason = 'sync_cascade'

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

function rootSectionOf(taskId: string): string {
  return taskId.split('.')[0]
}

function sectionLabel(sectionId: string, taskStore: TaskStoreType): string {
  try {
    const task = taskStore.taskById(sectionId)
    return getPlainTextWithoutDefinitions(task.task)
  } catch {
    return sectionId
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
    const section = rootSectionOf(item.taskId)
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
