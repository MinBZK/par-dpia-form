import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { effectScope, nextTick, type EffectScope } from 'vue'
import { useConditionalHideReconcile } from '../src/composables/useConditionalHideReconcile'
import { type HostWrites } from '../src/injectionKeys'
import { FormType } from '../src/models/dpia'
import { type PersistenceProvider } from '../src/persistence'
import { useAnswerStore, type AnswerValue } from '../src/stores/answers'
import { useTaskStore } from '../src/stores/tasks'
import { EARLIER, initStores, mountDpia, openForm, put } from './helpers/forms'

const TRIGGER = '2.1.6[0]'
const ANSWERS = { [TRIGGER]: 'true', '2.1.7[0]': 'Bron', '2.1.8[0]': 'Dienst' }

let taskStore: ReturnType<typeof useTaskStore>
let answerStore: ReturnType<typeof useAnswerStore>
let wrapper: VueWrapper | undefined
const putBack = vi.fn<NonNullable<HostWrites['hiddenAnswers']>['putBack']>()
const onHidden = vi.fn<NonNullable<HostWrites['hiddenAnswers']>['onHidden']>()

beforeEach(() => {
  putBack.mockReset()
  onHidden.mockReset()
  initStores()
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
  wrapper = undefined
  return () => wrapper?.unmount()
})

const stored = () => answerStore.answers[FormType.DPIA]
const arrive = (answers: Record<string, AnswerValue>) => {
  put(FormType.DPIA, answers)
  return flushPromises()
}

async function open(answers: Record<string, AnswerValue> = ANSWERS, persistence: Partial<PersistenceProvider> = {}) {
  wrapper = await mountDpia(answers, { removesHiddenAnswers: true, ...persistence }, { hiddenAnswers: { putBack, onHidden } })
  taskStore.setRootTask('2')
  await nextTick()
}

const choose = (value: string) => {
  wrapper!.get(`nldd-radio-button-group[name="group-2.1.6-${TRIGGER}"]`).element
    .dispatchEvent(new CustomEvent('change', { detail: { value } }))
  return flushPromises()
}

const BACK = [
  ['2.1.7[0]', { value: 'Bron', lastEditedAt: EARLIER }],
  ['2.1.8[0]', { value: 'Dienst', lastEditedAt: EARLIER }],
]

describe('an answer that the user of this form hid', () => {
  it('goes back by the host alone when the user shows its question again', async () => {
    await open()
    await choose('false')
    expect(Object.keys(stored())).toEqual([TRIGGER])
    expect(onHidden).not.toHaveBeenCalled()

    await choose('true')
    expect(putBack.mock.calls).toEqual(BACK)
    expect(Object.keys(stored())).toEqual([TRIGGER])

    // Given back is given back.
    await choose('false')
    await choose('true')
    expect(putBack).toHaveBeenCalledTimes(2)
  })

  it('is out of the store while its editor is still bound', async () => {
    const end = vi.fn()
    wrapper = await mountDpia({ '15.1.1': 'true', '15.1.2': 'Uitleg' }, { removesHiddenAnswers: true }, {
      hiddenAnswers: { putBack, onHidden }, bindText: (_editor, id) => () => end(id),
    })
    taskStore.setRootTask('15')
    await nextTick()
    end.mockClear()
    wrapper.get('nldd-radio-button-group[name="group-15.1.1-15.1.1"]').element
      .dispatchEvent(new CustomEvent('change', { detail: { value: 'false' } }))
    expect(stored()).not.toHaveProperty(['15.1.2'])
    expect(end).not.toHaveBeenCalled()
    await nextTick()
    expect(end.mock.calls).toEqual([['15.1.2']])
  })

  it('goes back when somebody else shows its question again', async () => {
    await open()
    await choose('false')
    await arrive({ '3.1.1[0]': 'Iets anders' })
    expect(putBack).not.toHaveBeenCalled()
    await arrive({ [TRIGGER]: 'true' })
    expect(putBack.mock.calls).toEqual(BACK)
  })

  it('goes back when somebody else has hidden its question as well', async () => {
    await open()
    await choose('false')
    await arrive({ [TRIGGER]: 'false' })
    await choose('true')
    expect(putBack.mock.calls).toEqual(BACK)
  })

  it('goes to the host as well when somebody else has answered the question', async () => {
    await open()
    await choose('false')
    await arrive({ [TRIGGER]: 'true', '2.1.7[0]': 'Van een collega' })
    expect(putBack.mock.calls).toEqual(BACK)
    expect(stored()['2.1.7[0]'].value).toBe('Van een collega')
  })

  it('goes back without a value as well, before the question asks for a pre-fill', async () => {
    const prefill = vi.fn()
    openForm(FormType.PRE_SCAN)
    put(FormType.PRE_SCAN, { '1.2.1': 'true', '1.2.2': ['Genetische gegevens'] })
    wrapper = await mountDpia({ '12.1.1': 'true', '12.1.2.4[0]': '' }, { removesHiddenAnswers: true }, {
      hiddenAnswers: { putBack, onHidden }, prefill,
    })
    taskStore.setRootTask('12')
    await flushPromises()
    expect(prefill).not.toHaveBeenCalled()

    const chooseSpecial = (value: string) => {
      wrapper!.get('nldd-radio-button-group[name="group-12.1.1-12.1.1"]').element
        .dispatchEvent(new CustomEvent('change', { detail: { value } }))
      return flushPromises()
    }
    await chooseSpecial('false')
    await chooseSpecial('true')
    expect(putBack.mock.calls).toEqual([['12.1.2.4[0]', { value: '', lastEditedAt: EARLIER }]])
    expect(prefill.mock.calls).toEqual([['12.1.2.4[0]', 'Genetische gegevens']])
    expect(putBack.mock.invocationCallOrder[0]).toBeLessThan(prefill.mock.invocationCallOrder[0])
  })

  it('has no place to go back to when its row is another one', async () => {
    await open()
    await choose('false')
    taskStore.removeRepeatableTaskInstance('2.1[0]')
    taskStore.addRepeatableTaskInstance('2.1', '2', 0)
    await arrive({ [TRIGGER]: 'true' })
    expect(putBack).not.toHaveBeenCalled()
  })
})

