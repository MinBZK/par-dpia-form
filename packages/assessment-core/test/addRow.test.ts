import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { type HostWrites } from '../src/injectionKeys'
import { FormType } from '../src/models/dpia'
import { useTaskStore } from '../src/stores/tasks'
import { initStores, mountDpia, put } from './helpers/forms'

let taskStore: ReturnType<typeof useTaskStore>
let wrapper: VueWrapper

beforeEach(() => {
  initStores()
  taskStore = useTaskStore()
  return () => wrapper.unmount()
})

const rows = (taskId: string) => taskStore.getInstanceIdsForTask(taskId)
const goTo = (section: string) => {
  taskStore.setRootTask(section)
  return nextTick()
}
const addButtons = () => wrapper.findAll('nldd-button').filter((button) => button.attributes('text')?.startsWith('Voeg extra'))
const press = (nth = 0) => addButtons()[nth].element.dispatchEvent(new CustomEvent('click'))

// Three kinds of button: a row of a step, a group in a row and a field in a row.
const PROCESSINGS = { '3.1.1[0]': 'Eerste', '3.1.1[1]': 'Tweede' }
const BUTTONS: [string, string, number, string, string][] = [
  ['a row of a step', '3', 0, '3.1', '3'],
  ['a group in a row', '6', 1, '6.1.1', '6.1[1]'],
  ['a field in a row', '5', 1, '5.1.1', '5.1[1]'],
]

describe('a new row without a host', () => {
  it.each(BUTTONS)('is there at once with the next number: %s', async (_, step, nth, taskId, parentId) => {
    wrapper = await mountDpia(PROCESSINGS)
    await goTo(step)
    press(nth)
    expect(rows(taskId)).toEqual([`${taskId}[0]`, `${taskId}[1]`, `${taskId}[2]`])
    expect(taskStore.getInstanceById(`${taskId}[2]`)!.parentInstanceId).toBe(parentId)
    press(nth)
    expect(rows(taskId)).toHaveLength(4)
    expect(addButtons()[nth].attributes('loading')).toBeUndefined()
  })
})

