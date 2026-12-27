/**
 * @vitest-environment jsdom
 */
import { expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import LogoutDialog from '../../src/components/LogoutDialog.vue'
import { useLeftAnswers, type LeftAnswer } from '../../src/documents/leftAnswers'

const item = (id: number): LeftAnswer => ({
  id, assessmentId: 'a1', assessmentName: 'DPIA: Toets', address: '1.1', question: `Vraag ${id}`, why: 'Daarom.', mine: 'Tekst', stored: null,
})

it('shows what would get lost, with staying as the first choice', async () => {
  const list = useLeftAnswers()
  list.add([item(1)])
  const stop = list.follow({ assessmentId: 'a1', storedNow: () => null, unsent: () => [item(-1)] })
  const wrapper = mount(LogoutDialog, { props: { open: false } })
  const dialog = wrapper.find('nldd-modal-dialog')
  const [show, hide] = [vi.fn(), vi.fn()]
  Object.assign(dialog.element, { show, hide })
  expect(wrapper.findAll('h2')).toEqual([])

  await wrapper.setProps({ open: true })
  expect(show).toHaveBeenCalledOnce()
  expect(wrapper.findAll('h2').map((each) => each.text())).toEqual(['Vraag 1', 'Vraag -1'])
  expect(wrapper.find('nldd-button[start-icon="trash"]').exists()).toBe(false)

  const [stay, leave] = wrapper.findAll('nldd-button[slot="actions"]')
  expect([stay.attributes('text'), leave.attributes('text')]).toEqual(['Annuleer', 'Toch uitloggen'])
  await stay.trigger('click')
  await dialog.trigger('close')
  await leave.trigger('click')
  expect([wrapper.emitted('cancel')?.length, wrapper.emitted('logout')?.length]).toEqual([2, 1])
  await wrapper.setProps({ open: false })
  expect(hide).toHaveBeenCalledOnce()
  stop()
  list.remove(1)
})

it('opens at once when it comes later than the question', async () => {
  const list = useLeftAnswers()
  list.add([item(2)])
  const wrapper = mount(LogoutDialog, { props: { open: true } })
  await nextTick()
  expect(wrapper.findAll('h2')).toHaveLength(1)
  list.remove(2)
})
