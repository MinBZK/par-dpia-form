import { onBeforeUnmount, onMounted } from 'vue'
import '@nldd/design-system/container'
import '@nldd/design-system/popover'
import '@nldd/design-system/term'
import '@nldd/design-system/text'

// Term explanations arrive as generated HTML (span.aiv-definition wrapping a
// span.aiv-definition-text) through v-html, which renders markup, not
// components. Each span becomes an nldd-term; its explanation holds paragraphs
// and emphasis, which `definition` (plain text) cannot carry, so it moves into
// an nldd-popover that `popovertarget` names, shared by every term with the
// same explanation.
const TERM = 'span.aiv-definition'
const PANEL = '.aiv-definition-text'

export interface DefinitionPopovers {
  host: HTMLElement
  ids: Map<string, string>
}

let popoverCount = 0

// The structure nldd-term gives its own popover, so both read the same.
function createPopover(id: string, termText: string, panel: Element): HTMLElement {
  const popover = document.createElement('nldd-popover')
  popover.id = id
  popover.setAttribute('accessible-label', termText)
  popover.setAttribute('width', '400px')
  const container = document.createElement('nldd-container')
  container.setAttribute('padding', '16')
  const text = document.createElement('nldd-text')
  const paragraph = document.createElement('p')
  paragraph.append(...Array.from(panel.childNodes, (node) => node.cloneNode(true)))
  text.append(paragraph)
  container.append(text)
  popover.append(container)
  return popover
}

export function upgradeDefinitionTerms(root: ParentNode, popovers: DefinitionPopovers): void {
  root.querySelectorAll<HTMLElement>(TERM).forEach((span) => {
    const panel = span.querySelector(PANEL)
    if (!panel) return
    panel.remove()
    const termText = span.textContent.trim()
    const key = `${termText.toLowerCase()}\u0000${panel.innerHTML}`
    let id = popovers.ids.get(key)
    if (!id) {
      id = `aiv-definition-${++popoverCount}`
      popovers.ids.set(key, id)
      popovers.host.append(createPopover(id, termText, panel))
    }
    const term = document.createElement('nldd-term')
    term.setAttribute('popovertarget', id)
    term.textContent = termText
    span.replaceWith(term)
  })
}

// A term in an option's label is not interactive content to the browser, so a
// click on it would also tick the option. The term has handled the click by the
// time it bubbles here; cancelling it stops only the label.
export function keepTermClickFromLabel(event: MouseEvent): void {
  const target = event.target as Element | null
  if (target?.closest?.('nldd-term')?.closest('label')) event.preventDefault()
}

export function useDefinitionTerms() {
  const popovers: DefinitionPopovers = { host: document.createElement('div'), ids: new Map() }
  // Terms arrive through v-html on every step change.
  const observer = new MutationObserver(() => upgradeDefinitionTerms(document.body, popovers))

  onMounted(() => {
    document.body.append(popovers.host)
    document.addEventListener('click', keepTermClickFromLabel)
    upgradeDefinitionTerms(document.body, popovers)
    observer.observe(document.body, { childList: true, subtree: true })
  })

  onBeforeUnmount(() => {
    observer.disconnect()
    document.removeEventListener('click', keepTermClickFromLabel)
    popovers.host.remove()
  })
}