describe('an answer that still stands where a change from outside hides its question', () => {
  it('is named to the host while its question is on screen', async () => {
    await open()
    const onScreen: boolean[] = []
    onHidden.mockImplementation((id) => { onScreen.push(wrapper!.html().includes(id)) })
    await arrive({ [TRIGGER]: 'false' })
    expect(onHidden.mock.calls).toEqual([['2.1.7[0]', TRIGGER], ['2.1.8[0]', TRIGGER]])
    expect(onScreen).toEqual([true, true])
    expect(wrapper!.html()).not.toContain('2.1.7[0]')
    expect(stored()['2.1.7[0]'].value).toBe('Bron')

    // Once, and again only after it has been shown.
    await arrive({ [TRIGGER]: '' })
    expect(onHidden).toHaveBeenCalledTimes(2)
    await arrive({ [TRIGGER]: 'true' })
    expect(putBack).not.toHaveBeenCalled()
    await arrive({ [TRIGGER]: 'false' })
    expect(onHidden).toHaveBeenCalledTimes(4)
  })

  it('is named as well when the store is changed in place', async () => {
    await open()
    stored()[TRIGGER].value = 'false'
    await nextTick()
    expect(onHidden.mock.calls).toEqual([['2.1.7[0]', TRIGGER], ['2.1.8[0]', TRIGGER]])
  })

  it('is left out where there is nothing in it, and so is one that was hidden at the start', async () => {
    await open({ ...ANSWERS, '2.1.7[0]': '', '2.1.8[0]': [], '12.1.1': 'false', '12.1.2.5[0]': 'Land' })
    await arrive({ [TRIGGER]: 'false', '12.1.1': 'null' })
    expect(onHidden).not.toHaveBeenCalled()
  })

  it('is named with the answer that hid it, among several that changed', async () => {
    await open({ ...ANSWERS, '12.1.1': 'true', '12.1.2.5[0]': 'Land', '17.1.4[0]': 'laag' })
    delete stored()['12.1.1']
    await arrive({ [TRIGGER]: 'false', '17.1.4[0]': 'hoog' })
    expect(onHidden.mock.calls).toEqual([
      ['2.1.7[0]', TRIGGER], ['2.1.8[0]', TRIGGER], ['12.1.2.5[0]', '12.1.1'],
    ])
  })

  it('is nobody to tell about where the form removes nothing', async () => {
    await open(ANSWERS, { removesHiddenAnswers: false })
    await arrive({ [TRIGGER]: 'false' })
    expect(onHidden).not.toHaveBeenCalled()
  })
})

describe('a question that waits for an answer that was hidden itself', () => {
  const stored = () => answerStore.answers[FormType.IAMA]
  const arrive = (answers: Record<string, AnswerValue>) => {
    put(FormType.IAMA, answers)
    return nextTick()
  }
  let scope: EffectScope
  let answerQuestion: ReturnType<typeof useConditionalHideReconcile>['answerQuestion']

  beforeEach(async () => {
    openForm(FormType.IAMA)
    put(FormType.IAMA, { '1.3.1': 'false', '1.3.2': 'true', '1.3.4': 'Uitleg' })
    scope = effectScope()
    scope.run(() => {
      const hiding = useConditionalHideReconcile({ putBack, onHidden })
      answerQuestion = hiding.answerQuestion
      hiding.watchOtherWrites()
    })
    return () => scope.stop()
  })

  it('gets its answer back in one go, before the host has stored the first', () => {
    answerQuestion('1.3.1', 'true')
    expect(Object.keys(stored())).toEqual(['1.3.1'])
    answerQuestion('1.3.1', 'false')
    expect(putBack.mock.calls.map(([id]) => id)).toEqual(['1.3.2', '1.3.4'])
  })

  it('gets it back later when somebody else has answered the first', async () => {
    answerQuestion('1.3.1', 'true')
    await arrive({ '1.3.1': 'false', '1.3.2': 'false' })
    expect(putBack.mock.calls.map(([id]) => id)).toEqual(['1.3.2'])
    await arrive({ '1.3.2': 'true' })
    expect(putBack.mock.calls.map(([id]) => id)).toEqual(['1.3.2', '1.3.4'])
  })

  it('is hidden by the first of the two', async () => {
    delete stored()['1.3.2']
    await arrive({ '1.3.1': 'true' })
    expect(onHidden.mock.calls).toEqual([['1.3.4', '1.3.1']])
  })
})
