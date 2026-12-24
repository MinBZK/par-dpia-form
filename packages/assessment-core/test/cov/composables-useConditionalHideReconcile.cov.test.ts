import { describe, it, expect, beforeEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useTaskStore } from '../../src/stores/tasks'
import { useAnswerStore } from '../../src/stores/answers'
import { useConditionalHideReconcile } from '../../src/composables/useConditionalHideReconcile'
import { FormType, type Task } from '../../src/models/dpia'

const showsOn = (id: string, value: unknown = true) =>
  [{ type: 'conditional', action: 'show', condition: { id, operator: 'equals', value } }]

const tree = [
  {
    id: '1',
    task: 'Sectie 1',
    type: ['task_group'],
    tasks: [
      { id: '1.1', task: 'Schakelaar', type: ['radio_option'] },
      // Before the question it depends on, so putting back takes a second round.
      { id: '1.2', task: 'Achter de keten', type: ['text_input'], dependencies: showsOn('1.3') },
      { id: '1.3', task: 'Keten', type: ['radio_option'], dependencies: showsOn('1.1') },
      { id: '1.4', task: 'Vrij', type: ['text_input'] },
    ],
  },
  {
    id: '2',
    task: 'Sectie 2',
    type: ['task_group'],
    tasks: [
      {
        id: '2.1',
        task: 'Herhaalbaar',
        type: ['task_group'],
        repeatable: true,
        tasks: [
          { id: '2.1.1', task: 'Schakelaar', type: ['radio_option'] },
          { id: '2.1.2', task: 'Toelichting', type: ['text_input'], dependencies: showsOn('2.1.1') },
        ],
      },
    ],
  },
  {
    id: '3',
    task: 'Sectie 3',
    type: ['task_group'],
    tasks: [
      { id: '3.1', task: 'Schakelaar', type: ['radio_option'] },
      { id: '3.2', task: 'Andere schakelaar', type: ['radio_option'] },
      { id: '3.3', task: 'Achter allebei', type: ['text_input'], dependencies: [...showsOn('3.1'), ...showsOn('3.2')] },
      {
        id: '3.4', task: 'Neemt opties over', type: ['text_input'],
        dependencies: [{ type: 'source_options', condition: { id: '1.4' } }, ...showsOn('3.1')],
      },
    ],
  },
] as unknown as Task[]

const EARLIER = '2026-01-01T00:00:00Z'

describe('useConditionalHideReconcile', () => {
  let taskStore: ReturnType<typeof useTaskStore>
  let answerStore: ReturnType<typeof useAnswerStore>
  let answerQuestion: ReturnType<typeof useConditionalHideReconcile>['answerQuestion']

  const stored = () => answerStore.answers[FormType.DPIA]
  const put = (answers: Record<string, string>) => {
    for (const [id, value] of Object.entries(answers)) stored()[id] = { value, lastEditedAt: EARLIER }
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    taskStore = useTaskStore()
    answerStore = useAnswerStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    answerStore.setActiveNamespace(FormType.DPIA)
    taskStore.init(tree, true)
    answerQuestion = useConditionalHideReconcile().answerQuestion
  })

  it('only stores an answer that no other question depends on', () => {
    put({ '1.1': 'false', '1.3': 'true' })
    answerQuestion('1.4', 'Tekst')
    expect(stored()['1.4'].value).toBe('Tekst')
    expect(Object.keys(stored())).toEqual(['1.1', '1.3', '1.4'])
  })

  it('takes out a chain and puts it back, whatever order it was stored in', () => {
    put({ '1.2': 'Uitleg', '1.1': 'true', '1.3': 'true' })
    answerQuestion('1.1', 'false')
    expect(Object.keys(stored())).toEqual(['1.1'])

    answerQuestion('1.1', 'true')
    expect(stored()['1.2']).toEqual({ value: 'Uitleg', lastEditedAt: EARLIER })
    expect(stored()['1.3']).toEqual({ value: 'true', lastEditedAt: EARLIER })
  })

  it('leaves what was hidden already, unless its own question is answered', () => {
    taskStore.addRepeatableTaskInstance('2.1', '2')
    put({ '1.1': 'false', '1.3': 'true', '2.1.1[0]': 'false', '2.1.2[0]': 'Een', '2.1.1[1]': 'false', '2.1.2[1]': 'Twee' })
    answerQuestion('2.1.1[1]', 'false')
    expect(Object.keys(stored())).toEqual(['1.1', '1.3', '2.1.1[0]', '2.1.2[0]', '2.1.1[1]'])

    answerQuestion('1.1', 'false')
    expect(stored()).not.toHaveProperty(['1.3'])
    expect(stored()['2.1.2[0]'].value).toBe('Een')
  })

  it('puts nothing back over a newer answer, in an emptied question or in another row', () => {
    put({ '2.1.1[0]': 'true', '2.1.2[0]': 'Oud' })
    answerQuestion('2.1.1[0]', 'false')
    put({ '2.1.2[0]': 'Nieuw' })
    answerQuestion('2.1.1[0]', 'true')
    expect(stored()['2.1.2[0]'].value).toBe('Nieuw')

    answerQuestion('2.1.1[0]', 'false')
    put({ '2.1.1[0]': 'true' })
    answerQuestion('1.1', 'true')
    answerQuestion('2.1.1[0]', 'false')
    answerQuestion('2.1.1[0]', 'true')
    expect(stored()).not.toHaveProperty(['2.1.2[0]'])

    put({ '2.1.2[0]': 'Oude rij' })
    answerQuestion('2.1.1[0]', 'false')
    taskStore.removeRepeatableTaskInstance('2.1[0]')
    taskStore.addRepeatableTaskInstance('2.1', '2')
    answerQuestion('2.1.1[0]', 'true')
    expect(stored()).not.toHaveProperty(['2.1.2[0]'])
  })

  it('forgets an answer once somebody else answered the question that hid it', () => {
    put({ '1.1': 'true', '1.3': 'true', '1.2': 'Oud' })
    answerQuestion('1.3', 'false')
    answerQuestion('1.1', 'false')
    put({ '1.1': 'false' })
    answerQuestion('1.1', 'true')
    expect(Object.keys(stored())).toEqual(['1.1'])

    answerQuestion('1.3', 'true')
    expect(stored()).not.toHaveProperty(['1.2'])
  })

  it('takes only a condition for one, not another way to depend on the question', () => {
    put({ '3.1': 'false', '3.4': 'Verborgen' })
    answerQuestion('1.4', 'Tekst')
    expect(stored()['3.4'].value).toBe('Verborgen')
  })

  it('puts nothing in a question that somebody else showed in another way', () => {
    put({ '3.1': 'true', '3.2': 'true', '3.3': 'Oud' })
    answerQuestion('3.1', 'false')
    put({ '3.2': 'false' })
    answerQuestion('3.1', 'true')
    put({ '3.2': 'true' })
    answerQuestion('1.1', 'true')
    expect(stored()).not.toHaveProperty(['3.3'])
  })
})
