import { onUnmounted, shallowRef, watch, type Ref } from 'vue'
import {
  getPlainTextWithoutDefinitions,
  parseInstanceId,
  STEP_HEADING_ID,
  taskIsOfTaskType,
  useAnswerStore,
  useTaskStore,
} from '@overheid-assessment/core'
import { useLeftAnswers } from '../documents/leftAnswers'

/** What somebody does in the form gives the focus a place by itself. That comes first. */
const WAIT_MS = 100

export const HIDDEN = 'De vraag waarin je bezig was, wordt niet meer getoond, omdat iemand anders een antwoord heeft gewijzigd.'

interface Row {
  id: string
  name: string
}

/** The id of a label and of a legend: what it is, the task, the instance. */
const instanceOf = (name?: Element | null): string | undefined => name?.id.split('-')[2]

/** The question that something is in the field of. */
function questionAround(element: Element): string | undefined {
  let label = element.closest('.field-group')?.previousElementSibling
  while (label && !label.matches('.form-field__label')) label = label.previousElementSibling
  return instanceOf(label?.querySelector('label'))
}

export interface LostFocusOptions {
  /** What has the questions in it. */
  containerRef: Ref<HTMLElement | null>
  /** Whether others can take a question away. */
  isShared: () => boolean
  /** Whether the form is only there to read. That takes things away as well. */
  isReadonly: () => boolean
}

/**
 * Finds a place for the focus when a colleague takes away what somebody is
 * in: the group around it, or the step. Without one the focus is on the page,
 * and whoever uses a keyboard starts at the top again. It also says what
 * happened, beside what the list of answers has to say.
 */
export function useLostFocus({ containerRef, isShared, isReadonly }: LostFocusOptions) {
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()
  const { happened } = useLeftAnswers()
  let last: { element: Element; around: Element[]; rows: Row[]; isExplained: boolean } | null = null
  let timer: ReturnType<typeof setTimeout> | undefined

  const question = shallowRef<string>()
  const isAnswered = () => question.value !== undefined && String(answerStore.getAnswer(question.value) ?? '').trim() !== ''
  /** Whether that question had an answer, for as long as it was on the page. */
  let hadAnswer = false

  /** The rows that a question or a group is in, the outer one first. */
  function rowsAround(id?: string | null): Row[] {
    const rows: Row[] = []
    while (id) {
      const instance = taskStore.getInstanceById(id)
      if (!instance) break
      const { repeatable, item_name, task } = taskStore.taskById(instance.taskId)
      if (repeatable) rows.unshift({ id, name: item_name || getPlainTextWithoutDefinitions(task).trim().toLowerCase() })
      id = instance.parentInstanceId
    }
    return rows
  }

  function onFocusIn({ target }: FocusEvent): void {
    const element = target as Element
    const around: Element[] = []
    for (let group = element.closest('fieldset'); group; group = group.parentElement!.closest('fieldset')) around.push(group)
    question.value = questionAround(element)
    hadAnswer = isAnswered()
    last = {
      element,
      around,
      rows: rowsAround(question.value ?? instanceOf(around[0]?.querySelector(':scope > legend'))),
      // A button can go without its question, such as one to add a row.
      isExplained: element.matches('button, nldd-button, nldd-icon-button'),
    }
  }

  function onFocusOut(): void {
    const left = last
    // Some browsers send this in the middle of a removal.
    queueMicrotask(() => {
      // In another window the focus is still here.
      if (last === left && left?.element.isConnected && document.hasFocus()) last = null
    })
  }

  function restore(): void {
    if (document.activeElement !== document.body) return
    const { around, rows, isExplained } = last!
    // The focus that comes next is in another place.
    const inHistory = hadAnswer ? whatStood(question.value!) : null
    last = null
    const legend = around.find((group) => group.isConnected)?.querySelector<HTMLElement>(':scope > legend')
    ;(legend ?? document.getElementById(STEP_HEADING_ID))?.focus()
    if (isExplained) return
    const removed = rows.find(({ id }) => !taskStore.getInstanceById(id))
    happened.value = {
      text: removed ? `Iemand anders heeft een ${removed.name} verwijderd waarin je bezig was.` : HIDDEN,
      inHistory,
    }
  }

  // An answer that goes with its question goes in the same render. One that was cleared did not.
  watch(isAnswered, (now) => { if (last?.element.isConnected) hadAnswer = now }, { flush: 'post' })

  function whatStood(id: string): string {
    const task = taskStore.taskById(parseInstanceId(id).taskId)
    const isText = taskIsOfTaskType(task, 'open_text') || taskIsOfTaskType(task, 'text_input')
    return isText ? 'De tekst staat nog in de versiegeschiedenis.' : 'Het antwoord staat nog in de versiegeschiedenis.'
  }

  const observer = new MutationObserver(() => {
    if (!isShared() || last === null || last.element.isConnected) return
    // The rights can be back by the time that the focus gets its place.
    last.isExplained ||= isReadonly()
    clearTimeout(timer)
    timer = setTimeout(restore, WAIT_MS)
  })

  function stop(container: HTMLElement | null | undefined): void {
    observer.disconnect()
    clearTimeout(timer)
    last = null
    happened.value = null
    container?.removeEventListener('focusin', onFocusIn)
    container?.removeEventListener('focusout', onFocusOut)
  }

  watch(containerRef, (container, before) => {
    stop(before)
    if (!container) return
    container.addEventListener('focusin', onFocusIn)
    container.addEventListener('focusout', onFocusOut)
    observer.observe(container, { childList: true, subtree: true })
  }, { immediate: true, flush: 'post' })
  onUnmounted(() => stop(containerRef.value))
}
