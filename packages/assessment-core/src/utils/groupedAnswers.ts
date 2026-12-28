import { type Answer } from '../stores/answers'
import { type FlatTask, type TaskInstance, parseInstanceId, buildInstanceId } from '../stores/tasks'
import { type IndexedGroupElement, type GroupedAnswerValue } from '../models/assessmentState'

/**
 * Convert flat instance-keyed answers to grouped format for export/persistence.
 *
 * Flat keys like "2.1.1[0]", "2.1.2[0]", "2.1.1[2]" become:
 *   "2.1": [{ _index: 0, "2.1.1": answer, "2.1.2": answer }, { _index: 2, "2.1.1": answer }]
 *
 * Non-repeatable answers pass through unchanged.
 *
 * When taskInstances is provided, empty repeatable instances (with no answers)
 * are preserved as { _index: N } entries so they survive a save/load cycle.
 *
 * A row of a repeatable nested in a repeatable also records which parent row it
 * belongs to, unless both have the same index:
 *   "6.1.1": [{ _index: 0, ... }, { _index: 1, "6.1": 0, ... }]
 */
export function groupAnswers(
  flatAnswers: Record<string, Answer>,
  flatTasks: Record<string, FlatTask>,
  taskInstances?: Record<string, TaskInstance>,
): Record<string, GroupedAnswerValue> {
  // Find all repeatable parent task IDs and collect their children
  const repeatableParents = new Set<string>()
  const childToRepeatableParent = new Map<string, string>()

  for (const [taskId, task] of Object.entries(flatTasks)) {
    if (task.repeatable) {
      repeatableParents.add(taskId)
      for (const childId of task.childrenIds) {
        childToRepeatableParent.set(childId, taskId)
      }
    }
  }

  // Build grouped elements per repeatable parent
  // Map: parentId -> Map<index, IndexedGroupElement>
  const grouped = new Map<string, Map<number, IndexedGroupElement>>()

  const result: Record<string, GroupedAnswerValue> = {}

  for (const [instanceId, answer] of Object.entries(flatAnswers)) {
    const parsed = parseInstanceId(instanceId)

    if (parsed.index !== undefined && childToRepeatableParent.has(parsed.taskId)) {
      // This is a child of a repeatable parent with an index
      const parentId = childToRepeatableParent.get(parsed.taskId)!

      if (!grouped.has(parentId)) {
        grouped.set(parentId, new Map())
      }
      const parentMap = grouped.get(parentId)!

      if (!parentMap.has(parsed.index)) {
        parentMap.set(parsed.index, { _index: parsed.index })
      }
      parentMap.get(parsed.index)![parsed.taskId] = answer
    } else {
      // Non-repeatable answer — pass through
      result[instanceId] = answer
    }
  }

  // Include empty instances that exist in taskInstances but have no answers,
  // so they survive a save/load cycle.
  if (taskInstances) {
    for (const [taskId, task] of Object.entries(flatTasks)) {
      if (!task.repeatable) continue

      const parentTaskId = task.parentId && flatTasks[task.parentId]?.repeatable ? task.parentId : null
      const existingIndices = new Set<number>()
      const parentIndices = new Map<number, number>()
      for (const instance of Object.values(taskInstances)) {
        if (instance.taskId === taskId) {
          const { index } = parseInstanceId(instance.id)
          if (index === undefined) continue
          existingIndices.add(index)
          const parentIndex = parentTaskId && instance.parentInstanceId
            ? parseInstanceId(instance.parentInstanceId).index
            : undefined
          if (parentIndex !== undefined && parentIndex !== index) parentIndices.set(index, parentIndex)
        }
      }

      // init() recreates instance 0 for every repeatable, so an untouched default
      // is not worth an empty group in every assessment. A lone instance with any
      // other index does have to be written: without it, a load hands the user
      // back instance 0 and the mapping to whatever depends on it shifts.
      const onlyTheDefault =
        parentIndices.size === 0 &&
        (existingIndices.size === 0 || (existingIndices.size === 1 && existingIndices.has(0)))
      if (onlyTheDefault && !grouped.has(taskId)) continue

      if (!grouped.has(taskId)) {
        grouped.set(taskId, new Map())
      }
      const parentMap = grouped.get(taskId)!

      for (const index of existingIndices) {
        if (!parentMap.has(index)) {
          parentMap.set(index, { _index: index })
        }
      }
      for (const [index, parentIndex] of parentIndices) {
        parentMap.get(index)![parentTaskId!] = parentIndex
      }
    }
  }

  // Convert grouped maps to sorted arrays
  for (const [parentId, indexMap] of grouped) {
    const elements = Array.from(indexMap.values())
    elements.sort((a, b) => a._index - b._index)
    result[parentId] = elements
  }

  return result
}

/**
 * Convert grouped answers back to flat instance-keyed format for internal use.
 *
 * Grouped format:
 *   "2.1": [{ _index: 0, "2.1.1": answer, "2.1.2": answer }, { _index: 2, "2.1.1": answer }]
 * becomes:
 *   "2.1.1[0]": answer, "2.1.2[0]": answer, "2.1.1[2]": answer
 *
 * No task definitions needed — the structure is self-describing.
 *
 * A state can hold an answer of a row more than once: under a loose key and
 * inside its row, or in the rows of two groups. The row then counts before the
 * loose key and the nearest group before another, in whatever order the keys
 * come. The server reads a state the same way (answersById in the backend),
 * and its test/answersByIdConformance.test.ts holds the two together.
 */
export function flattenGroupedAnswers(
  grouped: Record<string, GroupedAnswerValue>,
): Record<string, Answer> {
  // No prototype, so a `__proto__` key lands as an ordinary property rather than
  // replacing this object's prototype. Every caller sanitizes the result today;
  // this keeps the function safe for one that does not.
  const result: Record<string, Answer> = Object.create(null)
  const groupOf = new Map<string, string>()

  for (const [key, value] of Object.entries(grouped)) {
    if (Array.isArray(value)) {
      // Grouped array — expand each element
      for (const element of value) {
        const index = element._index
        for (const [childKey, childValue] of Object.entries(element)) {
          // `_index` and the link to a parent row are numbers, not answers.
          if (typeof childValue === 'number') continue
          const id = buildInstanceId(childKey, index)
          const other = groupOf.get(id)
          if (other !== undefined && other !== key && outranks(other, key)) continue
          groupOf.set(id, key)
          result[id] = childValue as Answer
        }
      }
    } else if (isAnswer(value) && !groupOf.has(key)) {
      // Regular flat answer — pass through
      result[key] = value
    }
  }

  return result
}

// The longer key is the group nearest to the answer. At the same length the
// later key counts, which is the order the server hands the keys back in.
function outranks(group: string, other: string): boolean {
  return group.length > other.length || (group.length === other.length && group > other)
}

/** Type guard: check if a value is an Answer-like object (has 'value' property, is not an array). */
function isAnswer(value: unknown): value is Answer {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'value' in value
  )
}
