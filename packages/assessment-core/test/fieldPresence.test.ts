import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import FormField from '../src/components/task/FormField.vue'
import { FIELD_PRESENCE_KEY, type FieldPresence } from '../src/injectionKeys'
import { useTaskStore, type FlatTask } from '../src/stores/tasks'
import { useAnswerStore } from '../src/stores/answers'
import { FormType } from '../src/models/dpia'

// The image field is a component of its own inside FormField, so the focus it
// reports has to come through that component's root element.
describe('focus in an image field', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    useTaskStore().setActiveNamespace(FormType.DPIA)
    useAnswerStore().setActiveNamespace(FormType.DPIA)
  })

  const task: FlatTask = {
    id: '2.4',
    task: 'Voeg een afbeelding toe',
    type: ['image'],
    parentId: null,
    childrenIds: [],
  }

  it('is reported for the upload area of the real image field', () => {
    const presence: FieldPresence = {
      peopleAt: () => [],
      fieldFocused: vi.fn(),
      fieldBlurred: vi.fn(),
    }
    const wrapper = mount(FormField, {
      props: { task, instanceId: '2.4[1]', label: 'Afbeelding' },
      global: { provide: { [FIELD_PRESENCE_KEY as symbol]: presence } },
    })

    const dropzone = wrapper.find('.image-dropzone')
    expect(dropzone.exists()).toBe(true)
    dropzone.element.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
    expect(presence.fieldFocused).toHaveBeenCalledExactlyOnceWith('2.4[1]')

    dropzone.element.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }))
    expect(presence.fieldBlurred).toHaveBeenCalledExactlyOnceWith('2.4[1]')
  })

  it('has the names of who else is in it in the description of the upload area', () => {
    const presence: FieldPresence = {
      peopleAt: (instanceId) => (instanceId === '2.4[1]' ? [{ id: 'u-noor', name: 'Noor de Vries' }] : []),
      fieldFocused: vi.fn(),
      fieldBlurred: vi.fn(),
    }
    const wrapper = mount(FormField, {
      props: { task, instanceId: '2.4[1]', label: 'Afbeelding' },
      attachTo: document.body,
      global: { provide: { [FIELD_PRESENCE_KEY as symbol]: presence } },
    })

    const ids = wrapper.find('.image-dropzone').attributes('aria-describedby')!.split(' ')
    expect(ids.map((id) => document.getElementById(id)?.textContent?.trim()))
      .toEqual(['Afbeelding', 'Noor de Vries werkt hier ook aan'])
    wrapper.unmount()
  })

  it('reports nothing in a host without live presence', () => {
    const wrapper = mount(FormField, {
      props: { task, instanceId: '2.4[1]', label: 'Afbeelding' },
    })
    expect(() => wrapper.find('.image-dropzone').element
      .dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))).not.toThrow()
    expect(wrapper.find('.form-field__footer').exists()).toBe(false)
  })
})

// The standalone form shows no presence, so core may not pull the elements for
// it into that bundle: the host that follows presence registers them.
describe('the elements that draw presence', () => {
  it('are not registered by the form itself', async () => {
    await import('../src/components/Form.vue')
    for (const tag of ['nldd-avatar', 'nldd-avatar-group', 'nldd-badge', 'nldd-cell']) {
      expect(customElements.get(tag), tag).toBeUndefined()
    }
  })
})
