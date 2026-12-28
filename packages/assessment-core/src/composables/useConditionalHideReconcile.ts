import { watch } from 'vue'
import { type HostWrites } from '../injectionKeys'
import { useAnswerStore, type Answer, type AnswerValue } from '../stores/answers'
import { parseInstanceId, useTaskStore, type FlatTask } from '../stores/tasks'
import { findConditionInstance, shownWith } from '../utils/dependency'

/**
 * Stores an answer that the user gives in this form, and takes the answers that
 * it hides out of the store, so the save removes them. They stay in memory as
 * long as the form is open: choosing the old value again puts them back.
 *
 * Every other write (a load, a merge with a colleague, a prefill, a restore)
 * goes to the store directly and so never takes out or puts back anything.
 *
 * A host can take the putting back over. After `watchOtherWrites` that also
 * happens when such a write shows a question again.
 */
export function useConditionalHideReconcile(host?: HostWrites['hiddenAnswers']) {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()
  // A deleted row leaves its index to the next new row. The group id is its own.
  const removed = new Map<string, { answer: Answer; groupId: string; by: string }>()
  // When this user last answered a question that others depend on.
  const answeredAt = new Map<string, string>()

  function answerQuestion(instanceId: string, value: AnswerValue): void {
    const ns = taskStore.activeNamespace
    const tasks = taskStore.flatTasks[ns]
    const instances = taskStore.taskInstances[ns]
    const answers = answerStore.answers[ns]
    const { taskId } = parseInstanceId(instanceId)

    const hasConditionOnThis = (task: FlatTask) =>
      task.dependencies?.some(({ type, condition }) => type === 'conditional' && condition?.id === taskId)
    if (!Object.values(tasks).some(hasConditionOnThis)) {
      answerStore.setAnswer(instanceId, value)
      return
    }

    // The question itself or a group around it has its condition on this answer.
    const isBehindThis = (id: string) => {
      for (let instance = instances[id]; instance; instance = instances[instance.parentInstanceId!]) {
        if (
          hasConditionOnThis(tasks[instance.taskId]) &&
          findConditionInstance(taskId, instance.id, taskStore, ns)?.id === instanceId
        ) return true
      }
      return false
    }

    // Somebody else was here since when an answer is back in the store, when its
    // question is shown without one, or when the answer that hid it is no longer
    // the one given here. What they left is newer, also where that is nothing.
    // A host looks at what is there itself.
    const shownBefore = shownWith({ ...answers }, taskStore)
    for (const [id, { by }] of host ? [] : removed) {
      const cause = answers[by] ?? removed.get(by)?.answer
      const isOurs = cause?.lastEditedAt === answeredAt.get(by)
      if (!isOurs || id in answers || shownBefore(id)) removed.delete(id)
    }

    answerStore.setAnswer(instanceId, value)
    answeredAt.set(instanceId, answers[instanceId].lastEditedAt)

    const isShown = putBackWhatShows()

    for (const id of Object.keys(answers)) {
      if (isShown(id) || !(shownBefore(id) || isBehindThis(id))) continue
      removed.set(id, { answer: answers[id], groupId: instances[id].groupId, by: instanceId })
      answerStore.removeAnswer(id)
    }
  }

  // Returns what is shown once everything is back.
  function putBackWhatShows(): (id: string) => boolean {
    const instances = taskStore.taskInstances[taskStore.activeNamespace]
    const answers = answerStore.answers[taskStore.activeNamespace]
    // What a host puts back can come in the store later.
    const counted = { ...answers }

    // Again until nothing changes: an answer that is back can show the next question.
    let isShown: (id: string) => boolean
    let restored: boolean
    do {
      restored = false
      isShown = shownWith({ ...counted }, taskStore)
      for (const [id, { answer, groupId }] of removed) {
        if (!isShown(id)) continue
        removed.delete(id)
        if (instances[id]?.groupId !== groupId) continue
        if (host) host.putBack(id, answer)
        else answers[id] = answer
        if (!counted[id]?.value) counted[id] = answer
        restored = true
      }
    } while (restored)
    return isShown
  }

  /** For a host: follows the answers that show and hide questions, however they come in. */
  function watchOtherWrites(): void {
    if (!host) return

    const conditionAnswers = () => {
      const ns = taskStore.activeNamespace
      const answers = answerStore.answers[ns]
      const conditions = new Set(Object.values(taskStore.flatTasks[ns])
        .flatMap((task) => task.dependencies ?? [])
        .flatMap(({ type, condition }) => (type === 'conditional' && condition ? [condition.id] : [])))
      return Object.fromEntries(Object.values(taskStore.taskInstances[ns])
        .filter(({ id, taskId }) => conditions.has(taskId) && answers[id])
        // A copy, or an answer that is changed in place would be its own past.
        .map(({ id }) => [id, { ...answers[id] }]))
    }

    watch(conditionAnswers, (now, before) => {
      const wasShown = shownWith(before, taskStore)
      const isShown = putBackWhatShows()
      const hidden = new Set(Object.keys(answerStore.answers[taskStore.activeNamespace])
        .filter((id) => String(answerStore.getAnswer(id) ?? '') && wasShown(id) && !isShown(id)))

      // Of the answers that changed at once, one is always enough to hide a question.
      for (const by of Object.keys({ ...before, ...now })) {
        if (String(now[by]?.value) === String(before[by]?.value)) continue
        const isShownWithThis = shownWith({ ...before, [by]: now[by] }, taskStore)
        for (const id of hidden) {
          if (isShownWithThis(id)) continue
          hidden.delete(id)
          host.onHidden(id, by)
        }
      }
    })
  }

  return { answerQuestion, watchOtherWrites }
}
