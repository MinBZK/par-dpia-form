import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import {
  type DefinitionPopovers,
  upgradeDefinitionTerms,
  useDefinitionTerms,
} from '../../src/composables/useDefinitionTerms'

const TERM_HTML =
  '<span class="aiv-definition" tabindex="0" role="button">Impact<span class="aiv-definition-text" aria-hidden="true">De ernst.<br><strong>Toelichting</strong>: meer.</span></span>'

function popovers(): DefinitionPopovers {
  const host = document.createElement('div')
  document.body.append(host)
  return { host, ids: new Map() }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('upgradeDefinitionTerms', () => {
  it('turns a generated term into an nldd-term pointing at a popover with its explanation', () => {
    const root = document.createElement('div')
    root.innerHTML = `Wat is de ${TERM_HTML}?`
    const target = popovers()

    upgradeDefinitionTerms(root, target)

    const term = root.querySelector('nldd-term')!
    expect(term.textContent).toBe('Impact')
    expect(root.querySelector('.aiv-definition')).toBeNull()
    const popover = target.host.querySelector(`nldd-popover#${term.getAttribute('popovertarget')}`)!
    expect(popover.getAttribute('accessible-label')).toBe('Impact')
    expect(popover.querySelector('nldd-container nldd-text p strong')?.textContent).toBe('Toelichting')
    expect(popover.textContent).toBe('De ernst.Toelichting: meer.')
  })

  it('shares one popover between terms with the same explanation', () => {
    const root = document.createElement('div')
    root.innerHTML = TERM_HTML + TERM_HTML.replace('>Impact<', '>impact<')
    const target = popovers()

    upgradeDefinitionTerms(root, target)

    const [first, second] = root.querySelectorAll('nldd-term')
    expect(first.getAttribute('popovertarget')).toBe(second.getAttribute('popovertarget'))
    expect(target.host.querySelectorAll('nldd-popover')).toHaveLength(1)
  })

  it('leaves a term without an explanation alone', () => {
    const root = document.createElement('div')
    root.innerHTML = '<span class="aiv-definition">Impact</span>'
    const target = popovers()

    upgradeDefinitionTerms(root, target)

    expect(root.querySelector('.aiv-definition')).not.toBeNull()
    expect(target.host.children).toHaveLength(0)
  })
})

describe('useDefinitionTerms', () => {
  it('upgrades terms already there and terms that arrive later, and cleans up on unmount', async () => {
    const existing = document.createElement('p')
    existing.innerHTML = TERM_HTML
    document.body.append(existing)
    const wrapper = mount(defineComponent({ setup: () => { useDefinitionTerms(); return () => h('div') } }), {
      attachTo: document.body,
    })

    expect(existing.querySelector('nldd-term')).not.toBeNull()

    const later = document.createElement('p')
    later.innerHTML = TERM_HTML.replace(/Impact/, 'Risico')
    document.body.append(later)
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve))
    expect(later.querySelector('nldd-term')?.textContent).toBe('Risico')
    expect(document.querySelectorAll('nldd-popover')).toHaveLength(2)

    wrapper.unmount()
    expect(document.querySelectorAll('nldd-popover')).toHaveLength(0)
  })
})
