import { inject, reactive, toRaw } from 'vue'
import { HOST_WRITES_KEY } from '../injectionKeys'
import { useTaskStore, type TaskInstance } from '../stores/tasks'
import { buildInstanceId } from '../utils/instanceId'

// The rows that still wait for their number, per open form. Not per component:
// the step with the button can close and open again before the answer.
const waitingRows = new WeakMap<Record<string, TaskInstance>, Set<string>>()

function waitingIn(instances: Record<string, TaskInstance>): Set<string> {
  const form = toRaw(instances)
  const waiting = waitingRows.get(form) ?? reactive(new Set<string>())
  waitingRows.set(form, waiting)
  return waiting
}

const rowKey = (taskId: string, parentInstanceId?: string) => `${taskId} in ${parentInstanceId}`

/** Adds rows to repeatable questions, at once or when a host has given the number. */
export function useAddRow() {
  const taskStore = useTaskStore()
  const { requestRow } = inject(HOST_WRITES_KEY, {})

  function addRow(taskId: string, parentInstanceId?: string): Promise<void> | void {
    if (requestRow) return addNumberedRow(requestRow, taskId, parentInstanceId)
    taskStore.addRepeatableTaskInstance(taskId, parentInstanceId)
  }

  async function addNumberedRow(
    request: NonNullable<typeof requestRow>, taskId: string, parentInstanceId?: string,
  ): Promise<void> {
    const instances = taskStore.taskInstances[taskStore.activeNamespace]
    const waiting = waitingIn(instances)
    const key = rowKey(taskId, parentInstanceId)
    if (waiting.has(key)) return
    waiting.add(key)
    let index: number | null = null
    try {
      index = await request(taskId, parentInstanceId)
    } catch (error) {
      console.error(`Failed to get the number of a new row for ${taskId}:`, error)
    } finally {
      waiting.delete(key)
    }
    if (index === null) return

    // Meanwhile another form can have opened, the row can have come in with a
    // colleague's changes, and the row around it can have been removed.
    const isSameForm = taskStore.taskInstances[taskStore.activeNamespace] === instances
    const isThere = buildInstanceId(taskId, index) in instances
    const hasParent = !parentInstanceId || parentInstanceId in instances
    if (isSameForm && !isThere && hasParent) taskStore.addRepeatableTaskInstance(taskId, parentInstanceId, index)
  }

  const isWaitingForRow = (taskId: string, parentInstanceId: string) =>
    waitingIn(taskStore.taskInstances[taskStore.activeNamespace]).has(rowKey(taskId, parentInstanceId))

  return { addRow, isWaitingForRow }
}
