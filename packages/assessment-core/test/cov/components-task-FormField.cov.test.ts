import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, ref } from 'vue'
import { useTaskStore, type FlatTask } from '../../src/stores/tasks'
import { useAnswerStore } from '../../src/stores/answers'
import { FormType, type Task } from '../../src/models/dpia'
import FormField from '../../src/components/task/FormField.vue'
import { CONTENT_READONLY_KEY, FIELD_PRESENCE_KEY, type FieldPresence, type PresentPerson } from '../../src/injectionKeys'

function flatTask(overrides: Partial<FlatTask> = {}): FlatTask {
  return {
    id: '1.1',
    task: 'Een taak',
    type: ['text_input'],
    parentId: null,
    childrenIds: [],
    ...overrides,
  }
}

type MountProps = {
  task: FlatTask
  instanceId: string
  label?: string
  description?: string
}

function mountField(props: MountProps, readonly = false) {
  return mount(FormField, {
    props,
    global: {
      provide: { [CONTENT_READONLY_KEY as symbol]: ref(readonly) },
      // Stub ImageField to keep the image-upload component out of the mount.
      stubs: {
        ImageField: { name: 'ImageField', props: ['task', 'instanceId', 'label', 'description'], template: '<div class="image-field-stub" />' },
      },
    },
  })
}

// NLDD fields deliver their value via a CustomEvent with a detail payload.
function dispatchNlddInput(el: Element, value: string) {
  el.dispatchEvent(new CustomEvent('input', { detail: { value } }))
}

// nldd-segmented-control reports the newly chosen value in the change detail;
// the host is unregistered in jsdom, so the test dispatches it.
function chooseMode(el: Element, preview: boolean) {
  el.dispatchEvent(new CustomEvent('change', { detail: { value: preview ? 'lezen' : 'bewerken' } }))
}

