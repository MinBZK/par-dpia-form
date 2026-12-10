import { describe, it, expect, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { useNotification } from '../../src/composables/useNotification'

function mountWith(onDismiss?: () => void) {
  let api!: ReturnType<typeof useNotification>
  const wrapper = mount(defineComponent({
    setup() {
      api = useNotification(onDismiss)
      return () => h('div')
    },
  }))
  return { wrapper, api }
}

const shown = () => document.body.querySelectorAll('nldd-notification')

afterEach(() => shown().forEach((element) => element.remove()))

describe('useNotification', () => {
  it('shows one notification at a time: a new one replaces the last', () => {
    const { api } = mountWith()
    api.show({ text: 'Eerste' })
    api.show({ text: 'Tweede' })
    expect(shown()).toHaveLength(1)
    expect(shown()[0].getAttribute('text')).toBe('Tweede')
  })

  it('reports a notification that leaves on its own, but not one it replaced', () => {
    const onDismiss = vi.fn()
    const { api } = mountWith(onDismiss)
    api.show({ text: 'Eerste' })
    const first = shown()[0]
    api.show({ text: 'Tweede' })
    first.dispatchEvent(new CustomEvent('dismiss'))
    expect(onDismiss).not.toHaveBeenCalled()

    shown()[0].dispatchEvent(new CustomEvent('dismiss'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(shown()).toHaveLength(0)
  })

  it('leaves quietly when no one asked to hear about it', () => {
    const { api } = mountWith()
    api.show({ text: 'Melding' })
    expect(() => shown()[0].dispatchEvent(new CustomEvent('dismiss'))).not.toThrow()
    expect(shown()).toHaveLength(0)
  })

  it('takes its notification along when the component unmounts', () => {
    const { wrapper, api } = mountWith()
    api.show({ text: 'Melding' })
    wrapper.unmount()
    expect(shown()).toHaveLength(0)
  })
})

describe('useNotification actions', () => {
  it('lets an action take the notification away by default', () => {
    const onClick = vi.fn()
    const { api } = mountWith()
    api.show({ text: 'Bijgewerkt', actions: [{ text: 'Bijwerken', onClick }] })
    shown()[0].querySelector('nldd-button')!.dispatchEvent(new Event('click'))
    expect(onClick).toHaveBeenCalled()
    expect(shown()).toHaveLength(0)
  })

  it('keeps the notification up after an action with keepOpen', () => {
    const onClick = vi.fn()
    const { api } = mountWith()
    api.show({ text: 'Mislukt', keepOpen: true, actions: [{ text: 'Opnieuw proberen', onClick }, { text: 'Zonder handler' }] })
    const buttons = shown()[0].querySelectorAll('nldd-button')
    expect([...buttons].map((b) => [b.slot, b.getAttribute('size'), b.getAttribute('text')])).toEqual([
      ['actions', 'sm', 'Opnieuw proberen'],
      ['actions', 'sm', 'Zonder handler'],
    ])
    buttons[0].dispatchEvent(new Event('click'))
    buttons[1].dispatchEvent(new Event('click'))
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(shown()).toHaveLength(1)
  })

  it('shows a keepOpen notification without actions', () => {
    const { api } = mountWith()
    api.show({ text: 'Geen verbinding', keepOpen: true })
    expect(shown()[0].querySelector('nldd-button')).toBeNull()
  })
})
