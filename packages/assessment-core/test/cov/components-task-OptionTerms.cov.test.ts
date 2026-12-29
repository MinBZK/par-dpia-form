import { afterEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import OptionTerms from '../../src/components/task/OptionTerms.vue'

const terms = [
  { name: 'Verwerker', explanation: 'Verwerkt <strong>gegevens</strong>.' },
  { name: 'Derde', explanation: 'Een andere partij.' },
]

describe('OptionTerms.vue', () => {
  let wrapper: VueWrapper

  afterEach(() => wrapper.unmount())

  const sheet = () => document.body.querySelector('nldd-sheet')!

  it('lists every term with its explanation in a sheet at the document root', () => {
    wrapper = mount(OptionTerms, { props: { id: '6.1', terms } })
    expect(sheet().parentElement).toBe(document.body)
    expect(Array.from(sheet().querySelectorAll('nldd-title[heading-level="2"]'), (t) => t.getAttribute('text')))
      .toEqual(['Verwerker', 'Derde'])
    expect(sheet().querySelector('nldd-text strong')!.textContent).toBe('gegevens')
    expect(sheet().querySelector('nldd-top-title-bar')!.getAttribute('collapse-anchor'))
      .toBe(sheet().querySelector('nldd-title[heading-level="1"]')!.id)
  })

  it('opens from the button and follows the sheet when it closes itself', async () => {
    wrapper = mount(OptionTerms, { props: { id: '6.1', terms } })
    const button = wrapper.get('nldd-button')
    expect(sheet().hasAttribute('open')).toBe(false)

    await button.trigger('click')
    expect(sheet().hasAttribute('open')).toBe(true)
    expect(button.attributes('expanded')).toBeDefined()

    sheet().dispatchEvent(new CustomEvent('close'))
    await wrapper.vm.$nextTick()
    expect(sheet().hasAttribute('open')).toBe(false)
    expect(button.attributes('expanded')).toBeUndefined()
  })

  it('names the question in the button, so a list of buttons tells them apart', () => {
    wrapper = mount(OptionTerms, { props: { id: '6.1', terms, question: 'Welke rol?' } })
    expect(wrapper.get('nldd-button').attributes('accessible-label')).toBe('Uitleg van de begrippen bij Welke rol?')
  })

  it('leaves the name to the button text without a question', () => {
    wrapper = mount(OptionTerms, { props: { id: '6.1', terms } })
    expect(wrapper.get('nldd-button').attributes('accessible-label')).toBeUndefined()
  })
})