describe('FormField.vue', () => {
  let taskStore: ReturnType<typeof useTaskStore>
  let answerStore: ReturnType<typeof useAnswerStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    taskStore = useTaskStore()
    answerStore = useAnswerStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    answerStore.setActiveNamespace(FormType.DPIA)
  })

  describe('label, description and open_text toggle', () => {
    it('renders the label and description blocks when provided', () => {
      const wrapper = mountField({
        task: flatTask(),
        instanceId: '1.1[0]',
        label: 'Mijn label',
        description: 'Mijn omschrijving',
      })
      const labelWrapper = wrapper.find('div.form-field__label')
      expect(labelWrapper.exists()).toBe(true)
      const label = labelWrapper.find('label')
      expect(label.exists()).toBe(true)
      expect(label.attributes('class')).toBeUndefined()
      expect(label.attributes('id')).toBe('label-1.1-1.1[0]')
      expect(label.element.innerHTML).toContain('Mijn label')
      const desc = wrapper.find('.form-field__description')
      expect(desc.exists()).toBe(true)
      expect(desc.attributes('id')).toBe('description-1.1-1.1[0]')
      expect(desc.element.innerHTML).toContain('Mijn omschrijving')
    })

    it('omits the label block entirely when no label is given', () => {
      const wrapper = mountField({ task: flatTask(), instanceId: '1.1[0]' })
      expect(wrapper.find('div.form-field__label').exists()).toBe(false)
      expect(wrapper.find('nldd-text-field').attributes('accessible-label')).toBeUndefined()
    })

    it('renders the open_text field as a text editor, with nothing to preview', async () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })

      // The editor shows the formatting while you type, so there is no
      // read/edit switch and no second rendering of the same text.
      const editor = wrapper.find('nldd-text-editor')
      expect(editor.exists()).toBe(true)
      // `embedded` is bare: the wrapper draws the frame, so the toolbar sits
      // inside it and the whole control takes one focus ring.
      expect(editor.attributes('embedded')).toBeDefined()
      expect(editor.attributes('rows')).toBe('5')
      expect(editor.attributes('resize')).toBe('auto')
      expect(editor.attributes('dir')).toBe('auto')
      expect(editor.attributes('input-id')).toBe('field-1.1-1.1[0]')

      // The read/edit switch is gone; the segmented controls still present
      // belong to the formatting toolbar, which has its own tests.
      expect(wrapper.find('.markdown-preview').exists()).toBe(false)
    })

    it('does not render an editor when the field is not open_text', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['text_input'] }),
        instanceId: '1.1',
        label: 'Naam',
      })
      expect(wrapper.find('nldd-text-editor').exists()).toBe(false)
    })
  })

  describe('text_input field', () => {
    it('renders the stored value and writes NLDD input events back to the store', async () => {
      answerStore.setAnswer('1.1[0]', 'bestaande waarde')
      const wrapper = mountField({
        task: flatTask({ type: ['text_input'] }),
        instanceId: '1.1[0]',
        label: 'Naam',
      })
      const field = wrapper.find('nldd-text-field')
      expect(field.exists()).toBe(true)
      expect(field.attributes('value')).toBe('bestaande waarde')
      expect(field.attributes('input-id')).toBe('field-1.1-1.1[0]')
      expect(field.attributes('dir')).toBe('auto')
      expect(field.attributes('accessible-label')).toBe('Naam')
      expect(field.attributes('aria-labelledby')).toBeUndefined()

      dispatchNlddInput(field.element, 'nieuwe waarde')
      expect(answerStore.getAnswer('1.1[0]')).toBe('nieuwe waarde')
      await nextTick()
      expect(field.attributes('value')).toBe('nieuwe waarde')
    })

    it('reads the value off the field when the input event carries no detail', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['text_input'] }),
        instanceId: '1.1[0]',
        label: 'Naam',
      })
      const host = wrapper.find('nldd-text-field').element as HTMLElement & { value?: string }
      host.value = 'getypt'
      host.dispatchEvent(new Event('input'))
      expect(answerStore.getAnswer('1.1[0]')).toBe('getypt')
    })
  })

  describe('open_text editor input', () => {
    it('renders the editor attributes and writes input back to the store', async () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })
      const field = wrapper.find('nldd-text-editor')
      expect(field.exists()).toBe(true)
      expect(field.attributes('input-id')).toBe('field-1.1-1.1[0]')
      expect(field.attributes('dir')).toBe('auto')
      expect(field.attributes('accessible-label')).toBe('Toelichting')
      expect(field.attributes('rows')).toBe('5')
      expect(field.attributes('resize')).toBe('auto')
      expect(field.attributes('value')).toBe('')

      dispatchNlddInput(field.element, 'regel een\nregel twee')
      expect(answerStore.getAnswer('1.1[0]')).toBe('regel een\nregel twee')
      await nextTick()
      expect(field.attributes('value')).toBe('regel een\nregel twee')
    })

    it('keeps the editor value attribute in sync with the store', async () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
        label: 'Toelichting',
      })
      const field = wrapper.find('nldd-text-editor')
      expect(field.attributes('value')).toBe('')

      answerStore.setAnswer('1.1[0]', 'nieuwe inhoud')
      await nextTick()
      expect(field.attributes('value')).toBe('nieuwe inhoud')
    })
  })

  describe('radio_option field', () => {
    it('renders a labelled radiogroup, marks the selected option and updates on change', async () => {
      answerStore.setAnswer('1.1[0]', 'ja')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          options: [
            { value: 'ja', label: 'Ja' },
            { value: 'nee', label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
        label: 'Akkoord?',
      })
      // Plain labels: the design system's group handles arrow keys and mutual
      // exclusion, so no hand-rolled radiogroup remains.
      const group = wrapper.find('nldd-radio-button-group')
      expect(group.exists()).toBe(true)
      expect(group.attributes('name')).toBe('group-1.1-1.1[0]')
      expect(group.attributes('accessible-labeled-by')).toBe('label-1.1-1.1[0]')
      expect(wrapper.find('div.form-field__choices').exists()).toBe(false)

      const radios = wrapper.findAll('nldd-radio-button-field')
      expect(radios).toHaveLength(2)
      expect(radios.map((r) => r.attributes('label'))).toEqual(['Ja', 'Nee'])
      expect(radios[0].attributes('checked')).toBeDefined()
      expect(radios[1].attributes('checked')).toBeUndefined()

      group.element.dispatchEvent(new CustomEvent('change', { detail: { value: 'nee' } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('1.1[0]')).toBe('nee')
    })

    it('omits aria-labelledby on the native fallback when there is no label', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          options: [
            { value: null, label: '<span class="aiv-definition">Onbekend</span>' },
            { value: 'ja', label: 'Ja' },
          ],
        }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.find('div.form-field__choices').attributes('aria-labelledby')).toBeUndefined()
    })

    it('ignores a group change without a value', async () => {
      answerStore.setAnswer('1.1[0]', 'ja')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          options: [
            { value: 'ja', label: 'Ja' },
            { value: 'nee', label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
      })
      // The group re-emits the field's change, so a payload-less duplicate must
      // not wipe the stored answer.
      await wrapper.find('nldd-radio-button-group').trigger('change')
      expect(answerStore.getAnswer('1.1[0]')).toBe('ja')
    })

    it('renders the design system group for a radio field without any options', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['radio_option'], options: undefined }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.find('nldd-radio-button-group').exists()).toBe(true)
      expect(wrapper.findAll('nldd-radio-button-field')).toHaveLength(0)
    })

    it('splits the control from the label when an option carries definition markup', async () => {
      answerStore.setAnswer('1.1[0]', 'ja')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          options: [
            { value: 'ja', label: '<span class="aiv-definition">Ja</span>' },
            { value: 'nee', label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
        label: 'Akkoord?',
      })
      // nldd-radio-button-field takes plain text only, so the bare control does
      // the drawing and the label stays in light DOM where markup renders.
      expect(wrapper.find('nldd-radio-button-group').exists()).toBe(false)
      expect(wrapper.find('div.form-field__choices').attributes('role')).toBe('radiogroup')

      const radios = wrapper.findAll('.form-field__choice nldd-radio-button')
      expect(radios).toHaveLength(2)
      expect(radios[0].attributes('checked')).toBeDefined()
      expect(radios[0].attributes('accessible-label')).toBe('Ja')

      radios[1].element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('1.1[0]')).toBe('nee')

      // A change reporting "unchecked" is the outgoing option; it must not clear.
      radios[0].element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('1.1[0]')).toBe('nee')
    })

    it('handles an option with a null/empty value and omits aria-labelledby without a label', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          options: [{ value: null, label: 'Onbekend' }],
        }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.findAll('nldd-radio-button-field')).toHaveLength(1)
      expect(wrapper.find('nldd-radio-button-group').attributes('accessible-labeled-by')).toBeUndefined()
    })
  })

  describe('select_option field', () => {
    it('renders the select slotted in an nldd-dropdown and writes the selection back to the store', async () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['select_option'],
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: '1.1[0]',
        label: 'Kies',
      })
      expect(wrapper.find('nldd-dropdown').exists()).toBe(true)
      const select = wrapper.find('nldd-dropdown select')
      expect(select.exists()).toBe(true)
      expect(select.attributes('id')).toBe('field-1.1-1.1[0]')
      expect(select.attributes('aria-labelledby')).toBe('label-1.1-1.1[0]')
      const options = wrapper.findAll('option')
      expect(options).toHaveLength(3)
      expect(options[0].text()).toBe('Selecteer een optie')

      await select.setValue('b')
      await select.trigger('input')
      expect(answerStore.getAnswer('1.1[0]')).toBe('b')
    })

    it('renders the option key fallback for a null value option without a label', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['select_option'],
          options: [{ value: null }],
        }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.findAll('option')).toHaveLength(2)
      expect(wrapper.find('select').attributes('aria-labelledby')).toBeUndefined()
    })
  })

  describe('checkbox_option field', () => {
    it('renders options from task.options and toggles selection on/off', async () => {
      answerStore.setAnswer('1.1[0]', ['email'])
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [
            { value: 'email', label: 'E-mail' },
            { value: 'telefoon', label: 'Telefoon' },
          ],
        }),
        instanceId: '1.1[0]',
        label: 'Gegevens',
      })
      expect(wrapper.find('div.form-field__choices').exists()).toBe(true)
      expect(wrapper.findAll('label.form-field__choice')).toHaveLength(2)
      const boxes = wrapper.findAll('.form-field__choice nldd-checkbox')
      expect(boxes).toHaveLength(2)
      expect(boxes[0].attributes('checked')).toBeDefined()
      expect(boxes[1].attributes('checked')).toBeUndefined()

            boxes[1].element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['email', 'telefoon'])

            boxes[0].element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['telefoon'])
    })

    it('starts from an empty array when there is no stored answer', async () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'x' }],
        }),
        instanceId: 'fresh[0]',
        label: 'Keuze',
      })
      const box = wrapper.find('.form-field__choice nldd-checkbox')
            box.element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('fresh[0]')).toEqual(['x'])
    })

    describe('click on the label text', () => {
      function mountChoice() {
        const wrapper = mountField({
          task: flatTask({
            type: ['checkbox_option'],
            valueType: 'string[]',
            options: [{ value: 'email', label: 'E-mail' }],
          }),
          instanceId: '1.1[0]',
        })
        return wrapper.find('.form-field__choice nldd-checkbox').element as HTMLElement & { toggle?: () => void }
      }

      it('toggles the checkbox when the click lands on the host itself', () => {
        const box = mountChoice()
        box.toggle = vi.fn()
        box.dispatchEvent(new MouseEvent('click'))
        expect(box.toggle).toHaveBeenCalledTimes(1)
      })

      it('leaves a click that starts elsewhere to the checkbox', () => {
        const box = mountChoice()
        box.toggle = vi.fn()
        const event = new MouseEvent('click')
        vi.spyOn(event, 'composedPath').mockReturnValue([document.createElement('input'), box])
        box.dispatchEvent(event)
        expect(box.toggle).not.toHaveBeenCalled()
      })

      it('does not throw on a host without toggle()', () => {
        const box = mountChoice()
        expect(() => box.dispatchEvent(new MouseEvent('click'))).not.toThrow()
      })
    })

    it('handles an option with a null value via safeString', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: null }],
        }),
        instanceId: '1.1[0]',
      })
      const box = wrapper.find('.form-field__choice nldd-checkbox')
      expect(box.exists()).toBe(true)
      // safeString(null) -> empty string; the field carries it as its value.
      expect(box.attributes('value')).toBe('')
    })
  })

  describe('checkbox_option with source options', () => {
    const sourceTaskTree: Task[] = [
      {
        id: '2',
        task: 'Bron',
        type: ['task_group'],
        repeatable: true,
        tasks: [{ id: '2.1', task: 'Categorie', type: ['text_input'] }],
      },
    ]

    it('renders checkboxes from getSourceOptions and reflects selection', async () => {
      taskStore.init(sourceTaskTree, true)
      answerStore.setAnswer('2.1[0]', 'Klanten')

      const checkboxTask = flatTask({
        id: '3.1',
        type: ['checkbox_option'],
        valueType: 'string[]',
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '2.1', operator: 'eq' } },
        ],
      })
      answerStore.setAnswer('3.1[0]', ['Klanten'])

      const wrapper = mountField({
        task: checkboxTask,
        instanceId: '3.1[0]',
        label: 'Categorieën',
      })
      // Source options are the reader's own free text: plain, so the design
      // system's field carries them.
      const boxes = wrapper.findAll('nldd-checkbox-field')
      expect(boxes).toHaveLength(1)
      expect(boxes[0].attributes('checked')).toBeDefined()
      const group = wrapper.find('div.form-field__choices')
      expect(group.attributes('role')).toBe('group')
      expect(group.attributes('aria-labelledby')).toBe('label-3.1-3.1[0]')

      boxes[0].element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('3.1[0]')).toEqual([])
    })
  })

  describe('checkbox_option with no options shows a dependency error', () => {
    const tree: Task[] = [
      { id: '5', task: 'Sectie vijf', type: ['task_group'], tasks: [{ id: '5.1', task: 'Iets', type: ['text_input'] }] },
      { id: '0', task: 'Inleiding', type: ['task_group'], tasks: [{ id: '0.1', task: 'Iets', type: ['text_input'] }] },
    ]

    it('shows the section-named error when source section id is not in the exempt list', () => {
      taskStore.init(tree, true)
      const checkboxTask = flatTask({
        id: '6.1',
        type: ['checkbox_option'],
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '5.1', operator: 'eq' } },
        ],
      })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]', label: 'Cat' })
      const err = wrapper.find('nldd-inline-dialog.form-field__dependency')
      expect(err.exists()).toBe(true)
      expect(err.attributes('supporting-text')).toContain('Vul eerst sectie 5')
      expect(err.attributes('supporting-text')).toContain('Sectie vijf')
    })

    it('shows the generic error when source section id is in the exempt list', () => {
      taskStore.init(tree, true)
      const checkboxTask = flatTask({
        id: '6.1',
        type: ['checkbox_option'],
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '0.1', operator: 'eq' } },
        ],
      })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]', label: 'Cat' })
      const err = wrapper.find('nldd-inline-dialog.form-field__dependency')
      expect(err.exists()).toBe(true)
      expect(err.attributes('supporting-text')).toContain('Vul eerst sectie "')
      expect(err.attributes('supporting-text')).not.toContain('sectie 0')
      expect(err.attributes('supporting-text')).toContain('Inleiding')
    })

    it('renders an empty dependency name when the source task does not exist', () => {
      const checkboxTask = flatTask({
        id: '6.1',
        type: ['checkbox_option'],
        dependencies: [
          { type: 'source_options', action: 'fill', condition: { id: '9.1', operator: 'eq' } },
        ],
      })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]' })
      const err = wrapper.find('nldd-inline-dialog.form-field__dependency')
      expect(err.exists()).toBe(true)
      expect(err.attributes('supporting-text')).toContain('Vul eerst sectie 9')
      expect(err.attributes('supporting-text')).toContain('""')
    })

    it('renders the generic-but-empty error when there are no dependencies at all', () => {
      const checkboxTask = flatTask({ id: '6.1', type: ['checkbox_option'] })
      const wrapper = mountField({ task: checkboxTask, instanceId: '6.1[0]' })
      const err = wrapper.find('nldd-inline-dialog.form-field__dependency')
      expect(err.exists()).toBe(true)
      expect(err.attributes('supporting-text')).toContain('Vul eerst sectie')
    })
  })

  describe('date field', () => {
    it('renders an NLDD date field with the ISO value and writes change events back to the store', async () => {
      answerStore.setAnswer('1.1[0]', '2026-01-01')
      const wrapper = mountField({
        task: flatTask({ type: ['date'] }),
        instanceId: '1.1[0]',
        label: 'Datum',
      })
      const field = wrapper.find('nldd-date-field')
      expect(field.exists()).toBe(true)
      expect(wrapper.find('input[type="date"]').exists()).toBe(false)
      expect(field.attributes('input-id')).toBe('field-1.1-1.1[0]')
      expect(field.attributes('accessible-label')).toBe('Datum')
      expect(field.attributes('aria-labelledby')).toBeUndefined()
      expect(field.attributes('value')).toBe('2026-01-01')

      // Typed commits and calendar picks both arrive as a change CustomEvent
      // with the ISO date (or '') in detail.value.
      field.element.dispatchEvent(new CustomEvent('change', { detail: { value: '2026-02-02' } }))
      expect(answerStore.getAnswer('1.1[0]')).toBe('2026-02-02')
      await nextTick()
      expect(field.attributes('value')).toBe('2026-02-02')

      // '' (cleared or unparseable input) reads back as an empty answer.
      field.element.dispatchEvent(new CustomEvent('change', { detail: { value: '' } }))
      expect(answerStore.getAnswer('1.1[0]')).toBeNull()
    })

    it('falls back to event.target.value when a change event carries no detail', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['date'] }),
        instanceId: '1.1[0]',
        label: 'Datum',
      })
      const host = wrapper.find('nldd-date-field').element as HTMLElement & { value?: string }
      host.value = '2026-03-03'
      host.dispatchEvent(new Event('change'))
      expect(answerStore.getAnswer('1.1[0]')).toBe('2026-03-03')
    })

    it('saves an empty answer for a change that carries no value at all', () => {
      answerStore.setAnswer('1.1[0]', '2026-01-01')
      const wrapper = mountField({
        task: flatTask({ type: ['date'] }),
        instanceId: '1.1[0]',
        label: 'Datum',
      })
      wrapper.find('nldd-date-field').element.dispatchEvent(new Event('change'))
      expect(answerStore.getAnswer('1.1[0]')).toBeNull()
    })

    it('marks text that is no date and keeps the saved answer, then clears the mark once it is a date', () => {
      answerStore.setAnswer('1.1[0]', '2026-01-01')
      const wrapper = mountField({
        task: flatTask({ type: ['date'] }),
        instanceId: '1.1[0]',
        label: 'Datum',
      })
      const field = wrapper.find('nldd-date-field')
      const host = field.element as HTMLElement & { validity?: Partial<ValidityState> }
      const list = wrapper.find('nldd-validation-list')
      expect(list.attributes('for')).toBe(field.attributes('id'))

      host.validity = { valid: false, badInput: true }
      host.dispatchEvent(new CustomEvent('change', { detail: { value: '' } }))
      expect(host.hasAttribute('invalid')).toBe(true)
      expect(answerStore.getAnswer('1.1[0]')).toBe('2026-01-01')

      host.validity = { valid: true, badInput: false }
      host.dispatchEvent(new CustomEvent('change', { detail: { value: '2026-04-04' } }))
      expect(host.hasAttribute('invalid')).toBe(false)
      expect(answerStore.getAnswer('1.1[0]')).toBe('2026-04-04')
    })
  })

  describe('what somebody is typing', () => {
    /** Renders a value a moment after it is given, like the design system does, with the caret at the end. */
    function stubTextField(host: HTMLElement) {
      const input = document.createElement('input')
      host.attachShadow({ mode: 'open' }).append(input)
      let updateComplete = Promise.resolve()
      const render = (value: string) => {
        if (value === input.value) return
        input.value = value
        input.setSelectionRange(value.length, value.length)
      }
      render(host.getAttribute('value') ?? '')
      Object.defineProperties(host, {
        updateComplete: { get: () => updateComplete },
        value: {
          get: () => input.value,
          set: (value: string) => { updateComplete = Promise.resolve().then(() => render(value)) },
        },
      })
      return input
    }

    it('leaves the caret where it is in a text that somebody else changes', async () => {
      answerStore.setAnswer('1.1[0]', 'Klanten van de dienst')
      const wrapper = mount(FormField, {
        props: { task: flatTask(), instanceId: '1.1[0]', label: 'Naam' }, attachTo: document.body,
      })
      const input = stubTextField(wrapper.find('nldd-text-field').element as HTMLElement)
      input.focus()
      input.setSelectionRange(8, 11)
      answerStore.setAnswer('1.1[0]', 'De Klanten van de dienst')
      await flushPromises()
      expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(['De Klanten van de dienst', 11, 14])

      dispatchNlddInput(wrapper.find('nldd-text-field').element, input.value)
      input.blur()
      answerStore.setAnswer('1.1[0]', 'Iets anders')
      await flushPromises()
      expect(input.selectionStart).toBe('Iets anders'.length)
      wrapper.unmount()
    })

    it('leaves a field alone that has something else inside than a text input', async () => {
      const onError = vi.fn()
      answerStore.setAnswer('1.1[0]', 'Klanten')
      const wrapper = mount(FormField, {
        props: { task: flatTask(), instanceId: '1.1[0]', label: 'Naam' }, attachTo: document.body,
        global: { config: { errorHandler: onError } },
      })
      const inside = document.createElement('div')
      inside.tabIndex = 0
      wrapper.find('nldd-text-field').element.attachShadow({ mode: 'open' }).append(inside)
      inside.focus()
      answerStore.setAnswer('1.1[0]', 'De klanten')
      await flushPromises()
      expect(onError).not.toHaveBeenCalled()
      wrapper.unmount()
    })

    it('leaves half a date in its field when something else about the question changes', async () => {
      answerStore.setAnswer('1.1[0]', '2026-01-01')
      const people = ref<PresentPerson[]>([])
      const wrapper = mount(FormField, {
        props: { task: flatTask({ type: ['date'] }), instanceId: '1.1[0]', label: 'Datum' },
        global: { provide: { [FIELD_PRESENCE_KEY as symbol]: { peopleAt: () => people.value } } },
      })
      const field = wrapper.find('nldd-date-field').element
      // What the design system makes of text that is no date yet.
      field.setAttribute('value', '')
      people.value = [{ id: 'noor', name: 'Noor' }]
      await nextTick()
      expect(wrapper.text()).toContain('Noor')
      expect(field.getAttribute('value')).toBe('')
      answerStore.setAnswer('1.1[0]', '2026-05-05')
      await nextTick()
      expect(field.getAttribute('value')).toBe('2026-05-05')
    })
  })

  describe('image field', () => {
    it('delegates to ImageField for the image type', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['image'] }),
        instanceId: '1.1[0]',
        label: 'Afbeelding',
      })
      expect(wrapper.find('.image-field-stub').exists()).toBe(true)
    })
  })

  describe('currentValue: boolean valueType and defaults', () => {
    it('converts a stored "true"/"false" string for a boolean valueType radio', () => {
      answerStore.setAnswer('1.1[0]', 'true')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
      })
      const radios = wrapper.findAll('nldd-radio-button-field')
      expect(radios[0].attributes('checked')).toBeDefined()
    })

    it('uses a string defaultValue converted to boolean when no answer stored', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean|null',
          defaultValue: 'false',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: 'nostore[0]',
      })
      const radios = wrapper.findAll('nldd-radio-button-field')
      expect(radios[1].attributes('checked')).toBeDefined()
    })

    it('uses a non-string boolean defaultValue directly when no answer stored', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          defaultValue: true,
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: 'nostore2[0]',
      })
      const radios = wrapper.findAll('nldd-radio-button-field')
      expect(radios[0].attributes('checked')).toBeDefined()
    })

    it('converts the literal string "null" to null for a boolean|null valueType', () => {
      answerStore.setAnswer('1.1[0]', 'null')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean|null',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: '1.1[0]',
      })
      const radios = wrapper.findAll('nldd-radio-button-field')
      expect(radios[0].attributes('checked')).toBeUndefined()
      expect(radios[1].attributes('checked')).toBeUndefined()
    })

    it('keeps a non-boolean string value as a string for a boolean valueType', () => {
      answerStore.setAnswer('1.1[0]', 'misschien')
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          options: [{ value: 'misschien', label: 'Misschien' }],
        }),
        instanceId: '1.1[0]',
      })
      const radios = wrapper.findAll('nldd-radio-button-field')
      expect(radios[0].attributes('checked')).toBeDefined()
    })
  })

  describe('currentValue: string[] valueType', () => {
    it('wraps a single stored string into an array', () => {
      answerStore.setAnswer('1.1[0]', 'email')
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'email' }, { value: 'telefoon' }],
        }),
        instanceId: '1.1[0]',
      })
      const boxes = wrapper.findAll('.form-field__choice nldd-checkbox')
      expect(boxes[0].attributes('checked')).toBeDefined()
      expect(boxes[1].attributes('checked')).toBeUndefined()
    })

    it('uses an empty array when there is no stored answer for a string[] field', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'email' }],
        }),
        instanceId: 'none[0]',
      })
      const boxes = wrapper.findAll('.form-field__choice nldd-checkbox')
      expect(boxes[0].attributes('checked')).toBeUndefined()
    })

    it('keeps an already-array stored value as-is for a string[] field', () => {
      answerStore.setAnswer('1.1[0]', ['telefoon'])
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'email' }, { value: 'telefoon' }],
        }),
        instanceId: '1.1[0]',
      })
      const boxes = wrapper.findAll('.form-field__choice nldd-checkbox')
      expect(boxes[1].attributes('checked')).toBeDefined()
    })
  })

  describe('currentValue: pre-scan referenced value', () => {
    const prescanTree: Task[] = [
      {
        id: '0',
        task: 'Pre-scan sectie',
        type: ['task_group'],
        tasks: [
          {
            id: '0.1',
            task: 'Naam',
            type: ['text_input'],
            references: {
              DPIA: [{ id: '1.1', type: 'pre-fill' }],
            },
          },
        ],
      },
    ]

    const field = { task: flatTask({ id: '1.1', type: ['open_text'] }), instanceId: '1.1', label: 'Naam' }

    beforeEach(() => {
      taskStore.setActiveNamespace(FormType.PRE_SCAN)
      answerStore.setActiveNamespace(FormType.PRE_SCAN)
      taskStore.init(prescanTree, true)
      answerStore.setAnswer('0.1', 'Geref. waarde')

      taskStore.setActiveNamespace(FormType.DPIA)
      answerStore.setActiveNamespace(FormType.DPIA)
    })

    it('stores and returns the referenced pre-scan value when no DPIA answer exists', () => {
      const wrapper = mountField({
        task: flatTask({ id: '1.1', type: ['text_input'] }),
        instanceId: '1.1',
        label: 'Naam',
      })
      expect(wrapper.find('nldd-text-field').attributes('value')).toBe('Geref. waarde')
      expect(answerStore.getAnswer('1.1')).toBe('Geref. waarde')
    })

    it('leaves the answer empty once the user has emptied it', async () => {
      const wrapper = mountField(field)
      dispatchNlddInput(wrapper.find('nldd-text-editor').element, '')
      await nextTick()
      expect(answerStore.answers[FormType.DPIA]['1.1'].value).toBe('')
      expect(wrapper.find('nldd-text-editor').attributes('value')).toBe('')

      wrapper.unmount()
      expect(mountField(field).find('nldd-text-editor').attributes('value')).toBe('')
      expect(answerStore.answers[FormType.DPIA]['1.1'].value).toBe('')
    })

    it('leaves an answer alone that was loaded as emptied', () => {
      answerStore.answers[FormType.DPIA] = { '1.1': { value: null, lastEditedAt: '2026-01-01T00:00:00Z' } }
      expect(mountField(field).find('nldd-text-editor').attributes('value')).toBe('')
      expect(answerStore.answers[FormType.DPIA]['1.1'].value).toBeNull()
    })
  })

  describe('hasType with an undefined type array', () => {
    it('renders nothing (falls through) when task.type is undefined', () => {
      const wrapper = mountField({
        // `type` is deliberately omitted to exercise the optional-chaining branch in hasType.
        task: { id: '1.1', task: 'Een taak zonder type', parentId: null, childrenIds: [] } as unknown as FlatTask,
        instanceId: '1.1[0]',
        label: 'Zonder type',
      })
      expect(wrapper.find('div.form-field__label label').exists()).toBe(true)
      expect(wrapper.find('nldd-text-field').exists()).toBe(false)
      expect(wrapper.find('nldd-text-editor').exists()).toBe(false)
      expect(wrapper.find('input').exists()).toBe(false)
      expect(wrapper.find('select').exists()).toBe(false)
    })
  })

  describe('currentValue: convertStringValue null path', () => {
    it('returns null when a boolean field has no answer and no default', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['radio_option'],
          valueType: 'boolean',
          options: [
            { value: true as unknown as string, label: 'Ja' },
            { value: false as unknown as string, label: 'Nee' },
          ],
        }),
        instanceId: 'novalue[0]',
      })
      const radios = wrapper.findAll('nldd-radio-button-field')
      expect(radios[0].attributes('checked')).toBeUndefined()
      expect(radios[1].attributes('checked')).toBeUndefined()
    })
  })

  describe('currentValue: defaultValue with a non-boolean valueType', () => {
    it('does not apply the default-value branch for a string[] field', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          defaultValue: 'iets',
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: 'defstr[0]',
      })
      const boxes = wrapper.findAll('.form-field__choice nldd-checkbox')
      expect(boxes[0].attributes('checked')).toBeUndefined()
      expect(boxes[1].attributes('checked')).toBeUndefined()
    })
  })

  describe('handleCheckboxInput when currentValue is not an array', () => {
    it('starts from an empty array when the stored value is a plain string', async () => {
      answerStore.setAnswer('1.1[0]', 'losse-string')
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: '1.1[0]',
      })
      const box = wrapper.findAll('.form-field__choice nldd-checkbox')[0]
            box.element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['a'])
    })

    it('leaves the selection unchanged when re-checking an already-selected box', async () => {
      answerStore.setAnswer('1.1[0]', ['a'])
      const wrapper = mountField({
        task: flatTask({
          type: ['checkbox_option'],
          valueType: 'string[]',
          options: [{ value: 'a' }, { value: 'b' }],
        }),
        instanceId: '1.1[0]',
      })
      const box = wrapper.findAll('.form-field__choice nldd-checkbox')[0]
            box.element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('1.1[0]')).toEqual(['a'])
    })
  })

  describe('accessible naming without a label', () => {
    it('editor has no accessible-label when there is no label', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['open_text'] }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.find('nldd-text-editor').attributes('accessible-label')).toBeUndefined()
    })

    it('date field has no accessible-label when there is no label', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['date'] }),
        instanceId: '1.1[0]',
      })
      expect(wrapper.find('nldd-date-field').attributes('accessible-label')).toBeUndefined()
    })
  })

  describe('accessibleLabel: begrippen-tooltips are stripped', () => {
    it('passes the plain label text without definition markup as accessible-label', () => {
      const wrapper = mountField({
        task: flatTask(),
        instanceId: '1.1[0]',
        label: 'Naam <span class="aiv-definition">verwerking<span class="aiv-definition-text">uitleg over verwerking</span></span>',
      })
      expect(wrapper.find('nldd-text-field').attributes('accessible-label')).toBe('Naam verwerking')
    })
  })

  describe('displayLabel: prefixQuestionIds', () => {
    it('prefixes the label with the task id when the schema enables prefixQuestionIds and the task is official', async () => {
      const { useSchemaStore } = await import('../../src/stores/schemas')
      const schemaStore = useSchemaStore()
      schemaStore.init({
        dpia: {
          name: 'DPIA',
          urn: 'urn:nl:dpia',
          version: '3.0',
          description: 'x',
          tasks: [],
          prefixQuestionIds: true,
        },
        preScan: { name: 'P', urn: 'urn:nl:prescan', version: '2.0', description: 'x', tasks: [] },
        iama: { name: 'I', urn: 'urn:nl:iama', version: '1.0', description: 'x', tasks: [] },
      })

      const wrapper = mountField({
        task: flatTask({ id: '2.3', is_official_id: true }),
        instanceId: '2.3[0]',
        label: 'Mijn vraag',
      })
      const label = wrapper.find('div.form-field__label label')
      expect(label.element.innerHTML).toContain('2.3 Mijn vraag')
      expect(wrapper.find('nldd-text-field').attributes('accessible-label')).toBe('2.3 Mijn vraag')
    })

    it('does NOT prefix the label when the task is explicitly is_official_id: false', async () => {
      const { useSchemaStore } = await import('../../src/stores/schemas')
      const schemaStore = useSchemaStore()
      schemaStore.init({
        dpia: {
          name: 'DPIA',
          urn: 'urn:nl:dpia',
          version: '3.0',
          description: 'x',
          tasks: [],
          prefixQuestionIds: true,
        },
        preScan: { name: 'P', urn: 'urn:nl:prescan', version: '2.0', description: 'x', tasks: [] },
        iama: { name: 'I', urn: 'urn:nl:iama', version: '1.0', description: 'x', tasks: [] },
      })

      const wrapper = mountField({
        task: flatTask({ id: '2.3', is_official_id: false }),
        instanceId: '2.3[0]',
        label: 'Mijn vraag',
      })
      const label = wrapper.find('div.form-field__label label')
      expect(label.element.innerHTML).toContain('Mijn vraag')
      expect(label.element.innerHTML).not.toContain('2.3 Mijn vraag')
    })
  })

  describe('multiselect_scrollable rendering', () => {
    it('renders one checkbox per option for a multiselect_scrollable field', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          options: [{ value: 'Optie A' }, { value: 'Optie B' }, { value: 'Optie C' }],
        }),
        instanceId: 'ms[0]',
        label: 'Kies opties',
      })
      expect(wrapper.find('.multiselect-scrollable').exists()).toBe(true)
      // Plain option values, so the design system's field carries the label.
      const checkboxes = wrapper.findAll('nldd-checkbox-field.multiselect-scrollable__option')
      expect(checkboxes).toHaveLength(3)
      expect(checkboxes.map((c) => c.attributes('label'))).toEqual(['Optie A', 'Optie B', 'Optie C'])
    })

    it('adds and removes a multiselect option through the field change event', async () => {
      answerStore.setAnswer('ms3[0]', ['Optie A'])
      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          valueType: 'string[]',
          options: [{ value: 'Optie A' }, { value: 'Optie B' }],
        }),
        instanceId: 'ms3[0]',
      })
      const boxes = wrapper.findAll('nldd-checkbox-field')

      boxes[1].element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('ms3[0]')).toEqual(['Optie A', 'Optie B'])

      boxes[0].element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('ms3[0]')).toEqual(['Optie B'])

      // The inner checkbox re-emits across the shadow boundary: a duplicate
      // carrying the same state must not add the value twice.
      boxes[1].element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('ms3[0]')).toEqual(['Optie B'])

      // A change without a payload says nothing, so the answer stands.
      await boxes[1].trigger('change')
      expect(answerStore.getAnswer('ms3[0]')).toEqual(['Optie B'])
    })

    it('starts from an empty list when the field has no stored answer yet', async () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          valueType: 'string[]',
          options: [{ value: 'Optie A' }],
        }),
        instanceId: 'msleeg[0]',
      })
      wrapper.find('nldd-checkbox-field').element
        .dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
      await wrapper.vm.$nextTick()
      expect(answerStore.getAnswer('msleeg[0]')).toEqual(['Optie A'])
    })

    it('checks the option that is present in the current array answer (Array.isArray && includes branch)', () => {
      answerStore.setAnswer('ms2[0]', ['Optie B'])

      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          valueType: 'string[]',
          options: [{ value: 'Optie A' }, { value: 'Optie B' }],
        }),
        instanceId: 'ms2[0]',
        label: 'Kies opties',
      })
      const boxes = wrapper.findAll('nldd-checkbox-field')
      expect(boxes[0].attributes('checked')).toBeUndefined()
      expect(boxes[1].attributes('checked')).toBeDefined()
    })
  })

  describe('currentValue: string defaultValue for a non-boolean field', () => {
    it('returns the string default when there is no stored answer (else-if string branch)', () => {
      const wrapper = mountField({
        task: flatTask({ type: ['text_input'], defaultValue: 'standaardtekst' }),
        instanceId: 'defstr2[0]',
        label: 'Met default',
      })
      expect(wrapper.find('nldd-text-field').attributes('value')).toBe('standaardtekst')
    })
  })

  describe('currentValue: non-string defaultValue for a non-boolean field', () => {
    it('does not apply the string default branch when defaultValue is not a string (else-if false)', () => {
      const wrapper = mountField({
        task: flatTask({
          type: ['multiselect_scrollable'],
          valueType: 'string[]',
          // Non-string, non-boolean default: the `else if typeof === 'string'`
          // condition is false, so no default is returned.
          defaultValue: ['voorgevuld'] as unknown as string,
          options: [{ value: 'voorgevuld' }, { value: 'ander' }],
        }),
        instanceId: 'nonstrdef[0]',
      })
      const boxes = wrapper.findAll('nldd-checkbox-field')
      // No default applied -> nothing checked; the reader makes the choice.
      expect(boxes.map((b) => b.attributes('checked'))).toEqual([undefined, undefined])
    })
  })

  describe('FRIA tag (task.in_fria)', () => {
    it('renders the art. 27 AI-verordening tag link when the task is in_fria', () => {
      const wrapper = mountField({
        task: flatTask({ in_fria: true }),
        instanceId: '1.1[0]',
        label: 'Met FRIA',
      })
      const tag = wrapper.find('a.form-field__fria-tag')
      expect(tag.exists()).toBe(true)
      expect(tag.text()).toContain('art. 27 AI-verordening')
      expect(tag.attributes('rel')).toBe('noopener noreferrer')
      const icon = tag.find('nldd-icon')
      expect(icon.exists()).toBe(true)
      expect(icon.attributes('icon')).toBe('square-arrow-right-top')
      expect(icon.attributes('size')).toBe('16')
      expect(icon.attributes('aria-label')).toBe('Opent in nieuw tabblad')
    })

    it('does not render the FRIA tag when the task is not in_fria', () => {
      const wrapper = mountField({
        task: flatTask({ in_fria: false }),
        instanceId: '1.1[0]',
        label: 'Zonder FRIA',
      })
      expect(wrapper.find('a.form-field__fria-tag').exists()).toBe(false)
    })
  })

  describe('displayLabel with an absent label (defensive !label branch)', () => {
    it('returns the (falsy) label unchanged when no label is provided', () => {
      const wrapper = mountField({ task: flatTask(), instanceId: '1.1[0]' })
      // displayLabel is only read in-template behind v-if="label"; read it directly
      // to exercise the early `if (!props.label) return props.label` guard.
      const vm = wrapper.vm as unknown as { displayLabel: string | undefined }
      expect(vm.displayLabel).toBeUndefined()
    })
  })

  describe('read-only role', () => {
    const choices = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]
    const termChoices = [{ value: 'a', label: 'Een <span class="aiv-definition">term</span>' }]

    it('keeps a text answer readable and selectable instead of inert', () => {
      const wrapper = mountField(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Een <span class="aiv-definition">term</span>' },
        true,
      )
      expect(wrapper.find('.field-group').attributes('inert')).toBeUndefined()
      expect(wrapper.find('nldd-text-field').attributes('readonly')).toBeDefined()
    })

    it('leaves the input editable for an editor', () => {
      const wrapper = mountField({ task: flatTask(), instanceId: '1.1[0]' })
      expect(wrapper.find('nldd-text-field').attributes('readonly')).toBeUndefined()
    })

    it('makes the open-text editor and the date field read-only', () => {
      const editor = mountField({ task: flatTask({ type: ['open_text'] }), instanceId: '1.1[0]' }, true)
      expect(editor.find('nldd-text-editor').attributes('readonly')).toBeDefined()
      expect(editor.find('nldd-text-editor').attributes('inert')).toBeUndefined()
      const date = mountField({ task: flatTask({ type: ['date'] }), instanceId: '1.1[0]' }, true)
      expect(date.find('nldd-date-field').attributes('readonly')).toBeDefined()
    })

    it('disables the choices so the chosen option is still announced', () => {
      const group = mountField({ task: flatTask({ type: ['radio_option'], options: choices }), instanceId: '1.1[0]' }, true)
      expect(group.find('nldd-radio-button-group').attributes('disabled')).toBeDefined()
      const bare = mountField({ task: flatTask({ type: ['radio_option'], options: termChoices }), instanceId: '1.1[0]' }, true)
      expect(bare.find('nldd-radio-button').attributes('disabled')).toBeDefined()
      const select = mountField({ task: flatTask({ type: ['select_option'], options: choices }), instanceId: '1.1[0]' }, true)
      expect(select.find('nldd-dropdown').attributes('disabled')).toBeDefined()
      const multi = mountField({ task: flatTask({ type: ['multiselect_scrollable'], valueType: 'string[]', options: choices }), instanceId: '1.1[0]' }, true)
      expect(multi.find('nldd-checkbox-field').attributes('disabled')).toBeDefined()
      const boxes = mountField({ task: flatTask({ type: ['checkbox_option'], valueType: 'string[]', options: choices }), instanceId: '1.1[0]' }, true)
      expect(boxes.find('nldd-checkbox').attributes('disabled')).toBeDefined()
    })

    it('leaves the choices enabled for an editor', () => {
      const group = mountField({ task: flatTask({ type: ['radio_option'], options: choices }), instanceId: '1.1[0]' })
      expect(group.find('nldd-radio-button-group').attributes('disabled')).toBeUndefined()
      const boxes = mountField({ task: flatTask({ type: ['checkbox_option'], valueType: 'string[]', options: choices }), instanceId: '1.1[0]' })
      expect(boxes.find('nldd-checkbox').attributes('disabled')).toBeUndefined()
    })

    it('ignores an input event that still reaches a handler', () => {
      answerStore.setAnswer('1.1[0]', 'oud')
      const wrapper = mountField({ task: flatTask(), instanceId: '1.1[0]' }, true)
      dispatchNlddInput(wrapper.find('nldd-text-field').element, 'nieuw')
      expect(answerStore.getAnswer('1.1[0]')).toBe('oud')
    })

    it('does not toggle a checkbox through a click on its label', () => {
      const wrapper = mountField(
        { task: flatTask({ type: ['checkbox_option'], valueType: 'string[]', options: choices }), instanceId: '1.1[0]' },
        true,
      )
      const box = wrapper.find('.form-field__choice nldd-checkbox').element as HTMLElement & { toggle?: () => void }
      box.toggle = vi.fn()
      box.dispatchEvent(new MouseEvent('click'))
      expect(box.toggle).not.toHaveBeenCalled()
    })
  })

  describe('group name and description for assistive tech', () => {
    const choices = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]
    const termChoices = [{ value: 'a', label: 'Een <span class="aiv-definition">term</span>' }]
    const labelled = { instanceId: '1.1[0]', label: 'Vraag', description: 'Uitleg' }
    const labelId = 'label-1.1-1.1[0]'
    const descriptionId = 'description-1.1-1.1[0]'

    it('exposes the new-tab icon of the FRIA link as an image with a name', () => {
      const wrapper = mountField({ task: flatTask({ in_fria: true }), instanceId: '1.1[0]', label: 'Vraag' })
      const icon = wrapper.find('a.form-field__fria-tag nldd-icon')
      expect(icon.attributes('role')).toBe('img')
      expect(icon.attributes('aria-hidden')).toBe('false')
      expect(icon.attributes('aria-label')).toBe('Opent in nieuw tabblad')
    })

    it('names the multiselect checkboxes as a group after the question', () => {
      const wrapper = mountField({ task: flatTask({ type: ['multiselect_scrollable'], valueType: 'string[]', options: choices }), ...labelled })
      const group = wrapper.find('div.form-field__choices')
      expect(group.attributes('role')).toBe('group')
      expect(group.attributes('aria-labelledby')).toBe(labelId)
      expect(group.attributes('aria-describedby')).toBe(descriptionId)
    })

    it('names the checkbox options as a group after the question', () => {
      const wrapper = mountField({ task: flatTask({ type: ['checkbox_option'], valueType: 'string[]', options: choices }), ...labelled })
      const group = wrapper.find('div.form-field__choices')
      expect(group.attributes('role')).toBe('group')
      expect(group.attributes('aria-labelledby')).toBe(labelId)
      expect(group.attributes('aria-describedby')).toBe(descriptionId)
    })

    it('leaves checkboxes without a question label ungrouped', () => {
      const wrapper = mountField({ task: flatTask({ type: ['checkbox_option'], valueType: 'string[]', options: choices }), instanceId: '1.1[0]' })
      const group = wrapper.find('div.form-field__choices')
      expect(group.attributes('role')).toBeUndefined()
      expect(group.attributes('aria-labelledby')).toBeUndefined()
    })

    it('ties the description to the text, editor and date controls', () => {
      const text = mountField({ task: flatTask(), ...labelled })
      expect(text.find('nldd-text-field').attributes('accessible-described-by')).toBe(descriptionId)
      const editor = mountField({ task: flatTask({ type: ['open_text'] }), ...labelled })
      expect(editor.find('nldd-text-editor').attributes('accessible-described-by')).toBe(descriptionId)
      const date = mountField({ task: flatTask({ type: ['date'] }), ...labelled })
      expect(date.find('nldd-date-field').attributes('accessible-described-by')).toBe(descriptionId)
    })

    it('ties the description to the radio groups and the select', () => {
      const group = mountField({ task: flatTask({ type: ['radio_option'], options: choices }), ...labelled })
      expect(group.find('nldd-radio-button-group').attributes('aria-describedby')).toBe(descriptionId)
      const bare = mountField({ task: flatTask({ type: ['radio_option'], options: termChoices }), ...labelled })
      expect(bare.find('[role="radiogroup"]').attributes('aria-describedby')).toBe(descriptionId)
      // On the dropdown and not on the select: the dropdown clears what is set there.
      const select = mountField({ task: flatTask({ type: ['select_option'], options: choices }), ...labelled })
      expect(select.find('nldd-dropdown').attributes('accessible-described-by')).toBe(descriptionId)
      expect(select.find('select').attributes('aria-describedby')).toBeUndefined()
    })

    it('points at no description when none is rendered', () => {
      const noDescription = mountField({ task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' })
      expect(noDescription.find('nldd-text-field').attributes('accessible-described-by')).toBeUndefined()
      // The description lives in the label block, so without a label there is none.
      const noLabel = mountField({ task: flatTask(), instanceId: '1.1[0]', description: 'Uitleg' })
      expect(noLabel.find('nldd-text-field').attributes('accessible-described-by')).toBeUndefined()
    })
  })
  describe('colleagues in a field', () => {
    function mountWithPresence(props: MountProps, people: Record<string, PresentPerson[]> = {}) {
      const present = ref(people)
      const presence: FieldPresence = {
        peopleAt: (instanceId) => present.value[instanceId] ?? [],
        fieldFocused: vi.fn(),
        fieldBlurred: vi.fn(),
      }
      const wrapper = mount(FormField, {
        props,
        attachTo: document.body,
        global: {
          provide: { [FIELD_PRESENCE_KEY as symbol]: presence },
          stubs: {
            ImageField: { name: 'ImageField', template: '<div class="image-field-stub"><button type="button">Upload</button></div>' },
          },
        },
      })
      return { wrapper, presence, present }
    }

    const noor = { id: 'u-noor', name: 'Noor de Vries' }
    const sam = { id: 'u-sam', name: 'Sam Jansen' }

    it('has no row under the field without live presence', () => {
      const wrapper = mountField({ task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' })
      expect(wrapper.find('.form-field__footer').exists()).toBe(false)
      expect(wrapper.find('.form-field__actions').exists()).toBe(false)
      expect(wrapper.find('nldd-avatar').exists()).toBe(false)
      expect(wrapper.find('[id^="presence-"]').exists()).toBe(false)
      // The field is the last thing the component renders.
      expect(wrapper.find('.field-group').element.nextElementSibling).toBeNull()
    })

    it('keeps the row under the field while nobody else is in it, with both parts', () => {
      const { wrapper } = mountWithPresence({ task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' })
      const row = wrapper.find('.form-field__footer')
      expect(row.element.previousElementSibling!.className).toBe('field-group')
      expect(row.element.tagName).toBe('NLDD-CONTAINER')
      expect([...row.element.children].map((part) => part.className))
        .toEqual(['form-field__colleagues', 'form-field__actions'])
      expect(wrapper.find('nldd-avatar-group').exists()).toBe(false)
      expect(wrapper.find('[id="presence-1.1-1.1[0]"]').text()).toBe('')
      wrapper.unmount()
    })

    it('leaves the label alone: nothing of presence in it and no class on it', () => {
      const { wrapper } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor] },
      )
      expect(wrapper.find('.form-field__label').classes()).toEqual(['form-field__label'])
      expect(wrapper.find('.form-field__label nldd-avatar-group').exists()).toBe(false)
      expect(wrapper.find('.form-field__label [id^="presence-"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('holds a place at the end of the row that the host finds by the id of the label', async () => {
      const { wrapper, present } = mountWithPresence({ task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' })
      const label = wrapper.find('label').element
      const holder = document.getElementById(label.id.replace('label-', 'actions-'))!
      expect(holder).toBe(wrapper.find('.form-field__actions').element)
      expect(holder.children).toHaveLength(0)

      // What a host puts there stays, and stays last, when colleagues come and go.
      const added = document.createElement('button')
      holder.append(added)
      present.value = { '1.1[0]': [noor, sam] }
      await nextTick()
      present.value = {}
      await nextTick()
      present.value = { '1.1[0]': [sam] }
      await nextTick()
      expect(added.parentElement).toBe(holder)
      expect(holder.isConnected).toBe(true)
      expect(wrapper.find('.form-field__footer').element.lastElementChild).toBe(holder)
      expect(wrapper.find('.form-field__colleagues nldd-avatar-group').exists()).toBe(true)
      wrapper.unmount()
    })

    it('names every colleague whose focus is in this field, and only this field', async () => {
      const { wrapper, present } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor, sam], '1.1[1]': [{ id: 'u-x', name: 'Iemand Anders' }] },
      )
      const group = wrapper.find('.form-field__colleagues nldd-avatar-group')
      // Past three the group puts the rest behind its "+N" button.
      expect(group.attributes('max')).toBe('3')
      expect(group.findAll('nldd-avatar').map((avatar) => avatar.attributes('name')))
        .toEqual(['Noor de Vries', 'Sam Jansen'])

      present.value = { '1.1[0]': [sam] }
      await nextTick()
      expect(wrapper.findAll('nldd-avatar').map((avatar) => avatar.attributes('name'))).toEqual(['Sam Jansen'])

      present.value = {}
      await nextTick()
      expect(wrapper.find('nldd-avatar-group').exists()).toBe(false)
      wrapper.unmount()
    })

    it('writes the name as an attribute, where the group reads it for the list behind "+N"', () => {
      // The real element keeps `name` as a property and does not reflect it.
      customElements.define('nldd-avatar', class extends HTMLElement { name = '' })
      const { wrapper } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor, sam] },
      )
      expect(wrapper.findAll('nldd-avatar').map((avatar) => avatar.element.getAttribute('name')))
        .toEqual(['Noor de Vries', 'Sam Jansen'])
      wrapper.unmount()
    })

    const ali = { id: 'u-ali', name: 'Ali Yılmaz' }
    const eva = { id: 'u-eva', name: 'Eva Smit' }

    // What is drawn in the row, without the description that is not.
    function drawn(wrapper: ReturnType<typeof mountField>): string[] {
      return wrapper.findAll('.form-field__colleagues nldd-text').map((text) => text.text())
    }

    it('names one colleague on screen, in a sentence after their avatar', () => {
      const { wrapper } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor] },
      )
      expect(drawn(wrapper)).toEqual(['Noor de Vries werkt hier ook aan'])
      const parts = [...wrapper.find('.form-field__colleagues').element.children].map((part) => part.tagName)
      expect(parts).toEqual(['NLDD-AVATAR-GROUP', 'NLDD-TEXT', 'SPAN'])
      // The name stands beside it, so the avatar and its group say nothing.
      const avatar = wrapper.find('nldd-avatar')
      expect(avatar.attributes('decorative')).toBeDefined()
      expect(wrapper.find('nldd-avatar-group').attributes('accessible-label')).toBeUndefined()
      expect(wrapper.find('nldd-text').attributes('aria-hidden')).toBeUndefined()
      wrapper.unmount()
    })

    it.each([
      ['two', [noor, sam]],
      ['three', [noor, sam, ali]],
      ['four', [sam, noor, ali, eva]],
    ])('shows %s colleagues as a label and their avatars, with no name on screen', (_count, people) => {
      const { wrapper } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': people },
      )
      expect(drawn(wrapper)).toEqual(["Collega's die hier ook aan werken:"])
      const parts = [...wrapper.find('.form-field__colleagues').element.children].map((part) => part.tagName)
      expect(parts).toEqual(['NLDD-TEXT', 'NLDD-AVATAR-GROUP', 'SPAN'])
      // The group carries the words of the label as its name, so the label
      // itself stays out of what a screen reader reads.
      expect(wrapper.find('nldd-avatar-group').attributes('accessible-label')).toBe("Collega's die hier ook aan werken")
      expect(wrapper.find('.form-field__colleagues nldd-text').attributes('aria-hidden')).toBe('true')
      // Every avatar speaks for itself: a name for a screen reader, and a
      // tooltip that does not wait, as it is the only place a mouse finds it.
      expect(wrapper.findAll('nldd-avatar').map((avatar) => avatar.attributes('decorative')))
        .toEqual(people.map(() => undefined))
      expect(wrapper.findAll('nldd-avatar').map((avatar) => avatar.attributes('tooltip-timing')))
        .toEqual(people.map(() => 'instant'))
      wrapper.unmount()
    })

    it('gives the input the names of everyone as its description, in an element that is not drawn', async () => {
      const { wrapper, present } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag', description: 'Uitleg' },
        { '1.1[0]': [noor] },
      )
      const text = wrapper.find('[id="presence-1.1-1.1[0]"]')
      expect(text.text()).toBe('Noor de Vries werkt hier ook aan')
      expect(text.attributes('hidden')).toBeDefined()
      expect(text.element.closest('[aria-live], [role="status"], [role="alert"], [aria-hidden]')).toBeNull()
      expect(wrapper.find('nldd-text-field').attributes('accessible-described-by'))
        .toBe('description-1.1-1.1[0] presence-1.1-1.1[0]')

      present.value = { '1.1[0]': [noor, sam] }
      await nextTick()
      expect(text.text()).toBe("Collega's die hier ook aan werken: Noor de Vries en Sam Jansen")

      present.value = { '1.1[0]': [noor, sam, ali] }
      await nextTick()
      expect(text.text()).toBe("Collega's die hier ook aan werken: Noor de Vries, Sam Jansen en Ali Yılmaz")

      present.value = { '1.1[0]': [sam, noor, ali, eva] }
      await nextTick()
      expect(text.text())
        .toBe("Collega's die hier ook aan werken: Sam Jansen, Noor de Vries, Ali Yılmaz en Eva Smit")

      present.value = {}
      await nextTick()
      expect(text.text()).toBe('')
      // The reference stays, so nothing about the input changes while you type.
      expect(wrapper.find('nldd-text-field').attributes('accessible-described-by'))
        .toBe('description-1.1-1.1[0] presence-1.1-1.1[0]')
      wrapper.unmount()
    })

    // A screen reader reads the description of the input it is in again when
    // that description changes.
    it('leaves the description as it was while the focus is in the field, and brings it up to date after', async () => {
      const { wrapper, present } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor] },
      )
      const field = wrapper.find('nldd-text-field').element
      const text = wrapper.find('[id="presence-1.1-1.1[0]"]')

      field.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
      await nextTick()
      expect(text.text()).toBe('Noor de Vries werkt hier ook aan')

      present.value = { '1.1[0]': [noor, sam] }
      await nextTick()
      expect(drawn(wrapper)).toEqual(["Collega's die hier ook aan werken:"])
      expect(text.text()).toBe('Noor de Vries werkt hier ook aan')

      present.value = {}
      await nextTick()
      expect(drawn(wrapper)).toEqual([])
      expect(text.text()).toBe('Noor de Vries werkt hier ook aan')

      present.value = { '1.1[0]': [sam] }
      await nextTick()
      field.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }))
      await nextTick()
      expect(text.text()).toBe('Sam Jansen werkt hier ook aan')
      wrapper.unmount()
    })

    // A browser sends the two events apart, with a render in between, and
    // names in the focusout where the focus goes.
    it('does not take a move of the focus within the field for leaving it', async () => {
      const { wrapper, presence, present } = mountWithPresence(
        { task: flatTask({ type: ['radio_option'], options: [{ value: 'ja' }, { value: 'nee' }] }), instanceId: '1.1[0]', label: 'Vraag' },
      )
      const [yes, no] = wrapper.findAll('nldd-radio-button-field').map((option) => option.element)
      const text = wrapper.find('[id="presence-1.1-1.1[0]"]')
      yes.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
      present.value = { '1.1[0]': [noor] }
      await nextTick()

      yes.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: no }))
      await new Promise((resolve) => setTimeout(resolve))
      expect(text.text()).toBe('')
      expect(presence.fieldBlurred).toHaveBeenCalledExactlyOnceWith('1.1[0]')
      no.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true, relatedTarget: yes }))
      await new Promise((resolve) => setTimeout(resolve))
      expect(text.text()).toBe('')

      const elsewhere = document.createElement('button')
      document.body.append(elsewhere)
      no.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: elsewhere }))
      await nextTick()
      expect(text.text()).toBe('Noor de Vries werkt hier ook aan')
      elsewhere.remove()
      wrapper.unmount()
    })

    it('takes a focus that goes to nothing on the page for leaving the field', async () => {
      const { wrapper, present } = mountWithPresence(
        { task: flatTask({ type: ['checkbox_option'], options: [{ value: 'a' }, { value: 'b' }] }), instanceId: '1.1[0]', label: 'Vraag' },
      )
      const box = wrapper.find('nldd-checkbox').element
      const text = wrapper.find('[id="presence-1.1-1.1[0]"]')
      box.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
      present.value = { '1.1[0]': [noor] }
      await nextTick()
      expect(text.text()).toBe('')

      box.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: null }))
      await nextTick()
      expect(text.text()).toBe('Noor de Vries werkt hier ook aan')
      wrapper.unmount()
    })

    it('keeps the group and the avatars that stay when a colleague comes or goes, so a focus in them stays', async () => {
      const { wrapper, present } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor] },
      )
      const group = wrapper.find('nldd-avatar-group').element
      const avatar = wrapper.find('nldd-avatar').element

      for (const people of [[noor, sam], [ali, noor, sam, eva], [noor, sam], [noor]]) {
        present.value = { '1.1[0]': people }
        await nextTick()
        expect(wrapper.find('nldd-avatar-group').element).toBe(group)
        expect(wrapper.find('nldd-avatar[name="Noor de Vries"]').element).toBe(avatar)
      }
      wrapper.unmount()
    })

    const described: Array<[string, Partial<FlatTask>, string, string]> = [
      ['text_input', {}, 'nldd-text-field', 'accessible-described-by'],
      ['open_text', { type: ['open_text'] }, 'nldd-text-editor', 'accessible-described-by'],
      ['radio_option', { type: ['radio_option'], options: [{ value: 'ja' }, { value: 'nee' }] }, 'nldd-radio-button-group', 'aria-describedby'],
      ['select_option', { type: ['select_option'], options: [{ value: 'ja' }] }, 'nldd-dropdown', 'accessible-described-by'],
      ['multiselect_scrollable', { type: ['multiselect_scrollable'], options: [{ value: 'ja' }] }, '.form-field__choices', 'aria-describedby'],
      ['date', { type: ['date'] }, 'nldd-date-field', 'accessible-described-by'],
    ]

    it.each(described)('points the %s control at that text', (_type, overrides, control, attribute) => {
      const { wrapper } = mountWithPresence(
        { task: flatTask(overrides), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor] },
      )
      expect(wrapper.find(control).attributes(attribute)).toBe('presence-1.1-1.1[0]')
      wrapper.unmount()
    })

    it('has no such text and no row for a field without a label of its own', () => {
      const { wrapper } = mountWithPresence({ task: flatTask(), instanceId: '1.1[0]' }, { '1.1[0]': [noor] })
      expect(wrapper.find('[id^="presence-"]').exists()).toBe(false)
      expect(wrapper.find('.form-field__footer').exists()).toBe(false)
      expect(wrapper.find('nldd-text-field').attributes('accessible-described-by')).toBeUndefined()
      wrapper.unmount()
    })

    it('keeps the name out of the label that names the input', () => {
      const { wrapper } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [noor] },
      )
      expect(wrapper.find('label').text()).toBe('Vraag')
      expect(wrapper.find('label nldd-avatar').exists()).toBe(false)
      expect(wrapper.find('nldd-text-field').attributes('accessible-label')).toBe('Vraag')
      wrapper.unmount()
    })

    it('takes a name with markup as text', () => {
      const { wrapper } = mountWithPresence(
        { task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' },
        { '1.1[0]': [{ id: 'u-1', name: '<img src=x onerror=alert(1)> Ærøskøbing 李' }] },
      )
      expect(wrapper.find('nldd-avatar').attributes('name')).toBe('<img src=x onerror=alert(1)> Ærøskøbing 李')
      expect(wrapper.find('[id^="presence-"]').text()).toBe('<img src=x onerror=alert(1)> Ærøskøbing 李 werkt hier ook aan')
      expect(drawn(wrapper)).toEqual(['<img src=x onerror=alert(1)> Ærøskøbing 李 werkt hier ook aan'])
      expect(wrapper.find('.form-field__footer img').exists()).toBe(false)
      wrapper.unmount()
    })

    it('does not touch the input or the focus when a colleague arrives', async () => {
      const { wrapper, present } = mountWithPresence({ task: flatTask(), instanceId: '1.1[0]', label: 'Vraag' })
      const field = wrapper.find('nldd-text-field').element as HTMLElement
      field.tabIndex = 0
      field.focus()
      expect(document.activeElement).toBe(field)

      present.value = { '1.1[0]': [noor] }
      await nextTick()

      expect(wrapper.find('nldd-avatar').exists()).toBe(true)
      expect(wrapper.find('nldd-text-field').element).toBe(field)
      expect(document.activeElement).toBe(field)
      wrapper.unmount()
    })

    const types: Array<[string, Partial<FlatTask>, string]> = [
      ['text_input', {}, 'nldd-text-field'],
      ['open_text', { type: ['open_text'] }, 'nldd-text-editor'],
      ['radio_option', { type: ['radio_option'], options: [{ value: 'ja' }, { value: 'nee' }] }, 'nldd-radio-button-field'],
      ['select_option', { type: ['select_option'], options: [{ value: 'ja' }] }, 'select'],
      ['multiselect_scrollable', { type: ['multiselect_scrollable'], options: [{ value: 'ja' }] }, 'nldd-checkbox-field'],
      ['checkbox_option', { type: ['checkbox_option'], options: [{ value: 'ja' }] }, 'nldd-checkbox'],
      ['date', { type: ['date'] }, 'nldd-date-field'],
      ['image', { type: ['image'] }, '.image-field-stub button'],
    ]

    it.each(types)('reports the focus entering and leaving a %s field', (_type, overrides, control) => {
      const { wrapper, presence } = mountWithPresence({
        task: flatTask(overrides),
        instanceId: '1.1[0]',
        label: 'Vraag',
      })
      const el = wrapper.find(control)
      expect(el.exists()).toBe(true)

      el.element.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
      expect(presence.fieldFocused).toHaveBeenCalledExactlyOnceWith('1.1[0]')
      expect(presence.fieldBlurred).not.toHaveBeenCalled()

      el.element.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }))
      expect(presence.fieldBlurred).toHaveBeenCalledExactlyOnceWith('1.1[0]')
      wrapper.unmount()
    })

    it('does not count the focus on the label or its description as being in the field', () => {
      const { wrapper, presence } = mountWithPresence({
        task: flatTask(),
        instanceId: '1.1[0]',
        label: 'Vraag',
        description: 'Uitleg',
      })
      wrapper.find('.form-field__description').element
        .dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }))
      expect(presence.fieldFocused).not.toHaveBeenCalled()
      wrapper.unmount()
    })
  })
})
