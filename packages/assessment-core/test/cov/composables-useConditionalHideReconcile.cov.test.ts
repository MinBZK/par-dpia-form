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
  let choices: ReturnType<typeof useConditionalHideReconcile>
  // A user who says yes to everything.
  const answerQuestion = (id: string, value: string) => {
    if (!choices.answerQuestion(id, value)) choices.confirmChoice()
  }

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
    choices = useConditionalHideReconcile()
  })

  it('only stores an answer that no other question depends on', () => {
    put({ '1.1': 'false', '1.3': 'true' })
    answerQuestion('1.4', 'Tekst')
    expect(stored()['1.4'].value).toBe('Tekst')
    expect(Object.keys(stored())).toEqual(['1.1', '1.3', '1.4'])
  })

  it('takes out a chain for good, whatever order it was stored in', () => {
    put({ '1.2': 'Uitleg', '1.1': 'true', '1.3': 'true' })
    answerQuestion('1.1', 'false')
    expect(Object.keys(stored())).toEqual(['1.1'])

    answerQuestion('1.1', 'true')
    answerQuestion('1.3', 'true')
    expect(Object.keys(stored())).toEqual(['1.1', '1.3'])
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

  it('takes only a condition for one, not another way to depend on the question', () => {
    put({ '3.1': 'false', '3.4': 'Verborgen' })
    answerQuestion('1.4', 'Tekst')
    expect(stored()['3.4'].value).toBe('Verborgen')
  })

  it('stores nothing before the user confirms, and names what goes', () => {
    put({ '1.1': 'true', '1.3': 'true', '1.2': 'Uitleg' })
    const before = JSON.stringify(stored())
    expect(choices.answerQuestion('1.1', 'false')).toBe(false)
    expect(JSON.stringify(stored())).toBe(before)
    expect(choices.impact.value).toEqual({
      total: 2,
      bySection: [{ sectionId: '1', sectionLabel: 'Sectie 1. Sectie 1', count: 2, fieldNames: ['Achter de keten', 'Keten'] }],
    })

    choices.cancelChoice()
    expect(choices.pendingChoice.value).toBeNull()
    expect(JSON.stringify(stored())).toBe(before)

    choices.answerQuestion('1.1', 'false')
    choices.confirmChoice()
    choices.confirmChoice()
    expect(choices.pendingChoice.value).toBeNull()
    expect(Object.keys(stored())).toEqual(['1.1'])
  })

  it('does not ask when nothing was filled in behind the question', () => {
    put({ '1.1': 'true', '1.3': '' })
    expect(choices.answerQuestion('1.1', 'false')).toBe(true)
    expect(choices.pendingChoice.value).toBeNull()
    expect(Object.keys(stored())).toEqual(['1.1'])
  })

  describe('a colleague changed something behind the dialog, so the choice is dropped:', () => {
    beforeEach(() => {
      taskStore.addRepeatableTaskInstance('2.1', '2')
      put({ '2.1.1[1]': 'true', '2.1.2[1]': 'Tekst' })
      choices.answerQuestion('2.1.1[1]', 'false')
    })

    it.each<[string, () => void]>([
      ['another text', () => put({ '2.1.2[1]': 'Nieuwere tekst' })],
      ['no text any more', () => { delete stored()['2.1.2[1]'] }],
      ['another answer to the question', () => put({ '2.1.1[1]': '' })],
      ['another row with this number', () => { taskStore.getInstanceById('2.1.1[1]')!.groupId = 'collega' }],
      ['the row is gone', () => {
        taskStore.removeRepeatableTaskInstance('2.1[1]')
        delete stored()['2.1.1[1]']
        delete stored()['2.1.2[1]']
      }],
    ])('%s', (_name, change) => {
      change()
      const theirs = JSON.stringify(stored())
      choices.confirmChoice()
      expect(JSON.stringify(stored())).toBe(theirs)
      expect(choices.pendingChoice.value).toBeNull()
    })

    it('but not when a merge only wrote the same answers again, in another order', () => {
      put({ '1.1': 'true', '1.3': 'true', '1.2': 'Uitleg' })
      choices.answerQuestion('1.1', 'false')
      for (const id of ['1.3', '1.1']) {
        const { value } = stored()[id]
        delete stored()[id]
        stored()[id] = { lastEditedAt: EARLIER, value }
      }
      choices.confirmChoice()
      expect(stored()['1.1'].value).toBe('false')
      expect(stored()).not.toHaveProperty(['1.2'])
    })
  })
})
