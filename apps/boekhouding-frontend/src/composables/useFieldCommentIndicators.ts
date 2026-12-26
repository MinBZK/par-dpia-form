import { onUnmounted, watch, type Ref } from 'vue'
import { useCollaborationStore } from '../stores/collaboration'
import '@nldd/design-system/badge'
import '@nldd/design-system/button'

// Long enough to tell two questions apart, short enough to hear out on every
// button of the page.
const MAX_QUESTION_LENGTH = 60

function shortQuestion(question: string): string {
  if (question.length <= MAX_QUESTION_LENGTH) return question
  const cut = question.slice(0, MAX_QUESTION_LENGTH)
  const lastSpace = cut.lastIndexOf(' ')
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`
}

/**
 * Observes the DOM for field labels and injects comment buttons.
 *
 * The label container gets flex styling so the button sits at the right of the
 * label row, before the description. Every button names its question, given
 * `questionOf`, so a list of them on the page does not read as one name over
 * and over.
 */
export function useFieldCommentIndicators(
  containerRef: Ref<HTMLElement | null>,
  onFieldClick: (fieldId: string, button: HTMLElement) => void,
  canComment: Ref<boolean>,
  questionOf?: (fieldId: string) => string,
) {
  const commentStore = useCollaborationStore()
  const injectedElements = new Map<string, HTMLElement>()
  let observer: MutationObserver | null = null
  let isInjecting = false

  function createButton(fieldId: string, open: number, resolved: number): HTMLElement {
    const btn = document.createElement('nldd-button')
    btn.setAttribute('size', 'sm')
    btn.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      onFieldClick(fieldId, btn)
    })
    updateButton(btn, fieldId, open, resolved)
    return btn
  }

  function aboutQuestion(fieldId: string): string {
    const question = questionOf?.(fieldId)
    return question ? `bij: ${shortQuestion(question)}` : 'bij deze vraag'
  }

  // A question with comments has to stand out from one without at a glance: a
  // tinted button with the count in a badge, against a quiet one that only
  // offers to add the first. Resolved comments are only reachable through this
  // button, so a question that has nothing but those says so.
  function updateButton(btn: HTMLElement, fieldId: string, count: number, resolved: number) {
    const about = aboutQuestion(fieldId)
    btn.replaceChildren()
    btn.setAttribute('start-icon', count === 0 && resolved > 0 ? 'check-mark-circle' : 'comment')
    if (count > 0) {
      const badge = document.createElement('nldd-badge')
      badge.setAttribute('number', String(count))
      badge.setAttribute('color', 'accent')
      badge.setAttribute('decorative', '')
      const text = document.createElement('span')
      text.slot = 'text'
      text.append(count > 1 ? 'Opmerkingen ' : 'Opmerking ', badge)
      btn.append(text)
      btn.removeAttribute('text')
      btn.setAttribute('appearance', 'neutral-tinted')
      btn.setAttribute('accessible-label', `${count} opmerking${count > 1 ? 'en' : ''} ${about}`)
    } else if (resolved > 0) {
      btn.setAttribute('text', resolved > 1 ? 'Opgeloste opmerkingen' : 'Opgeloste opmerking')
      btn.setAttribute('appearance', 'neutral-transparent')
      btn.setAttribute('accessible-label',
        `${resolved} opgeloste opmerking${resolved > 1 ? 'en' : ''} ${about}`)
    } else {
      btn.setAttribute('text', 'Opmerking')
      btn.setAttribute('appearance', 'neutral-transparent')
      btn.setAttribute('accessible-label', `Opmerking toevoegen ${about}`)
    }
  }


  // FormField renders the label block and the field itself as siblings with no
  // wrapper around the pair, so a question is a label plus everything up to and
  // including the first field after it. Anything past that is the next question.
  function fieldRegionOf(labelContainer: Element): Element[] {
    const region: Element[] = [labelContainer]
    let el = labelContainer.nextElementSibling
    while (el) {
      // Another label means we walked into the next question.
      if (el.classList.contains('form-field__label')) break
      region.push(el)
      if (el.classList.contains('field-group')) break
      el = el.nextElementSibling
    }
    return region
  }


  function scanAndInject() {
    const container = containerRef.value
    if (!container || isInjecting) return

    // Disconnect observer while we modify the DOM to prevent infinite loop.
    // The isInjecting flag alone is insufficient because MutationObserver
    // callbacks fire asynchronously — by the time they run, isInjecting
    // is already false again.
    isInjecting = true
    observer?.disconnect()

    const labels = container.querySelectorAll<HTMLElement>('[id^="label-"]')
    const seenFieldIds = new Set<string>()

    for (const label of labels) {
      const idParts = label.id.replace('label-', '').split('-')
      if (idParts.length < 2) continue

      const fieldId = idParts.slice(1).join('-')
      seenFieldIds.add(fieldId)

      const total = commentStore.threadsByField.get(fieldId)?.length ?? 0
      const count = commentStore.unresolvedCountByField.get(fieldId) || 0
      const resolved = total - count

      // Don't show button if user can't comment and there are no comments
      if (!canComment.value && total === 0) {
        const existing = injectedElements.get(fieldId)
        if (existing) {
          existing.remove()
          injectedElements.delete(fieldId)
        }
        continue
      }

      // Update existing button
      let btn = injectedElements.get(fieldId)
      if (btn) {
        updateButton(btn, fieldId, count, resolved)
        continue
      }

      // One place for every question: on its own line under the field. In the
      // label row of a task group the labels would carry controls that belong
      // to the answer below them.
      btn = createButton(fieldId, count, resolved)
      btn.classList.add('comment-field-label__btn')
      injectedElements.set(fieldId, btn)

      // A field that shows who else works in it has that line already, with a
      // place at its end for this button.
      const holder = document.getElementById(label.id.replace('label-', 'actions-'))
      if (holder) {
        holder.appendChild(btn)
        continue
      }

      const row = document.createElement('div')
      row.className = 'comment-field-row'
      row.appendChild(btn)

      // After the field that belongs to this label; without a label container
      // there is nothing to walk from, so it goes straight after the label.
      const labelContainer = label.closest('.form-field__label')
      const field = labelContainer && fieldRegionOf(labelContainer).at(-1)
      if (field) field.after(row)
      else label.after(row)
    }

    // Clean up indicators for fields no longer in the DOM
    for (const [fieldId, btn] of injectedElements) {
      if (!seenFieldIds.has(fieldId)) {
        btn.remove()
        injectedElements.delete(fieldId)
      }
    }

    // Reconnect observer now that DOM modifications are done
    if (observer) {
      observer.observe(container, { childList: true, subtree: true })
    }
    isInjecting = false
  }

  function startObserving(container: HTMLElement) {
    if (observer) return

    observer = new MutationObserver(() => {
      scanAndInject()
    })

    observer.observe(container, {
      childList: true,
      subtree: true,
    })

    // Initial scan
    scanAndInject()
  }

  function stopObserving() {
    if (observer) {
      observer.disconnect()
      observer = null
    }
    for (const btn of injectedElements.values()) {
      btn.remove()
    }
    injectedElements.clear()
  }

  watch(
    [() => commentStore.unresolvedCountByField, () => commentStore.threadsByField],
    () => scanAndInject(),
  )

  watch(containerRef, (el) => {
    if (el) {
      startObserving(el)
    } else {
      stopObserving()
    }
  }, { immediate: true })

  onUnmounted(() => {
    stopObserving()
  })

  return { scanAndInject, buttonFor: (fieldId: string) => injectedElements.get(fieldId) }
}
