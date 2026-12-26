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
 */
export function useConditionalHideReconcile() {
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
    const shownBefore = shownWith({ ...answers }, taskStore)
    for (const [id, { groupId, by }] of removed) {
      const cause = answers[by] ?? removed.get(by)?.answer
      const isOurs = cause?.lastEditedAt === answeredAt.get(by) && instances[id]?.groupId === groupId
      if (!isOurs || id in answers || shownBefore(id)) removed.delete(id)
    }

    answerStore.setAnswer(instanceId, value)
    answeredAt.set(instanceId, answers[instanceId].lastEditedAt)

    // Again until nothing changes: an answer that is back can show the next question.
    let isShown: (id: string) => boolean
    let restored: boolean
    do {
      restored = false
      isShown = shownWith({ ...answers }, taskStore)
      for (const [id, { answer }] of removed) {
        if (!isShown(id)) continue
        answers[id] = answer
        removed.delete(id)
        restored = true
      }
    } while (restored)

    for (const id of Object.keys(answers)) {
      if (isShown(id) || !(shownBefore(id) || isBehindThis(id))) continue
      removed.set(id, { answer: answers[id], groupId: instances[id].groupId, by: instanceId })
      answerStore.removeAnswer(id)
    }
  }

  return { answerQuestion }
}
