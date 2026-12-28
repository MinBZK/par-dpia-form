import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useTaskStore } from '../../src/stores/tasks'
import { FormType, type Task } from '../../src/models/dpia'
import TaskItem from '../../src/components/task/TaskItem.vue'

const taskTree: Task[] = [
  {
    id: '1',
    task: 'Hoofdtaak',
    type: ['task_group'],
    tasks: [
      {
        id: '1.1',
        task: 'Wat is de naam van het project?',
        type: ['text'],
        description: 'Geef de officiële projectnaam op.',
      },
    ],
  },
]

const FormFieldStub = {
  name: 'FormField',
  props: ['task', 'instanceId', 'label', 'description'],
  template: '<div class="form-field-stub" />',
}

function mountTaskItem(props: Record<string, unknown>) {
  return mount(TaskItem, {
    props,
    global: {
      stubs: { FormField: FormFieldStub },
    },
  })
}

describe('TaskItem.vue', () => {
  let taskStore: ReturnType<typeof useTaskStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    taskStore.init(taskTree, true)
  })

  it('renders the form field in a plain wrapper, not in an unnamed group', () => {
    const wrapper = mountTaskItem({ taskId: '1.1', instanceId: '1.1[0]' })

    expect(wrapper.find('.task-fieldset').exists()).toBe(true)
    expect(wrapper.find('div.task-fieldset__content').exists()).toBe(true)
    expect(wrapper.find('fieldset').exists()).toBe(false)
    expect(wrapper.find('[role="group"]').exists()).toBe(false)
    expect(wrapper.findComponent(FormFieldStub).exists()).toBe(true)
  })

  it('forwards the resolved task and label, and passes the description when showDescription is true', () => {
    const wrapper = mountTaskItem({
      taskId: '1.1',
      instanceId: '1.1[0]',
      showDescription: true,
    })

    const field = wrapper.findComponent(FormFieldStub)
    expect(field.props('task')).toEqual(taskStore.taskById('1.1'))
    expect(field.props('instanceId')).toBe('1.1[0]')
    expect(field.props('label')).toBe('Wat is de naam van het project?')
    expect(field.props('description')).toBe('Geef de officiële projectnaam op.')
  })

  it('passes an empty description when showDescription is false', () => {
    const wrapper = mountTaskItem({
      taskId: '1.1',
      instanceId: '1.1[0]',
      showDescription: false,
    })

    expect(wrapper.findComponent(FormFieldStub).props('description')).toBe('')
  })

  it('passes an empty description when showDescription is omitted (undefined prop)', () => {
    const wrapper = mountTaskItem({ taskId: '1.1', instanceId: '1.1[0]' })

    expect(wrapper.findComponent(FormFieldStub).props('description')).toBe('')
  })

  it('throws via taskById when the taskId does not exist', () => {
    expect(() => mountTaskItem({ taskId: 'does-not-exist', instanceId: 'x[0]' })).toThrow(
      'Task with id does-not-exist not found',
    )
  })
})
