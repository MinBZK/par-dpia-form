import { parseInstanceId, type TaskInstance, type TaskStoreType } from '../stores/tasks'

function byIndex(instances: TaskInstance[]): Map<number, TaskInstance> {
  return new Map(instances.flatMap((instance) => {
    const { index } = parseInstanceId(instance.id)
    return index === undefined ? [] : [[index, instance] as const]
  }))
}

/**
 * Give a task with an instance_mapping dependency one instance per instance of
 * its source. Matched on the shared _index: mappedFromInstanceId is not
 * persisted, so it can't survive a reload. With `linkOnly` the rows stay as they
 * are, and those that are there learn what they follow.
 */
export function syncMappedInstances(taskId: string, taskStore: TaskStoreType, linkOnly = false): void {
  const task = taskStore.taskById(taskId)

  for (const dep of task.dependencies ?? []) {
    if (dep.type !== 'instance_mapping' || !dep.source?.id) continue

    const sourceByIndex = byIndex(taskStore.getInstancesForTask(dep.source.id))
    const targetByIndex = byIndex(taskStore.getInstancesForTask(taskId))

    for (const index of new Set([...sourceByIndex.keys(), ...targetByIndex.keys()])) {
      const source = sourceByIndex.get(index)
      const target = targetByIndex.get(index)

      if (source && target) {
        taskStore.setInstanceMappingSource(target.id, source.id)
      } else if (linkOnly) {
        continue
      } else if (source) {
        const newId = taskStore.addRepeatableTaskInstance(taskId, task.parentId || undefined, index)
        if (newId) taskStore.setInstanceMappingSource(newId, source.id)
      } else if (task.repeatable) {
        // A plain field comes and goes with the row it is in, not with its source.
        taskStore.removeRepeatableTaskInstance(target!.id)
      }
    }
  }
}
