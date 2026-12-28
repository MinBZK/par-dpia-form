import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { createApp } from 'vue'
import {
  applyStateToStores,
  parseInstanceId,
  rebuildRepeatableInstances,
  useAnswerStore,
  useSchemaStore,
  useTaskDependencies,
  useTaskStore,
  type AssessmentState,
  type FlatTask,
  type FormType,
} from '@overheid-assessment/core'

/** A row in another row that the form needs, and that has no number yet. */
export interface MissingRow {
  group: string
  /** The number of the row that it goes in. */
  parent: number
}

export interface FormRows {
  /** Per repeatable question its rows in order, each with the instance that it is in. */
  groups: Map<string, Map<string, string | null>>
  missing: MissingRow[]
  /** Whether an answer stands under a loose key of a row that is not there itself. Only an old state has that. */
  hasLooseAnswers: boolean
  tasks: Record<string, FlatTask>
}

/** Work with other stores, and leave those of the page the ones that everybody gets. */
function withOtherStores<Result>(work: () => Result): Result {
  const active = getActivePinia()
  try {
    return work()
  } finally {
    setActivePinia(active)
  }
}

/** The repeatable question around this one, for a row that is in another row. */
export function groupAround(tasks: Record<string, FlatTask>, { parentId }: FlatTask): FlatTask | undefined {
  const parent = tasks[parentId ?? '']
  return parent?.repeatable ? parent : undefined
}

/** The repeatable question that decides which rows this one has: one for each of its own, under the same number. */
export function groupFollowed(tasks: Record<string, FlatTask>, { dependencies }: FlatTask): FlatTask | undefined {
  const source = tasks[dependencies?.find(({ type }) => type === 'instance_mapping')?.source?.id ?? '']
  return source?.repeatable ? source : source && groupAround(tasks, source)
}

/**
 * Tells which rows a form shows for a state, by loading that state the way a
 * form does, in stores of its own. So both always agree.
 */
export function createRowReader(form: FormType): (state: AssessmentState) => FormRows {
  const { tasks: questions } = useSchemaStore().getSchema(form)!
  const app = createApp({})
  withOtherStores(() => app.use(createPinia()))

  function read(state: AssessmentState): FormRows {
    const taskStore = useTaskStore()
    const answerStore = useAnswerStore()
    const { syncInstances } = useTaskDependencies()
    taskStore.setActiveNamespace(form)
    answerStore.setActiveNamespace(form)
    taskStore.init(questions, true)
    answerStore.answers[form] = {}
    applyStateToStores({ metadata: state.metadata, answers: state.answers }, taskStore, answerStore)
    rebuildRepeatableInstances(taskStore, answerStore, state.answers)
    syncInstances.value()

    const tasks = taskStore.flatTasks[form]
    const repeatable = Object.values(tasks).filter((task) => task.repeatable)
    const answered = Object.keys(answerStore.answers[form]).map(parseInstanceId)
    const holdsRow = (group: FlatTask, index: number): boolean => {
      const rows = state.answers[group.id]
      return Array.isArray(rows) && rows.some(({ _index }) => _index === index)
    }
    const isStored = (group: FlatTask, index: number): boolean => {
      const isIn = (id: string) => id === group.id || (tasks[id]?.parentId === group.id && !tasks[id].repeatable)
      return holdsRow(group, index) || answered.some((answer) => answer.index === index && isIn(answer.taskId))
    }
    const hasLooseAnswers = Object.keys(state.answers).map(parseInstanceId).some(({ taskId, index }) => {
      const group = tasks[taskId] && groupAround(tasks, tasks[taskId])
      return group !== undefined && index !== undefined && index > 0 && !holdsRow(group, index)
    })

    // Where the number of the row around it is taken, a load makes one up for
    // the first row. That number is not free for everybody.
    const missing: MissingRow[] = []
    for (const group of repeatable) {
      if (groupAround(tasks, group) === undefined) continue
      for (const row of taskStore.getInstancesForTask(group.id)) {
        const index = parseInstanceId(row.id).index!
        const parent = parseInstanceId(row.parentInstanceId!).index!
        if (index === parent || isStored(group, index)) continue
        missing.push({ group: group.id, parent })
        taskStore.removeRepeatableTaskInstance(row.id)
        syncInstances.value()
      }
    }

    const rowsOf = ({ id }: FlatTask) =>
      new Map(taskStore.getInstancesForTask(id).map((row) => [row.id, row.parentInstanceId]))
    return { groups: new Map(repeatable.map((group) => [group.id, rowsOf(group)])), missing, hasLooseAnswers, tasks }
  }

  return (state) => withOtherStores(() => app.runWithContext(() => read(state)))
}
