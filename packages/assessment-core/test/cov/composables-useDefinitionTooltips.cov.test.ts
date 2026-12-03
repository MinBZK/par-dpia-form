import { describe, it, expect, afterEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import {
  DISMISSED_ATTR,
  describeDefinitionTerms,
  positionDefinitionPanel,
  useDefinitionTooltips,
} from '../../src/composables/useDefinitionTooltips'

// jsdom gives every element a zero rect, so the panel's position is stubbed per
// case: the composable only reads getBoundingClientRect and window.innerWidth.
function makeTerm(panelRect: { left: number; right: number } | null): HTMLElement {
  const term = document.createElement('span')
  term.className = 'aiv-definition'
  term.textContent = 'DPIA'
  if (panelRect) {
    const panel = document.createElement('span')
    panel.className = 'aiv-definition-text'
    panel.getBoundingClientRect = () =>
      ({ left: panelRect.left, right: panelRect.right }) as DOMRect
    term.appendChild(panel)
  }
  document.body.appendChild(term)
  return term
}

function panelOf(term: HTMLElement): HTMLElement {
  return term.querySelector('.aiv-definition-text') as HTMLElement
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('positionDefinitionPanel', () => {
  it('shifts a panel that runs off the left edge back into view', () => {
    const term = makeTerm({ left: -120, right: 400 })

    positionDefinitionPanel(term, 1000)

    expect(panelOf(term).style.getPropertyValue('--aiv-definition-shift')).toBe('128px')
  })

  it('shifts a panel that runs off the right edge back into view', () => {
    const term = makeTerm({ left: 600, right: 1040 })

    positionDefinitionPanel(term, 1000)

    expect(panelOf(term).style.getPropertyValue('--aiv-definition-shift')).toBe('-48px')
  })

  it('leaves a panel that already fits alone, and leaves it hidden', () => {
    const term = makeTerm({ left: 100, right: 500 })

    positionDefinitionPanel(term, 1000)

    const panel = panelOf(term)
    expect(panel.style.getPropertyValue('--aiv-definition-shift')).toBe('')
    // Measuring must not leave the panel showing: :hover decides that.
    expect(panel.style.display).toBe('')
    expect(panel.style.visibility).toBe('')
  })

  it('clears a shift from a previous hover before measuring', () => {
    const term = makeTerm({ left: 100, right: 500 })
    panelOf(term).style.setProperty('--aiv-definition-shift', '128px')

    positionDefinitionPanel(term, 1000)

    expect(panelOf(term).style.getPropertyValue('--aiv-definition-shift')).toBe('')
  })

  it('does nothing for a term without a panel', () => {
    const term = makeTerm(null)

    expect(() => positionDefinitionPanel(term, 1000)).not.toThrow()
  })
})

describe('useDefinitionTooltips', () => {
  const Host = defineComponent({
    setup() {
      useDefinitionTooltips()
      return () => null
    },
  })

  it('places the panel of the term under the pointer, and ignores the rest', () => {
    const wrapper = mount(Host)
    const term = makeTerm({ left: -120, right: 400 })
    const elsewhere = document.createElement('p')
    document.body.appendChild(elsewhere)

    elsewhere.dispatchEvent(new Event('pointerover', { bubbles: true }))
    expect(panelOf(term).style.getPropertyValue('--aiv-definition-shift')).toBe('')

    term.dispatchEvent(new Event('pointerover', { bubbles: true }))
    expect(panelOf(term).style.getPropertyValue('--aiv-definition-shift')).not.toBe('')

    wrapper.unmount()
  })

  it('places the panel on keyboard focus too', () => {
    const wrapper = mount(Host)
    const term = makeTerm({ left: -120, right: 400 })

    term.dispatchEvent(new Event('focusin', { bubbles: true }))

    expect(panelOf(term).style.getPropertyValue('--aiv-definition-shift')).not.toBe('')
    wrapper.unmount()
  })

  it('stops listening once the component is gone', () => {
    const wrapper = mount(Host)
    wrapper.unmount()
    const term = makeTerm({ left: -120, right: 400 })

    term.dispatchEvent(new Event('pointerover', { bubbles: true }))

    expect(panelOf(term).style.getPropertyValue('--aiv-definition-shift')).toBe('')
  })

  it('survives an event whose target cannot be asked for a term', () => {
    const wrapper = mount(Host)

    expect(() => document.dispatchEvent(new Event('pointerover'))).not.toThrow()

    wrapper.unmount()
  })
})

describe('describeDefinitionTerms', () => {
  it('points each term at its own panel with a unique id', () => {
    const first = makeTerm({ left: 0, right: 10 })
    const second = makeTerm({ left: 0, right: 10 })

    describeDefinitionTerms(document.body)

    expect(first.getAttribute('aria-describedby')).toBe(panelOf(first).id)
    expect(second.getAttribute('aria-describedby')).toBe(panelOf(second).id)
    expect(panelOf(first).id).not.toBe(panelOf(second).id)
  })

  it('leaves a term that is already described, and keeps an id the panel has', () => {
    const described = makeTerm({ left: 0, right: 10 })
    described.setAttribute('aria-describedby', 'eigen')
    const withId = makeTerm({ left: 0, right: 10 })
    panelOf(withId).id = 'paneel'

    describeDefinitionTerms(document.body)

    expect(described.getAttribute('aria-describedby')).toBe('eigen')
    expect(withId.getAttribute('aria-describedby')).toBe('paneel')
  })

  it('skips a term without a panel', () => {
    const term = makeTerm(null)

    describeDefinitionTerms(document.body)

    expect(term.hasAttribute('aria-describedby')).toBe(false)
  })
})

describe('useDefinitionTooltips wiring and Escape', () => {
  const Host = defineComponent({
    setup() {
      useDefinitionTooltips()
      return () => null
    },
  })

  function pressEscape(key = 'Escape') {
    document.dispatchEvent(new KeyboardEvent('keydown', { key }))
  }

  it('describes terms on the page and terms that arrive later', async () => {
    const present = makeTerm({ left: 0, right: 10 })
    const wrapper = mount(Host)
    expect(present.hasAttribute('aria-describedby')).toBe(true)

    const later = makeTerm({ left: 0, right: 10 })
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve))

    expect(later.getAttribute('aria-describedby')).toBe(panelOf(later).id)
    wrapper.unmount()
  })

  it('closes the panel of the focused term on Escape and opens it on the next focus', () => {
    const wrapper = mount(Host)
    const term = makeTerm({ left: 0, right: 10 })
    term.tabIndex = 0
    term.focus()

    pressEscape()
    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(true)

    term.dispatchEvent(new FocusEvent('focusin', { bubbles: true, relatedTarget: document.body }))
    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(false)
    wrapper.unmount()
  })

  it('closes the panel under the pointer on Escape, and keeps it closed inside the term', () => {
    const wrapper = mount(Host)
    const term = makeTerm({ left: 0, right: 10 })
    term.dispatchEvent(new Event('pointerover', { bubbles: true }))

    pressEscape()
    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(true)

    // From the term onto its own panel: still the same visit.
    const within = new Event('pointerover', { bubbles: true })
    Object.defineProperty(within, 'relatedTarget', { value: term })
    panelOf(term).dispatchEvent(within)
    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(true)

    // Away and back: a new visit, so the panel may show again.
    document.body.dispatchEvent(new Event('pointerover', { bubbles: true }))
    term.dispatchEvent(new Event('pointerover', { bubbles: true }))
    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(false)
    wrapper.unmount()
  })

  it('ignores other keys, and Escape with no term in play', () => {
    const wrapper = mount(Host)
    const term = makeTerm({ left: 0, right: 10 })
    term.dispatchEvent(new Event('pointerover', { bubbles: true }))

    pressEscape('Enter')
    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(false)

    document.body.dispatchEvent(new Event('pointerover', { bubbles: true }))
    expect(() => pressEscape()).not.toThrow()
    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(false)
    wrapper.unmount()
  })

  it('stops handling Escape and watching the page once unmounted', async () => {
    const wrapper = mount(Host)
    const term = makeTerm({ left: 0, right: 10 })
    term.dispatchEvent(new Event('pointerover', { bubbles: true }))
    wrapper.unmount()

    pressEscape()
    const later = makeTerm({ left: 0, right: 10 })
    await new Promise((resolve) => setTimeout(resolve))

    expect(term.hasAttribute(DISMISSED_ATTR)).toBe(false)
    expect(later.hasAttribute('aria-describedby')).toBe(false)
  })
})
