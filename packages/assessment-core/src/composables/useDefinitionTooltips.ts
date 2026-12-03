import { onBeforeUnmount, onMounted } from 'vue'

// Term explanations arrive as generated HTML (span.aiv-definition wrapping a
// span.aiv-definition-text), so they cannot be nldd-tooltip elements: v-html
// renders markup, not components. NLDD's own tooltip keeps itself in view with
// floating-ui; this does the same job for the markup we do have, by shifting
// the panel back inside the viewport before it is shown.
const MARGIN = 8
const TERM = '.aiv-definition'
const PANEL = '.aiv-definition-text'
// Escape hides the panel until the pointer or focus comes back (WCAG 1.4.13).
export const DISMISSED_ATTR = 'data-dismissed'

export function positionDefinitionPanel(term: HTMLElement, viewportWidth: number): void {
  const panel = term.querySelector<HTMLElement>(PANEL)
  if (!panel) return

  // Measure from a clean slate: a shift left over from the previous hover would
  // be baked into the rect. The panel is display:none until :hover paints it,
  // and a hidden element has no box, so show it invisibly for the measurement.
  panel.style.removeProperty('--aiv-definition-shift')
  panel.style.visibility = 'hidden'
  panel.style.display = 'block'
  const rect = panel.getBoundingClientRect()
  panel.style.removeProperty('display')
  panel.style.removeProperty('visibility')

  let shift = 0
  if (rect.left < MARGIN) shift = MARGIN - rect.left
  else if (rect.right > viewportWidth - MARGIN) shift = viewportWidth - MARGIN - rect.right

  if (shift !== 0) panel.style.setProperty('--aiv-definition-shift', `${Math.round(shift)}px`)
}

let panelCount = 0

/**
 * Point each term at its explanation with aria-describedby. The ids are made
 * here, not in the generated JSON: one label renders once per instance of a
 * repeatable task, so an id baked into the source would repeat on the page.
 */
export function describeDefinitionTerms(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>(`${TERM}:not([aria-describedby])`).forEach((term) => {
    const panel = term.querySelector<HTMLElement>(PANEL)
    if (!panel) return
    if (!panel.id) panel.id = `aiv-definition-${++panelCount}`
    term.setAttribute('aria-describedby', panel.id)
  })
}

function termOf(target: EventTarget | null): HTMLElement | null {
  const term = (target as HTMLElement | null)?.closest?.(TERM)
  return term instanceof HTMLElement ? term : null
}

export function useDefinitionTooltips() {
  let hovered: HTMLElement | null = null

  const onEnter = (event: Event) => {
    const term = termOf(event.target)
    if (event.type === 'pointerover') hovered = term
    if (!term) return
    // Moving between the term and its own panel is not a new visit.
    const from = (event as FocusEvent | PointerEvent).relatedTarget
    if (!(from instanceof Node && term.contains(from))) term.removeAttribute(DISMISSED_ATTR)
    positionDefinitionPanel(term, window.innerWidth)
  }

  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    for (const term of [termOf(document.activeElement), hovered]) {
      term?.setAttribute(DISMISSED_ATTR, '')
    }
  }

  const observer = new MutationObserver(() => describeDefinitionTerms(document.body))

  onMounted(() => {
    // Capture: pointerover/focusin do bubble, but the panel must be placed
    // before the :hover rule paints it, and capture runs first.
    document.addEventListener('pointerover', onEnter, true)
    document.addEventListener('focusin', onEnter, true)
    document.addEventListener('keydown', onKeydown)
    describeDefinitionTerms(document.body)
    // Terms arrive through v-html on every step change.
    observer.observe(document.body, { childList: true, subtree: true })
  })

  onBeforeUnmount(() => {
    document.removeEventListener('pointerover', onEnter, true)
    document.removeEventListener('focusin', onEnter, true)
    document.removeEventListener('keydown', onKeydown)
    observer.disconnect()
  })
}
