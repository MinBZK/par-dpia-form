/**
 * @vitest-environment jsdom
 */
import { expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount } from '@vue/test-utils'
const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
const kept = vi.hoisted(() => ({ works: { value: [] as object[] } }))
vi.mock('../../src/documents/keptWork', () => ({ useKeptWork: () => kept }))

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

it('names the assessments that still have something to store, and leads there', async () => {
  kept.works.value = ['a1', 'a2'].map((assessmentId) => ({ assessmentId, assessmentName: `Toets ${assessmentId}`, isSending: false }))
  const wrapper = mount(LogoutDialog, { props: { open: true } })
  await nextTick()
  expect(wrapper.findAll('h2').map((each) => each.text())).toEqual(['Toets a1', 'Toets a2'])
  expect(wrapper.findAll('nldd-divider')).toHaveLength(1)
  await wrapper.findAll('nldd-button[text="Open assessment"]')[1].trigger('click')
  expect(push).toHaveBeenCalledWith('/assessment/a2')
  expect(wrapper.emitted('cancel')).toHaveLength(1)
  kept.works.value = []
})

it('opens at once when it comes later than the question', async () => {
  const list = useLeftAnswers()
  list.add([item(2)])
  const wrapper = mount(LogoutDialog, { props: { open: true } })
  await nextTick()
  expect(wrapper.findAll('h2')).toHaveLength(1)
  list.remove(2)
})

it.each([
  [1, 0, 'Kopieer eerst wat je wilt bewaren.'],
  [0, 1, 'Open eerst het assessment hieronder, dan worden ze opgeslagen.'],
  [0, 2, 'Open eerst de assessments hieronder, dan worden ze opgeslagen.'],
  [1, 1, 'Kopieer eerst wat je wilt bewaren en open het assessment hieronder.'],
])('says what to do with %i answers and %i assessments', async (answers, assessments, whatToDo) => {
  const list = useLeftAnswers()
  if (answers > 0) list.add([item(3 + assessments)])
  kept.works.value = ['a1', 'a2'].slice(0, assessments).map((assessmentId) => ({ assessmentId, assessmentName: 'Toets', isSending: false }))
  const wrapper = mount(LogoutDialog, { props: { open: true } })
  await nextTick()
  expect(wrapper.find('nldd-modal-dialog').attributes('supporting-text')).toBe(`Log je uit, dan gaan ze verloren. ${whatToDo}`)
  if (answers > 0) list.remove(3 + assessments)
  kept.works.value = []
})
