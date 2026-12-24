import { ref } from 'vue'
import { useAnswerStore, type AnswerValue } from '../stores/answers'
import { parseInstanceId, useTaskStore, type FlatTask } from '../stores/tasks'
import { findConditionInstance, shownWith } from '../utils/dependency'
import { hasValue, summariseImpact, type ImpactSummary } from '../utils/impactedAnswers'

/**
 * Stores an answer that the user gives in this form, and takes the answers that
 * it hides out of the store, so the save removes them. Only the version history
 * still has them: choosing the old value again shows the questions empty.
 *
 * Where that takes out something filled in, nothing is stored yet: `pendingChoice`
 * waits until the user confirms or cancels, and `impact` says what would go.
 *
 * Every other write (a load, a merge with a colleague, a prefill, a restore)
 * goes to the store directly and so never takes out anything.
 */
export function useConditionalHideReconcile() {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()
  const pendingChoice = ref<{
    instanceId: string
    value: AnswerValue
    seen: string
  } | null>(null)
  // Stays after the choice, so the dialog can close with its text in place.
  const impact = ref<ImpactSummary | null>(null)

  /** Returns false when nothing is stored. `agreed` is what the user saw when they confirmed. */
  function answerQuestion(instanceId: string, value: AnswerValue, agreed?: string): boolean {
    const ns = taskStore.activeNamespace
    const tasks = taskStore.flatTasks[ns]
    const instances = taskStore.taskInstances[ns]
    const answers = answerStore.answers[ns]
    const { taskId } = parseInstanceId(instanceId)

    const hasConditionOnThis = (task: FlatTask) =>
      task.dependencies?.some(({ type, condition }) => type === 'conditional' && condition?.id === taskId)
    if (!Object.values(tasks).some(hasConditionOnThis)) {
      answerStore.setAnswer(instanceId, value)
      return true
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

    // Worked out on a copy, because the user may still say no.
    const shownBefore = shownWith(answers, taskStore)
    const isShown = shownWith({ ...answers, [instanceId]: { value, lastEditedAt: '' } }, taskStore)
    const hidden = Object.keys(answers).filter(id => !isShown(id) && (shownBefore(id) || isBehindThis(id)))

    // Sorted, because a merge can put the same answers in another order.
    const lost = hidden.filter(id => hasValue(answers[id].value)).sort()
    const seen = JSON.stringify([
      // A deleted row leaves its index to the next new row. The group id is its own.
      instances[instanceId]?.groupId,
      [instanceId, ...lost].map(id => [id, answers[id]?.value, answers[id]?.lastEditedAt]),
    ])
    if (agreed === undefined && lost.length > 0) {
      pendingChoice.value = { instanceId, value, seen }
      impact.value = summariseImpact(lost.map(id => ({ taskId: parseInstanceId(id).taskId })), taskStore)
      return false
    }
    // A merge came in behind the dialog. The save would not see a conflict any
    // more, so storing the choice would overwrite what a colleague did.
    if (agreed !== undefined && agreed !== seen) return false

    answerStore.setAnswer(instanceId, value)
    for (const id of hidden) answerStore.removeAnswer(id)
    return true
  }

  function confirmChoice(): void {
    // A second click while the dialog closes.
    if (!pendingChoice.value) return
    const { instanceId, value, seen } = pendingChoice.value
    pendingChoice.value = null
    answerQuestion(instanceId, value, seen)
  }

  function cancelChoice(): void {
    pendingChoice.value = null
  }

  return { answerQuestion, pendingChoice, impact, confirmChoice, cancelChoice }
}
