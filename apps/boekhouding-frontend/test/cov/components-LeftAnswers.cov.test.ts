/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { LeftAnswer } from '../../src/documents/leftAnswers'

const notification = vi.hoisted(() => ({ show: vi.fn(), dismiss: vi.fn() }))
vi.mock('@overheid-assessment/core', () => ({ useNotification: () => notification }))

import LeftAnswers from '../../src/components/LeftAnswers.vue'
import { useLeftAnswers } from '../../src/documents/leftAnswers'

const item = (id: number): LeftAnswer => ({
  id, assessmentId: 'a1', assessmentName: 'DPIA: Toets', address: '1.1', question: `Vraag ${id}`, why: 'Daarom.', mine: `Tekst ${id}`, stored: null,
})
const list = useLeftAnswers()
let nextId = 0
const add = async (count = 1) => {
  list.add(Array.from({ length: count }, () => item(++nextId)))
  await nextTick()
}
const sheet = () => document.querySelector('nldd-sheet') as HTMLElement & { open: boolean }
const removeButtons = () => [...sheet().querySelectorAll<HTMLElement>('nldd-button[start-icon="trash"]')]

let wrapper: ReturnType<typeof mount>
beforeEach(() => {
  vi.clearAllMocks()
  wrapper = mount(LeftAnswers, { attachTo: document.body })
})
afterEach(() => {
  wrapper.unmount()
  for (const { id } of list.items.value) list.remove(id)
})

it('is there while something is on the list, and tells when that begins', async () => {
  expect(wrapper.find('nldd-banner').exists()).toBe(false)
  await add()
  expect(wrapper.find('nldd-banner').attributes('supporting-text')).toMatch(/^Er is 1 antwoord niet opgeslagen\./)
  expect(notification.show).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Een antwoord is niet opgeslagen' }))
  await add()
  expect(wrapper.find('nldd-banner').attributes('supporting-text')).toMatch(/^Er zijn 2 antwoorden niet opgeslagen\./)
  expect(notification.show).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Er zijn antwoorden niet opgeslagen' }))
})

it('has the browser ask before the tab closes, as long as something is on it', async () => {
  const isHeld = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(isHeld()).toBe(false)
  await add()
  expect(isHeld()).toBe(true)
  wrapper.unmount()
  expect(isHeld()).toBe(false)
})

it('opens from the notification and from the banner, and closes', async () => {
  await add()
  expect(sheet().open).toBe(false)
  notification.show.mock.lastCall![0].actions[0].onClick()
  await nextTick()
  expect(sheet().open).toBe(true)
  expect(notification.dismiss).toHaveBeenCalled()
  // Whoever has the list open sees it grow.
  await add()
  expect(notification.show).toHaveBeenCalledTimes(1)

  sheet().dispatchEvent(new Event('close'))
  await nextTick()
  expect(wrapper.emitted('emptied')).toBeUndefined()
  expect(sheet().open).toBe(false)
  await wrapper.find('nldd-button').trigger('click')
  expect(sheet().open).toBe(true)
})

it('moves the focus on when an answer goes off the list, and closes with the last one', async () => {
  await add(3)
  await wrapper.find('nldd-button').trigger('click')
  const [first, , last] = list.items.value
  removeButtons()[2].click()
  await flushPromises()
  expect(document.activeElement!.textContent).toBe(list.items.value[1].question)
  removeButtons()[0].click()
  await flushPromises()
  expect(document.activeElement!.id).toBe(`left-answer-${list.items.value[0].id}`)
  expect(list.items.value).not.toContain(first)
  expect(list.items.value).not.toContain(last)
  expect(wrapper.emitted('emptied')).toBeUndefined()

  removeButtons()[0].click()
  await flushPromises()
  expect(sheet().open).toBe(false)
  sheet().dispatchEvent(new Event('close'))
  expect(wrapper.emitted('emptied')).toHaveLength(1)
  expect(wrapper.find('nldd-banner').exists()).toBe(false)
})
