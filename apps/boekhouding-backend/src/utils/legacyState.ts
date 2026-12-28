type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Before the v2 format a state held its answers under the name of the form,
// its completed sections in `taskState` and the open form in its metadata. A
// row that was not saved since still has that shape. Gives such a state in the
// shape of today, and leaves the state it was given as it is.
export function unwrapLegacyState(state: unknown): unknown {
  if (!isObject(state)) return state
  const current: JsonObject = { ...state }
  let metadata = isObject(current.metadata) ? { ...current.metadata } : null

  const answers = current.answers
  if (isObject(answers) && (answers.dpia || answers.prescan)) {
    current.answers = answers.dpia || answers.prescan
  }

  if (current.taskState) {
    const [namespace, tasks] = Object.entries(current.taskState)[0] ?? []
    if (namespace) {
      const completed = (tasks as { completedRootTaskIds?: unknown } | null)?.completedRootTaskIds
      metadata = { ...metadata, completedTasks: completed || [] }
    }
    delete current.taskState
  }

  if (metadata) {
    delete metadata.activeNamespace
    current.metadata = metadata
  }
  return current
}