describe('a new row with the number of a host', () => {
  // Answers when the test says so.
  function numbering() {
    let answer!: (index: number | null) => void
    const requestRow = vi.fn<NonNullable<HostWrites['requestRow']>>(() => new Promise((resolve) => { answer = resolve }))
    return { requestRow, answer: (index: number | null) => { answer(index); return flushPromises() } }
  }

  it.each(BUTTONS)('comes when the host has answered: %s', async (_, step, nth, taskId, parentId) => {
    const { requestRow, answer } = numbering()
    wrapper = await mountDpia(PROCESSINGS, {}, { requestRow })
    await goTo(step)
    press(nth)
    await nextTick()
    expect(rows(taskId)).toHaveLength(2)
    expect(addButtons().map((button) => button.attributes('loading'))).toEqual(
      addButtons().map((_button, index) => (index === nth ? 'true' : undefined)))

    press(nth)
    expect(requestRow.mock.calls).toEqual([[taskId, parentId]])

    await answer(7)
    expect(rows(taskId)).toEqual([`${taskId}[0]`, `${taskId}[1]`, `${taskId}[7]`])
    expect(taskStore.getInstanceById(`${taskId}[7]`)!.parentInstanceId).toBe(parentId)
    expect(addButtons()[nth].attributes('loading')).toBeUndefined()

    press(nth)
    expect(requestRow).toHaveBeenCalledTimes(2)
  })

  it('does not come when the host refuses, and can be asked again', async () => {
    const { requestRow, answer } = numbering()
    wrapper = await mountDpia({}, {}, { requestRow })
    await goTo('3')
    press()
    await answer(null)
    expect(rows('3.1')).toEqual(['3.1[0]'])
    expect(addButtons()[0].attributes('loading')).toBeUndefined()
    press()
    await answer(1)
    expect(rows('3.1')).toEqual(['3.1[0]', '3.1[1]'])
  })

  it.each([
    ['rejects', () => Promise.reject(new Error('geen netwerk'))],
    ['throws', () => { throw new Error('geen netwerk') }],
  ])('does not come when the host %s, and can be asked again', async (_, fail) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const requestRow = vi.fn<NonNullable<HostWrites['requestRow']>>(async () => 1).mockImplementationOnce(fail)
    wrapper = await mountDpia({}, {}, { requestRow })
    await goTo('3')
    press()
    await flushPromises()
    expect(rows('3.1')).toEqual(['3.1[0]'])
    expect(logged.mock.calls).toEqual([[expect.stringContaining('3.1'), new Error('geen netwerk')]])
    expect(addButtons()[0].attributes('loading')).toBeUndefined()
    logged.mockRestore()

    press()
    await flushPromises()
    expect(rows('3.1')).toEqual(['3.1[0]', '3.1[1]'])
  })

  it('is asked once by a user who leaves the step and comes back', async () => {
    const { requestRow, answer } = numbering()
    wrapper = await mountDpia(PROCESSINGS, {}, { requestRow })
    await goTo('6')
    press(1)
    await goTo('3')
    await goTo('6')
    expect(addButtons().map((button) => button.attributes('loading'))).toEqual([undefined, 'true'])
    press(1)
    expect(requestRow).toHaveBeenCalledOnce()

    await goTo('3')
    await answer(7)
    expect(rows('6.1.1')).toEqual(['6.1.1[0]', '6.1.1[1]', '6.1.1[7]'])
  })

  it('hands its number on, in the row and in the rows that follow it', async () => {
    wrapper = await mountDpia({ '3.1.1[0]': 'Eerste' }, {}, { requestRow: async () => 7 })
    await goTo('3')
    press()
    await flushPromises()
    for (const taskId of ['3.1', '5.1', '5.1.1', '6.1', '6.1.1', '7.1', '7.1.1']) {
      expect(rows(taskId)).toEqual([`${taskId}[0]`, `${taskId}[7]`])
    }
  })

  it('comes once when it is already in, with what a colleague did in it', async () => {
    const { requestRow, answer } = numbering()
    wrapper = await mountDpia({}, {}, { requestRow })
    await goTo('3')
    press()
    taskStore.addRepeatableTaskInstance('3.1', '3', 1)
    const { groupId } = taskStore.getInstanceById('3.1[1]')!
    await answer(1)
    expect(taskStore.getInstanceById('3.1[1]')!.groupId).toBe(groupId)
    expect(taskStore.getInstanceById('3')!.childInstanceIds.filter((id) => id === '3.1[1]')).toHaveLength(1)
  })

  it('has no place when the row around it is gone', async () => {
    const { requestRow, answer } = numbering()
    wrapper = await mountDpia(PROCESSINGS, {}, { requestRow })
    await goTo('6')
    press(1)
    taskStore.removeRepeatableTaskInstance('3.1[1]')
    await flushPromises()
    expect(rows('6.1')).toEqual(['6.1[0]'])
    await answer(7)
    expect(rows('6.1.1')).toEqual(['6.1.1[0]'])
  })

  it('does not end up in another form that opened meanwhile', async () => {
    const { requestRow, answer } = numbering()
    wrapper = await mountDpia({}, {}, { requestRow })
    await goTo('3')
    press()
    wrapper.unmount()
    taskStore.reset()
    wrapper = await mountDpia()
    await answer(5)
    expect(rows('3.1')).toEqual(['3.1[0]'])
  })
})

describe('the rows that follow the rows of another question', () => {
  it('come and go with every change without a host', async () => {
    wrapper = await mountDpia()
    taskStore.addRepeatableTaskInstance('3.1', '3', 1)
    await nextTick()
    expect(rows('5.1')).toEqual(['5.1[0]', '5.1[1]'])
    taskStore.removeRepeatableTaskInstance('3.1[1]')
    await nextTick()
    expect(rows('5.1')).toEqual(['5.1[0]'])
  })

  it('wait for a change made here when a host says so', async () => {
    let own = false
    // Made at a load, before anybody changed a thing.
    wrapper = await mountDpia({ '3.1.1[0]': 'Eerste', '3.1.1[1]': 'Tweede' }, {}, { isOwnChange: () => own })
    expect(rows('5.1')).toEqual(['5.1[0]', '5.1[1]'])

    taskStore.addRepeatableTaskInstance('3.1', '3', 2)
    taskStore.removeRepeatableTaskInstance('3.1[1]')
    await nextTick()
    expect(rows('5.1')).toEqual(['5.1[0]', '5.1[1]'])

    // The row itself came with the colleague's change, and learns what it follows.
    const id = taskStore.addRepeatableTaskInstance('5.1', '5', 2)
    await nextTick()
    expect(taskStore.getInstanceById(id)!.mappedFromInstanceId).toBe('3.1.1[2]')

    own = true
    put(FormType.DPIA, { '3.1.1[0]': 'Hier gewijzigd' })
    await nextTick()
    expect(rows('5.1')).toEqual(['5.1[0]', '5.1[2]'])
    expect(rows('6.1')).toEqual(['6.1[0]', '6.1[2]'])
  })
})
