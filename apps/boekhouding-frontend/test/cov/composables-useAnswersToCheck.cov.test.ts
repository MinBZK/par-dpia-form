/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextTick, ref, shallowRef } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const notification = vi.hoisted(() => ({ show: vi.fn(), dismiss: vi.fn(), byPerson: () => {} }))
vi.mock('@overheid-assessment/core', () => ({
  useNotification: (onDismiss: () => void) => {
    notification.byPerson = onDismiss
    return notification
  },
}))

import { useAnswersToCheck } from '../../src/composables/useAnswersToCheck'

const toCheck = shallowRef<ReadonlySet<string>>(new Set())
const isCovered = ref(false)
const container = ref<HTMLElement | null>(null)
const onChecked = vi.fn((instanceId: string) => { toCheck.value = new Set([...toCheck.value].filter((id) => id !== instanceId)) })
const lineOf = (instanceId: string) => document.getElementById(`line-${instanceId}`)
const marks = () => [...document.querySelectorAll('nldd-banner')]
const mark = async (...instanceIds: string[]) => {
  toCheck.value = new Set(instanceIds)
  await nextTick()
}

function addLine(instanceId: string): HTMLElement {
  const line = document.createElement('div')
  line.id = `line-${instanceId}`
  const button = document.createElement('nldd-button')
  button.tabIndex = 0
  line.append(button)
  container.value!.append(line)
  return line
}

let wrapper: ReturnType<typeof mount>
beforeEach(() => {
  vi.clearAllMocks()
  toCheck.value = new Set()
  isCovered.value = false
  container.value = document.createElement('div')
  document.body.replaceChildren(container.value)
  wrapper = mount({
    template: '<i />',
    setup: () => useAnswersToCheck({
      containerRef: container, toCheck, lineOf, isCovered, onChecked,
      questionOf: (instanceId) => `Vraag ${instanceId}`, stepOf: (instanceId) => (instanceId === 'los' ? '' : `Stap ${instanceId[0]}`),
    }),
  })
})
afterEach(() => { wrapper.unmount() })

it('marks an answer under its field, and tells in which steps to look', async () => {
  const line = addLine('1.1')
  await mark('1.1')
  expect(marks()).toEqual([line.previousElementSibling])
  expect(marks()[0].getAttribute('text')).toBe('Controleer dit antwoord')
  expect(marks()[0].getAttribute('supporting-text')).toBe('Er was een onderbreking. Kijk of er niets dubbel staat of ontbreekt, en of er geen tekst staat die je had weggehaald.')
  expect(notification.show).toHaveBeenLastCalledWith(expect.objectContaining({
    text: 'Controleer een antwoord',
    supportingText: 'Er was een onderbreking. Je vindt de markering bij: Stap 1.',
  }))

  await mark('1.1', '1.2', '2.1', 'los')
  expect(notification.show.mock.lastCall![0]).toMatchObject({ text: 'Controleer 3 antwoorden', supportingText: expect.stringMatching(/bij: Stap 1, Stap 2\.$/) })
  await mark('1.1')
  expect(notification.dismiss).not.toHaveBeenCalled()
  await mark('1.1', 'los')
  expect(notification.show.mock.lastCall![0].supportingText).toBe('Er was een onderbreking.')
})

it('follows the questions that come and go with the step', async () => {
  await mark('1.1')
  expect(marks()).toEqual([])
  const line = addLine('1.1')
  await flushPromises()
  expect(marks()).toHaveLength(1)
  container.value!.append(line)
  await flushPromises()
  expect(marks()).toEqual([line.previousElementSibling])

  line.remove()
  await flushPromises()
  expect(marks()).toEqual([])
})

it('goes when somebody says that the answer is right, and leaves the focus at the question', async () => {
  const line = addLine('1.1')
  await mark('1.1')
  const button = marks()[0].querySelector('nldd-button') as HTMLElement
  expect(button.getAttribute('accessible-label')).toBe('Antwoord klopt: Vraag 1.1')
  button.click()
  expect(onChecked).toHaveBeenCalledWith('1.1')
  expect(document.activeElement).toBe(line.querySelector('nldd-button'))
  await nextTick()
  expect(marks()).toEqual([])
  expect(notification.dismiss).toHaveBeenCalled()

  await mark('1.1')
  const late = marks()[0].querySelector('nldd-button') as HTMLElement
  line.remove()
  late.click()
  expect(onChecked).toHaveBeenCalledTimes(2)
})

it('tells nothing on top of something that is open, and does it after that', async () => {
  const cover = async (to: boolean) => {
    isCovered.value = to
    await nextTick()
  }
  await cover(true)
  await mark('1.1')
  expect(notification.show).not.toHaveBeenCalled()
  await cover(false)
  expect(notification.show).toHaveBeenCalledOnce()
  await cover(true)
  expect(notification.dismiss).toHaveBeenCalled()
  await cover(false)
  expect(notification.show).toHaveBeenCalledTimes(2)
  notification.byPerson()
  await cover(true)
  await cover(false)
  expect(notification.show).toHaveBeenCalledTimes(2)
})

it('leaves nothing behind', async () => {
  addLine('1.1')
  await mark('1.1')
  wrapper.unmount()
  expect(marks()).toEqual([])
})
