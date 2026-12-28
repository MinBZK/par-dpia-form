import { onUnmounted, watch, type Ref } from 'vue'
import { useNotification } from '@overheid-assessment/core'
import '@nldd/design-system/banner'
import '@nldd/design-system/button'
import '@nldd/design-system/button-group'

export interface AnswersToCheckOptions {
  /** What has the questions in it. */
  containerRef: Ref<HTMLElement | null>
  toCheck: Ref<ReadonlySet<string>>
  /** The line under a question. Undefined when the question is not on screen. */
  lineOf: (instanceId: string) => Element | null | undefined
  questionOf: (instanceId: string) => string
  /** The step that a question is in. */
  stepOf: (instanceId: string) => string
  /** Whether something is open that a notice would come on top of. */
  isCovered: Ref<boolean>
  /** Somebody says that the answer is right. */
  onChecked: (instanceId: string) => void
}

/**
 * Puts a mark under every answer on screen that needs a look, and tells once
 * where those are: the step of a question can be another one than on screen.
 */
export function useAnswersToCheck({ containerRef, toCheck, lineOf, questionOf, stepOf, isCovered, onChecked }: AnswersToCheckOptions) {
  const marks = new Map<string, HTMLElement>()
  let untold: string[] = []
  const notification = useNotification(() => { untold = [] })

  function tell(added: string[]): void {
    untold = added
    if (isCovered.value) return
    const steps = [...new Set(added.map(stepOf))].filter((step) => step !== '')
    notification.show({
      text: added.length === 1 ? 'Controleer een antwoord' : `Controleer ${added.length} antwoorden`,
      supportingText: `Er was een onderbreking.${steps.length > 0 ? ` Je vindt de markering bij: ${steps.join(', ')}.` : ''}`,
      variant: 'warning',
      duration: 0,
    })
  }

  function createMark(instanceId: string): HTMLElement {
    const mark = document.createElement('nldd-banner')
    mark.className = 'answer-to-check'
    mark.setAttribute('variant', 'warning')
    mark.setAttribute('size', 'sm')
    mark.setAttribute('text', 'Controleer dit antwoord')
    mark.setAttribute('supporting-text',
      'Er was een onderbreking. Kijk of er niets dubbel staat of ontbreekt, en of er geen tekst staat die je had weggehaald.')
    const actions = document.createElement('nldd-button-group')
    actions.slot = 'actions'
    const button = document.createElement('nldd-button')
    button.setAttribute('size', 'sm')
    button.setAttribute('text', 'Antwoord klopt')
    button.setAttribute('accessible-label', `Antwoord klopt: ${questionOf(instanceId)}`)
    button.addEventListener('click', () => {
      // The button goes away under the focus.
      lineOf(instanceId)?.querySelector<HTMLElement>('nldd-button')?.focus()
      onChecked(instanceId)
    })
    actions.append(button)
    mark.append(actions)
    return mark
  }

  function place(): void {
    for (const [instanceId, mark] of marks) {
      if (toCheck.value.has(instanceId) && lineOf(instanceId)) continue
      mark.remove()
      marks.delete(instanceId)
    }
    for (const instanceId of toCheck.value) {
      const line = lineOf(instanceId)
      if (!line) continue
      const mark = marks.get(instanceId) ?? createMark(instanceId)
      marks.set(instanceId, mark)
      if (line.previousElementSibling !== mark) line.before(mark)
    }
  }

  // The questions come and go with the step, and after what is to be checked.
  const observer = new MutationObserver(place)
  watch(containerRef, (container) => {
    observer.disconnect()
    if (container) observer.observe(container, { childList: true, subtree: true })
  }, { immediate: true })
  watch(toCheck, (now, before) => {
    place()
    const added = [...now].filter((instanceId) => !before.has(instanceId))
    if (added.length > 0) tell(added)
    else if (now.size === 0) {
      untold = []
      notification.dismiss()
    }
  }, { flush: 'post' })
  watch(isCovered, (isNow) => {
    if (isNow) notification.dismiss()
    else if (untold.length > 0) tell(untold)
  })
  onUnmounted(() => {
    observer.disconnect()
    for (const mark of marks.values()) mark.remove()
  })
}
