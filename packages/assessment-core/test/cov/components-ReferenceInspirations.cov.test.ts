import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ReferenceInspirations from '../../src/components/ReferenceInspirations.vue'
import { useTaskStore, type FlatTask } from '../../src/stores/tasks'
import { useAnswerStore } from '../../src/stores/answers'
import { useSchemaStore } from '../../src/stores/schemas'
import { FormType, type Task } from '../../src/models/dpia'

let taskStore: ReturnType<typeof useTaskStore>
let answerStore: ReturnType<typeof useAnswerStore>

beforeEach(() => {
  setActivePinia(createPinia())
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
  useSchemaStore()
  taskStore.setActiveNamespace(FormType.DPIA)
  answerStore.setActiveNamespace(FormType.DPIA)
})

describe('ReferenceInspirations.vue', () => {
  it('renders every answered repeatable source entry inline at the target field', () => {
    taskStore.init(
      [
        {
          id: '6',
          task: 'Betrokken partijen',
          type: ['task_group'],
          repeatable: false,
          references: {
            AIIA: [{
              id: '1.3.2',
              type: 'inspiration',
              message: 'Use the entered parties as inspiration.',
            }],
          },
          tasks: [
            {
              id: '6.1',
              task: 'Betrokken partij',
              type: ['task_group'],
              repeatable: true,
              tasks: [
                {
                  id: '6.1.1',
                  task: 'Naam',
                  type: ['open_text'],
                  repeatable: false,
                },
              ],
            },
          ],
        },
      ] as unknown as Task[],
      true,
    )
    taskStore.addRepeatableTaskInstance('6.1', '6')
    answerStore.setAnswer('6.1.1[0]', 'Partij A')
    answerStore.setAnswer('6.1.1[1]', 'Partij B')

    taskStore.setActiveNamespace(FormType.AIIA)
    answerStore.setActiveNamespace(FormType.AIIA)
    taskStore.init(
      [{ id: '1.3.2', task: 'Gebruikers', type: ['open_text'] }] as unknown as Task[],
      true,
    )

    const target = taskStore.getTasksFromNamespace(FormType.AIIA)['1.3.2']
    const wrapper = mount(ReferenceInspirations, { props: { task: target } })

    expect(wrapper.findAll('.rvo-alert--info')).toHaveLength(1)
    const alertText = wrapper.text()
    expect(alertText.indexOf('Use the entered parties as inspiration.'))
      .toBeLessThan(alertText.indexOf('Inspiratie uit'))
    expect(wrapper.text()).toContain('vraag 6.1.1, invoer 1 (Naam)')
    expect(wrapper.text()).toContain('vraag 6.1.1, invoer 2 (Naam)')
    expect(wrapper.text()).toContain('Partij A')
    expect(wrapper.text()).toContain('Partij B')
    expect(alertText.indexOf('Use the entered parties as inspiration.'))
      .toBeLessThan(alertText.indexOf('Partij A'))
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('renders nothing when the target field has no inspiration references', () => {
    taskStore.init(
      [{ id: '1.3.2', task: 'Gebruikers', type: ['open_text'] }] as unknown as Task[],
      true,
    )
    const target = taskStore.getTasksFromNamespace(FormType.DPIA)['1.3.2'] as FlatTask

    const wrapper = mount(ReferenceInspirations, { props: { task: target } })

    expect(wrapper.find('.rvo-alert').exists()).toBe(false)
  })
})
