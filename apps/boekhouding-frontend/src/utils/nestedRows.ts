import { getMappedGroupId, parseInstanceId, type FlatTask } from '@overheid-assessment/core'

// A row of a repeatable inside a repeatable, such as a party (6.1.1) of a
// processing (6.1), names its parent row, unless both have the same index. The
// editor puts a row whose parent it cannot find under the first parent, so a
// restore has to say where the row was.

type Row = Record<string, unknown> & { _index: number }
type Answers = Record<string, unknown>
type Tasks = Record<string, FlatTask>
export type RemovedRow = { key: string; fields: unknown }

function rowsOf(answers: Answers, groupId: string): Row[] {
  const rows = answers[groupId]
  return Array.isArray(rows) ? rows : []
}

function parentGroup(taskId: string, tasks: Tasks): string | null {
  const task = tasks[taskId]
  return task?.repeatable && task.parentId && tasks[task.parentId]?.repeatable ? task.parentId : null
}

// The group that decides which rows there are: 5.1 has a row for every row of 3.1.
function sourceGroup(groupId: string, tasks: Tasks): string {
  return getMappedGroupId(tasks[groupId], tasks) ?? groupId
}

// Without an array there is one row, 0.
function hasRow(answers: Answers, groupId: string, index: number): boolean {
  const rows = rowsOf(answers, groupId)
  return rows.length === 0 ? index === 0 : rows.some((row) => row._index === index)
}

function linkOf(row: Row | undefined, parentId: string): number | undefined {
  const link = row?.[parentId]
  return typeof link === 'number' ? link : undefined
}

/** The nested groups that get a row back with these tasks, which had none in the state. */
export function groupsWithoutRow(answers: Answers, tasks: Tasks, taskIds: string[], index: number): string[] {
  return taskIds.filter((groupId) => {
    const parentId = parentGroup(groupId, tasks)
    if (!parentId) return false
    // The answer of a question that is a row by itself is in the row above.
    return !rowsOf(answers, groupId).some((row) => row._index === index)
      && !rowsOf(answers, parentId).some((row) => row._index === index && groupId in row)
  })
}

/**
 * Put a restored row back under the parent it had in the version it comes from:
 * `removed` are the rows that went in that version. `loadShown` gives its state,
 * and is only called when those rows do not tell: the server can refuse it.
 *
 * Returns false when that parent is gone. A row from before rows named their
 * parent can have an unknown one, and is left for the editor to place.
 */
export async function linkRestoredRow(
  answers: Answers,
  tasks: Tasks,
  groupId: string,
  index: number,
  removed: RemovedRow[],
  loadShown: () => Promise<Answers>,
): Promise<boolean> {
  const parentId = parentGroup(groupId, tasks)!
  const source = sourceGroup(parentId, tasks)
  const removedRow = removed.find(({ key }) => key === `${groupId}[${index}]`)

  let parentIndex = linkOf(removedRow?.fields as Row | undefined, parentId)
  // A row that names no parent has the index of its parent.
  const parentIsKnown = hasRow(answers, source, index) || removed.some(({ key }) => key === `${source}[${index}]`)
  if (parentIndex === undefined && removedRow && parentIsKnown) parentIndex = index
  if (parentIndex === undefined) {
    const shown = await loadShown()
    const row = rowsOf(shown, groupId).find((el) => el._index === index)
    parentIndex = linkOf(row, parentId) ?? (parentIsKnown || hasRow(shown, source, index) ? index : undefined)
  }
  if (parentIndex === undefined) return true
  if (!hasRow(answers, source, parentIndex)) return false

  const rows = rowsOf(answers, groupId)
  let restored = rows.find((el) => el._index === index)
  if (!restored) {
    restored = { _index: index }
    answers[groupId] = [...rows, restored].sort((a, b) => a._index - b._index)
  }
  if (parentIndex === index) delete restored[parentId]
  else restored[parentId] = parentIndex
  return true
}

/** The nested groups whose rows lie under a row of this group, each with its parent group. */
export function groupsUnder(tasks: Tasks, groupId: string): { nestedId: string; parentId: string }[] {
  // The rows of a group that follows another do not go by themselves.
  if (!tasks[groupId] || sourceGroup(groupId, tasks) !== groupId) return []
  return Object.keys(tasks).flatMap((nestedId) => {
    const parentId = parentGroup(nestedId, tasks)
    return parentId && sourceGroup(parentId, tasks) === groupId ? [{ nestedId, parentId }] : []
  })
}

/** Take the rows out that lie under a row that goes, as deleting it in the editor does. */
export function dropRowsUnder(answers: Answers, tasks: Tasks, groupId: string, index: number): void {
  for (const { nestedId, parentId } of groupsUnder(tasks, groupId)) {
    const rows = rowsOf(answers, nestedId)
    const gone = new Set(rows.filter((row) => (linkOf(row, parentId) ?? row._index) === index).map((row) => row._index))
    // A row with the index of its parent need not be there.
    if (!rows.some((row) => row._index === index)) gone.add(index)

    const kept = rows.filter((row) => !gone.has(row._index))
    if (kept.length > 0) answers[nestedId] = kept
    else delete answers[nestedId]
    for (const row of rowsOf(answers, parentId)) {
      if (gone.has(row._index)) delete row[nestedId]
    }
    for (const key of Object.keys(answers)) {
      const { taskId, index: at } = parseInstanceId(key)
      if (at !== undefined && gone.has(at) && (taskId === nestedId || tasks[taskId]?.parentId === nestedId)) delete answers[key]
    }
    // Interests (7.1) follow the parties, which follow the processings.
    for (const at of gone) dropRowsUnder(answers, tasks, nestedId, at)
  }
}
