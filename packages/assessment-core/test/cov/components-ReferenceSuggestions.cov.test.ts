import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ReferenceSuggestions from '../../src/components/ReferenceSuggestions.vue'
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

// Seed a DPIA form whose source task (3.2) has a self pre-view reference to the
// target task (3.1), then return the target FlatTask the component renders for.
function seedSuggestionForTarget(sourceAnswer: unknown, type = 'text_input'): FlatTask {
  taskStore.init(
    [
      { id: '3.1', task: 'Doel', type: ['text_input'] },
      {
        id: '3.2',
        task: 'Bron',
        type: [type],
        references: { DPIA: [{ id: '3.1', type: 'pre-view' }] },
      },
    ] as unknown as Task[],
    true,
  )
  answerStore.setAnswer('3.2', sourceAnswer as never)
  return taskStore.getTasksFromNamespace(FormType.DPIA)['3.1']
}

function mountFor(task: FlatTask) {
  return mount(ReferenceSuggestions, { props: { task } })
}

describe('ReferenceSuggestions.vue', () => {
  it('renders nothing when there are no suggestions for the task', () => {
    taskStore.init([{ id: '1.1', task: 'Solo', type: ['text_input'] }] as unknown as Task[], true)
    const task = taskStore.getTasksFromNamespace(FormType.DPIA)['1.1']

    const wrapper = mountFor(task)
    expect(wrapper.find('nldd-banner').exists()).toBe(false)
  })

  it('renders a warning banner with the source task id, title and answer', () => {
    const target = seedSuggestionForTarget('Eerder antwoord')

    const wrapper = mountFor(target)
    const banner = wrapper.find('nldd-banner')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('variant')).toBe('warning')
    expect(banner.attributes('text')).toBe('Suggestie uit antwoord op vraag 3.2 - Bron:')
    expect(banner.attributes('supporting-text')).toBe('Eerder antwoord')
  })

  it('formats an array answer as a comma-separated string', () => {
    const target = seedSuggestionForTarget(['Optie A', 'Optie B'])

    const wrapper = mountFor(target)
    expect(wrapper.find('nldd-banner').attributes('supporting-text')).toBe('Optie A, Optie B')
  })

  it('formats the string "true" as "Ja"', () => {
    const target = seedSuggestionForTarget('true')

    const wrapper = mountFor(target)
    expect(wrapper.find('nldd-banner').attributes('supporting-text')).toBe('Ja')
  })

  it('formats the string "false" as "Nee"', () => {
    const target = seedSuggestionForTarget('false')

    const wrapper = mountFor(target)
    expect(wrapper.find('nldd-banner').attributes('supporting-text')).toBe('Nee')
  })

  it('formats a non-string, non-array answer (image object) as an empty string', () => {
    // An ImageValue object is neither array nor string -> formatAnswer returns ''.
    const target = seedSuggestionForTarget({ data: 'data:image/png;base64,AAA', title: 'foto' })

    const wrapper = mountFor(target)
    // The banner still renders (there is a suggestion), but the answer text is empty.
    const banner = wrapper.find('nldd-banner')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('supporting-text')).toBe('')
  })

  it('formats the answer to an open text field inside the banner', () => {
    const wrapper = mountFor(seedSuggestionForTarget('- een\n- twee', 'open_text'))

    const banner = wrapper.find('nldd-banner')
    expect(banner.attributes('supporting-text')).toBeUndefined()
    const editor = banner.find('nldd-rich-text-editor')
    expect(editor.attributes('value')).toBe('- een\n- twee')
    expect(editor.attributes('readonly')).toBeDefined()
    expect(editor.attributes('accessible-label')).toBe('Antwoord op vraag 3.2')
  })
})
