/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { setPageTitle, usePageTitle } from '../../src/composables/usePageTitle'

beforeEach(() => {
  document.title = 'Project – Invulhulpen'
})

describe('setPageTitle', () => {
  it('puts the page name before the site name', () => {
    setPageTitle('Projecten')
    expect(document.title).toBe('Projecten – Invulhulpen')
  })

  it('falls back to the site name alone', () => {
    setPageTitle()
    expect(document.title).toBe('Invulhulpen')
    setPageTitle(null)
    expect(document.title).toBe('Invulhulpen')
  })
})

describe('usePageTitle', () => {
  const mountWith = (source: Parameters<typeof usePageTitle>[0]) =>
    mount(defineComponent({ setup: () => { usePageTitle(source) }, template: '<div />' }))

  it('keeps the route title until the name is known, then follows it', async () => {
    const name = ref<string | null>(null)
    mountWith(name)
    expect(document.title).toBe('Project – Invulhulpen')

    name.value = 'Subsidieregeling'
    await nextTick()
    expect(document.title).toBe('Subsidieregeling – Invulhulpen')
  })

  it('accepts a getter and stops following once the view is gone', async () => {
    const name = ref('Eerste')
    const wrapper = mountWith(() => name.value)
    expect(document.title).toBe('Eerste – Invulhulpen')

    wrapper.unmount()
    name.value = 'Tweede'
    await nextTick()
    expect(document.title).toBe('Eerste – Invulhulpen')
  })
})
