/**
 * @vitest-environment jsdom
 */
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { defineComponent, inject } from 'vue'
import { HOST_WRITES_KEY, PERSISTENCE_KEY, type HostWrites, type PersistenceProvider } from '@overheid-assessment/core'
import FormSaving from '../../src/components/FormSaving.vue'

const persistence = {} as PersistenceProvider

function given(hostWrites?: HostWrites) {
  const taken: unknown[] = []
  const Form = defineComponent({
    setup: () => { taken.push(inject(PERSISTENCE_KEY), inject(HOST_WRITES_KEY, 'none')) },
    template: '<form></form>',
  })
  const wrapper = mount(FormSaving, { props: { persistence, hostWrites }, slots: { default: Form } })
  expect(wrapper.html()).toBe('<form></form>')
  return taken
}

it('gives the form in it the way to save, and what it leaves to the host', () => {
  const hostWrites = {}
  expect(given(hostWrites)).toEqual([persistence, hostWrites])
})

it('leaves everything to the form without that', () => {
  expect(given()).toEqual([persistence, 'none'])
})
