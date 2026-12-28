/**
 * @vitest-environment jsdom
 */
import { reactive } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const route = reactive({ path: '/projecten' })
const push = vi.fn()
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push }) }))
const kept = vi.hoisted(() => ({ works: null as any }))
vi.mock('../../src/documents/keptWork', async () => {
  const { ref } = await import('vue')
  kept.works = ref([])
  return { useKeptWork: () => kept }
})

import KeptWork from '../../src/components/KeptWork.vue'

afterEach(() => { kept.works.value = [] })

const isHeld = () => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

it('names the assessment on every page but its own, and leads there', async () => {
  const wrapper = mount(KeptWork)
  expect([wrapper.find('nldd-banner').exists(), isHeld()]).toEqual([false, false])

  kept.works.value = [{ assessmentId: 'a1', assessmentName: 'DPIA: Toets', isSending: true }]
  await wrapper.vm.$nextTick()
  expect([wrapper.find('nldd-banner').exists(), isHeld()]).toEqual([false, true])

  kept.works.value = [{ assessmentId: 'a1', assessmentName: 'DPIA: Toets', isSending: false }]
  await wrapper.vm.$nextTick()
  expect(wrapper.find('nldd-banner').text()).toContain('in DPIA: Toets is nog niet opgeslagen')
  await wrapper.find('nldd-button').trigger('click')
  expect(push).toHaveBeenCalledWith('/assessment/a1')

  route.path = '/assessment/a1'
  await wrapper.vm.$nextTick()
  expect([wrapper.find('nldd-banner').exists(), isHeld()]).toEqual([false, true])
  wrapper.unmount()
  expect(isHeld()).toBe(false)
})
