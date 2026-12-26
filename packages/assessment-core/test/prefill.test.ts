import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick, watch } from 'vue'
import { FormType } from '../src/models/dpia'
import { useAnswerStore, type AnswerValue } from '../src/stores/answers'
import { useTaskStore } from '../src/stores/tasks'
import { EARLIER, initStores, mountDpia, openForm, put } from './helpers/forms'

let taskStore: ReturnType<typeof useTaskStore>
let answerStore: ReturnType<typeof useAnswerStore>
let wrapper: VueWrapper

beforeEach(() => {
  initStores()
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
  return () => wrapper.unmount()
})

const stored = () => answerStore.answers[FormType.DPIA]

function openPreScan(answers: Record<string, AnswerValue>) {
  openForm(FormType.PRE_SCAN)
  put(FormType.PRE_SCAN, answers)
}

async function openDpia(...args: Parameters<typeof mountDpia>) {
  wrapper = await mountDpia(...args)
}

const goTo = (section: string) => {
  taskStore.setRootTask(section)
  return nextTick()
}

const PRE_SCAN = {
  '0.2': 'Een **naam**', '0.3': 'Het doel', '0.4': 'Rechtsgrond toestemming',
  '1.2.1': 'true', '1.2.2': ['Gegevens over gezondheid', 'Genetische gegevens'], '1.5.4': 'Jaar',
  '2.1.1': 'true', '2.1.2': 'Buiten EER', '2.1.6': 'Adequaatheidsbesluit',
}

// Every question of the DPIA that the pre-scan fills in, per step.
const FILLED: [string, Record<string, string>][] = [
  ['1', { '1.1': 'Een **naam**' }],
  ['5', { '5.1.1[0]': 'Het doel' }],
  ['8', { '8.1.1.1[0]': 'Buiten EER', '8.1.1.2[0]': 'Adequaatheidsbesluit' }],
  ['10', { '10.1.1.4[0]': 'Jaar' }],
  ['11', { '11.1.1.1[0]': 'Rechtsgrond toestemming' }],
  ['12', { '12.1.1': 'true', '12.1.2.4[0]': 'Gegevens over gezondheid,Genetische gegevens' }],
]

const values = () => Object.fromEntries(Object.entries(stored()).map(([id, { value }]) => [id, value]))

describe('what the pre-scan fills in', () => {
  it('goes into the empty answers of a step in the tick that shows it, and is saved', async () => {
    openPreScan(PRE_SCAN)
    const changed = vi.fn()
    await openDpia({ '3.1.1[0]': 'Verwerking' }, {
      setupWatchers() { watch(() => answerStore.answers, changed, { deep: true }) },
    })
    const expected: Record<string, string> = { '3.1.1[0]': 'Verwerking' }
    expect(values()).toEqual(expected)

    for (const [step, answers] of FILLED) {
      changed.mockClear()
      await goTo(step)
      expect(values()).toEqual(Object.assign(expected, answers))
      expect(changed, `step ${step}`).toHaveBeenCalled()
    }
  })

  it('shows at once', async () => {
    openPreScan(PRE_SCAN)
    await openDpia()
    await goTo('1')
    expect(wrapper.get('nldd-text-editor').attributes('value')).toBe('Een **naam**')
    await goTo('12')
    expect(wrapper.get('nldd-radio-button-field[value="true"]').attributes('checked')).toBe('true')
  })

  it('goes over no answer that is there, also not over one without a value', async () => {
    openPreScan(PRE_SCAN)
    await openDpia({ '1.1': 'Eigen naam', '5.1.1[0]': null, '12.1.1': '' })
    for (const step of ['1', '5', '12']) await goTo(step)
    expect(stored()['1.1']).toEqual({ value: 'Eigen naam', lastEditedAt: EARLIER })
    expect(stored()['5.1.1[0]']).toEqual({ value: null, lastEditedAt: EARLIER })
    expect(stored()['12.1.1']).toEqual({ value: '', lastEditedAt: EARLIER })
  })

  it('does not come back when the user empties the field', async () => {
    openPreScan(PRE_SCAN)
    await openDpia()
    await goTo('1')
    wrapper.get('nldd-text-editor').element.dispatchEvent(new CustomEvent('input', { detail: { value: '' } }))
    await nextTick()
    expect(stored()['1.1'].value).toBe('')
    expect(wrapper.get('nldd-text-editor').attributes('value')).toBe('')
    put(FormType.PRE_SCAN, { '0.2': 'Een andere naam' })
    await goTo('2')
    await goTo('1')
    expect(stored()['1.1'].value).toBe('')
  })

  it('comes back in the next tick when the answer is taken out of the store', async () => {
    openPreScan(PRE_SCAN)
    await openDpia({ '1.1': 'Eigen naam' })
    await goTo('1')
    answerStore.removeAnswer('1.1')
    await nextTick()
    expect(stored()['1.1'].value).toBe('Een **naam**')
    expect(wrapper.get('nldd-text-editor').attributes('value')).toBe('Een **naam**')
  })

  it('follows an answer that comes later, and leaves out one that is hidden', async () => {
    openPreScan({ '2.1.1': 'false', '2.1.2': 'Buiten EER' })
    await openDpia({ '3.1.1[0]': 'Verwerking' })
    await goTo('8')
    expect(stored()).not.toHaveProperty(['8.1.1.1[0]'])
    put(FormType.PRE_SCAN, { '2.1.1': 'true' })
    await nextTick()
    expect(stored()['8.1.1.1[0]'].value).toBe('Buiten EER')
  })

  it('is no text for an image', async () => {
    openPreScan({ '0.2': 'Een naam' })
    taskStore.flatTasks[FormType.PRE_SCAN]['0.2'].references = { DPIA: [{ id: '1.2.1', type: 'pre-fill' }] } as never
    await openDpia()
    await goTo('1')
    expect(wrapper.findComponent({ name: 'ImageField' }).props('instanceId')).toBe('1.2.1[0]')
    expect(values()).toEqual({})
  })
})

describe('a host that fills in itself', () => {
  it('gets what goes in a question without an answer, once for each time it has none', async () => {
    openPreScan(PRE_SCAN)
    const prefill = vi.fn()
    await openDpia({ '12.1.1': '' }, {}, { prefill })
    await goTo('12')
    expect(prefill).not.toHaveBeenCalled()
    await goTo('1')
    expect(prefill.mock.calls).toEqual([['1.1', 'Een **naam**']])
    expect(values()).toEqual({ '12.1.1': '' })

    // While the host is at it: a colleague's own text arrives, is emptied, and leaves again.
    put(FormType.DPIA, { '1.1': 'Van een collega', '1.2.2[0]': 'Iets anders' })
    await nextTick()
    expect(prefill).toHaveBeenCalledOnce()
    put(FormType.DPIA, { '1.1': '' })
    await nextTick()
    expect(prefill).toHaveBeenCalledOnce()
    answerStore.removeAnswer('1.1')
    await nextTick()
    expect(prefill).toHaveBeenCalledTimes(2)
  })
})
