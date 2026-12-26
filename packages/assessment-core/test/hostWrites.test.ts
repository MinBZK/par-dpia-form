import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { h, nextTick } from 'vue'
import FormField from '../src/components/task/FormField.vue'
import { HOST_WRITES_KEY, type HostWrites } from '../src/injectionKeys'
import { FormType } from '../src/models/dpia'
import { useAnswerStore } from '../src/stores/answers'
import { useTaskStore, type FlatTask } from '../src/stores/tasks'

// The design system is a stub here. Vue writes a property where the element has
// one and an attribute otherwise, and `value` is a property of the real editor.
class TextEditor extends HTMLElement {
  value = ''
  toggleBold = vi.fn()
}
customElements.define('nldd-text-editor', TextEditor)

let taskStore: ReturnType<typeof useTaskStore>
let answerStore: ReturnType<typeof useAnswerStore>

beforeEach(() => {
  setActivePinia(createPinia())
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
  taskStore.setActiveNamespace(FormType.DPIA)
  answerStore.setActiveNamespace(FormType.DPIA)
})

type Shown = { id: string; type?: string; label?: string } | null

// The page around a question, that shows another one or none.
const Page = (props: { shown: Shown }) => props.shown && h(FormField, {
  task: { id: props.shown.id, task: '', type: [props.shown.type ?? 'open_text'], parentId: null, childrenIds: [] } as unknown as FlatTask,
  instanceId: props.shown.id,
  label: props.shown.label ?? 'Vraag',
})
Page.props = ['shown']

async function open(shown: Shown, host: HostWrites) {
  const wrapper = mount(Page, {
    props: { shown },
    global: { provide: { [HOST_WRITES_KEY as symbol]: host } },
    attachTo: document.body,
  })
  await nextTick()
  return wrapper
}

describe('the text of an open question that a host binds', () => {
  let log: string[]
  const bindText: HostWrites['bindText'] = (editor, instanceId) => {
    log.push(`bind ${instanceId}, ${editor.isConnected ? 'in the page' : 'loose'}, "${editor.value}"`)
    editor.value = `Tekst van ${instanceId}`
    return () => log.push(`end ${instanceId}, ${editor.isConnected ? 'in the page' : 'loose'}`)
  }

  beforeEach(() => { log = [] })

  it('goes between the editor and the store by the host alone, until the question leaves', async () => {
    answerStore.setAnswer('1.1', 'Tekst in de store')
    const wrapper = await open({ id: '1.1' }, { bindText })
    const editor = wrapper.get('nldd-text-editor').element as TextEditor
    expect(log).toEqual(['bind 1.1, in the page, ""'])

    answerStore.setAnswer('1.1', 'Tekst van een collega')
    await wrapper.setProps({ shown: { id: '1.1', label: 'Een ander label' } })
    expect(editor.getAttribute('accessible-label')).toBe('Een ander label')
    expect(editor.value).toBe('Tekst van 1.1')

    editor.dispatchEvent(new CustomEvent('input', { detail: { value: 'Getypt' } }))
    expect(answerStore.getAnswer('1.1')).toBe('Tekst van een collega')

    await wrapper.setProps({ shown: null })
    expect(log.slice(1)).toEqual(['end 1.1, in the page'])
    wrapper.unmount()
  })

  it('is bound anew when the same editor shows another question', async () => {
    const wrapper = await open({ id: '1.1' }, { bindText })
    const editor = wrapper.get('nldd-text-editor').element

    await wrapper.setProps({ shown: { id: '4' } })
    expect(wrapper.get('nldd-text-editor').element).toBe(editor)
    expect(log.slice(1)).toEqual(['end 1.1, in the page', 'bind 4, in the page, "Tekst van 1.1"'])

    // A question of another kind has no text to bind.
    await wrapper.setProps({ shown: { id: '5', type: 'text_input' } })
    expect(log.slice(3)).toEqual(['end 4, loose'])
    wrapper.unmount()
    expect(log).toHaveLength(4)
  })

  it('leaves the toolbar on the editor', async () => {
    const wrapper = await open({ id: '1.1' }, { bindText })
    wrapper.get('nldd-segmented-control').element
      .dispatchEvent(new CustomEvent('change', { detail: { values: ['bold'] } }))
    expect((wrapper.get('nldd-text-editor').element as TextEditor).toggleBold).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})
