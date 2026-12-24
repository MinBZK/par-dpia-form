import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, ref } from 'vue'
import TaskGroup from '../../src/components/task/TaskGroup.vue'
import { CONTENT_READONLY_KEY } from '../../src/injectionKeys'
import { useTaskStore } from '../../src/stores/tasks'
import { useAnswerStore } from '../../src/stores/answers'
import { FormType, type Task } from '../../src/models/dpia'

// Stub FormField to a marker element exposing the props TaskGroup passes.
const FormFieldStub = {
  name: 'FormField',
  props: ['task', 'instanceId', 'label', 'description'],
  template:
    '<div class="form-field-stub" :data-instance="instanceId" :data-task="task && task.id" :data-label="label" :data-description="description"></div>',
}

// ConfirmDeleteDialog uses native <dialog>.showModal which jsdom lacks; stub it
// to re-emit confirm/cancel.
const ConfirmDeleteDialogStub = {
  name: 'ConfirmDeleteDialog',
  props: ['open', 'question', 'confirmText', 'summary'],
  emits: ['confirm', 'cancel'],
  template:
    '<div class="confirm-delete-stub" :data-question="question">' +
    '<button class="stub-confirm" @click="$emit(\'confirm\')">confirm</button>' +
    '<button class="stub-cancel" @click="$emit(\'cancel\')">cancel</button>' +
    '</div>',
}

const mounted: ReturnType<typeof mount>[] = []

function mountGroup(taskId: string, instanceId: string, nestedInBox = false, readonly = false) {
  const w = mount(TaskGroup, {
    props: { taskId, instanceId, nestedInBox },
    global: {
      provide: { [CONTENT_READONLY_KEY as symbol]: ref(readonly) },
      stubs: {
        FormField: FormFieldStub,
        ConfirmDeleteDialog: ConfirmDeleteDialogStub,
      },
    },
  })
  mounted.push(w)
  return w
}

afterEach(async () => {
  // Drain runDelete's queued nextTick(() => syncInstances()) BEFORE unmounting,
  // while pinia is still active, or it rejects during coverage teardown.
  await nextTick()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  while (mounted.length) mounted.pop()!.unmount()
})

function buttonByLabel(wrapper: ReturnType<typeof mountGroup>, text: string) {
  return wrapper.findAll('nldd-button').find((b) => b.attributes('text')?.includes(text))
}

let taskStore: ReturnType<typeof useTaskStore>
let answerStore: ReturnType<typeof useAnswerStore>

beforeEach(() => {
  setActivePinia(createPinia())
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
  taskStore.setActiveNamespace(FormType.DPIA)
  answerStore.setActiveNamespace(FormType.DPIA)
})

const richTree: Task[] = [
  {
    id: '2',
    task: 'Persoonsgegevens',
    type: ['task_group'],
    repeatable: true,
    instance_label_template: 'Gegeven {index}',
    item_name: 'persoonsgegeven',
    tasks: [
      { id: '2.1', task: 'Naam', type: ['text_input'], description: 'De naam' },
      {
        id: '2.2',
        task: 'Categorie',
        type: ['text_input'],
        repeatable: true,
        item_name: 'categorie',
      },
      {
        id: '2.3',
        task: 'Bron',
        type: ['task_group'],
        tasks: [{ id: '2.3.1', task: 'Bronnaam', type: ['text_input'] }],
      },
      {
        id: '2.4',
        task: 'Ontvanger',
        type: ['task_group'],
        repeatable: true,
        tasks: [{ id: '2.4.1', task: 'Ontvangernaam', type: ['text_input'] }],
      },
    ],
  },
]

describe('TaskGroup rendering of a rich repeatable group', () => {
  beforeEach(() => {
    taskStore.init(richTree, true)
  })

  it('renders the instance label from the template (isRepeatable true branch + template path)', () => {
    const w = mountGroup('2', '2[0]')
    expect(w.find('legend').text()).toBe('Gegeven {index}')
  })

  it('renders simple non-repeatable child as a FormField with its label/description', () => {
    const w = mountGroup('2', '2[0]')
    const field = w.findAll('.form-field-stub').find((f) => f.attributes('data-task') === '2.1')
    expect(field).toBeTruthy()
    expect(field!.attributes('data-label')).toBe('Naam')
    expect(field!.attributes('data-description')).toBe('De naam')
  })

  it('renders the repeatable simple field plus its tertiary add button using item_name', () => {
    const w = mountGroup('2', '2[0]')
    const field = w.findAll('.form-field-stub').find((f) => f.attributes('data-task') === '2.2')
    expect(field).toBeTruthy()
    expect(buttonByLabel(w, 'Voeg extra categorie toe')).toBeTruthy()
  })

  it('leaves out the add buttons for a read-only viewer, but keeps the rows', () => {
    const w = mountGroup('2', '2[0]', false, true)
    expect(buttonByLabel(w, 'Voeg extra')).toBeUndefined()
    expect(w.findAll('.form-field-stub').length).toBeGreaterThan(0)
  })

  it('names the group once, through the fieldset and its legend', () => {
    const w = mountGroup('2', '2[0]')
    expect(w.find('fieldset').attributes('aria-labelledby')).toBe('group-2-2[0]-legend')
    expect(w.find('[role="group"]').exists()).toBe(false)
  })

  it('renders a nested TaskGroup for the complex non-repeatable child', () => {
    const w = mountGroup('2', '2[0]')
    const nestedField = w
      .findAll('.form-field-stub')
      .find((f) => f.attributes('data-task') === '2.3.1')
    expect(nestedField).toBeTruthy()
  })

  it('renders a nested TaskGroup for the complex repeatable child plus its add button', () => {
    const w = mountGroup('2', '2[0]')
    const nestedField = w
      .findAll('.form-field-stub')
      .find((f) => f.attributes('data-task') === '2.4.1')
    expect(nestedField).toBeTruthy()
    expect(buttonByLabel(w, 'Voeg extra ontvanger toe')).toBeTruthy()
  })

  it('draws the repeatable instance and the add card as tinted boxes on a plain page', () => {
    const w = mountGroup('2', '2[0]')
    const boxes = w.findAll('nldd-box')
    expect(boxes.length).toBe(2)
    expect(boxes.every((box) => box.attributes('background') === 'tinted')).toBe(true)
    // The box has no inset of its own; the container carries it.
    expect(boxes[0].find('nldd-container').attributes('padding')).toBe('16')
  })

  it('steps the boxes up to the base surface when the group itself sits in a box', () => {
    const w = mountGroup('2', '2[0]', true)
    const boxes = w.findAll('nldd-box')
    expect(boxes.length).toBe(2)
    expect(boxes.every((box) => box.attributes('background') === 'base')).toBe(true)
  })
})

describe('TaskGroup add-button click handlers and item_name fallbacks', () => {
  const tree: Task[] = [
    {
      id: '2',
      task: 'Groep',
      type: ['task_group'],
      tasks: [
        { id: '2.1', task: 'Categorie', type: ['text_input'], repeatable: true },
        {
          id: '2.2',
          task: 'Ontvanger',
          type: ['task_group'],
          repeatable: true,
          item_name: 'ontvanger',
          tasks: [{ id: '2.2.1', task: 'Naam', type: ['text_input'] }],
        },
      ],
    },
  ]

  beforeEach(() => {
    taskStore.init(tree, true)
  })

  it('simple repeatable add button uses the lowercased task text when item_name is absent', () => {
    const w = mountGroup('2', '2')
    expect(buttonByLabel(w, 'Voeg extra categorie toe')).toBeTruthy()
  })

  it('clicking the simple repeatable add button creates a new instance of 2.1', async () => {
    const w = mountGroup('2', '2')
    expect(taskStore.getInstanceIdsForTask('2.1', '2')).toEqual(['2.1[0]'])
    await buttonByLabel(w, 'Voeg extra categorie toe')!.trigger('click')
    await nextTick()
    expect(taskStore.getInstanceIdsForTask('2.1', '2')).toEqual(['2.1[0]', '2.1[1]'])
  })

  it('clicking the complex repeatable add button creates a new instance of 2.2', async () => {
    const w = mountGroup('2', '2')
    expect(taskStore.getInstanceIdsForTask('2.2', '2')).toEqual(['2.2[0]'])
    await buttonByLabel(w, 'Voeg extra ontvanger toe')!.trigger('click')
    await nextTick()
    expect(taskStore.getInstanceIdsForTask('2.2', '2')).toEqual(['2.2[0]', '2.2[1]'])
  })
})

describe('TaskGroup non-repeatable parent (isRepeatable false / fallback label)', () => {
  it('uses task.task as the legend when no template and not repeatable, and shows no parent delete button', () => {
    const tree: Task[] = [
      {
        id: '3',
        task: 'Beoordeling',
        type: ['task_group'],
        tasks: [{ id: '3.1', task: 'Score', type: ['text_input'] }],
      },
    ]
    taskStore.init(tree, true)
    const w = mountGroup('3', '3')
    expect(w.find('legend').text()).toBe('Beoordeling')
    expect(buttonByLabel(w, 'Verwijder')).toBeUndefined()
  })

  it('uses task.task as the legend when repeatable but no template (ternary repeatable branch)', () => {
    const tree: Task[] = [
      {
        id: '4',
        task: 'Herhaalbaar zonder template',
        type: ['task_group'],
        repeatable: true,
        tasks: [{ id: '4.1', task: 'Veld', type: ['text_input'] }],
      },
    ]
    taskStore.init(tree, true)
    const w = mountGroup('4', '4[0]')
    expect(w.find('legend').text()).toBe('Herhaalbaar zonder template')
  })
})

describe('TaskGroup missingSourceMessage', () => {
  const mappingTree: Task[] = [
    {
      id: '3',
      task: 'Verwerkingen',
      type: ['task_group'],
      repeatable: true,
      tasks: [{ id: '3.1', task: 'Verwerkingsnaam', type: ['text_input'] }],
    },
    {
      id: '6',
      task: 'Beveiliging',
      type: ['task_group'],
      repeatable: true,
      dependencies: [
        { type: 'instance_mapping', action: 'create', source: { id: '3.1' } },
      ],
      tasks: [{ id: '6.1', task: 'Maatregel', type: ['text_input'] }],
    },
  ]

  it('returns null when there is no instance_mapping dependency (no warning, body shown)', () => {
    taskStore.init(mappingTree, true)
    const w = mountGroup('3', '3[0]')
    expect(w.find('nldd-banner[variant="warning"]').exists()).toBe(false)
    expect(w.findAll('.form-field-stub').length).toBeGreaterThan(0)
  })

  it('shows the warning message when the mapped source answer is still empty', async () => {
    taskStore.init(mappingTree, true)
    taskStore.setInstanceMappingSource('6[0]', '3.1[0]')
    const w = mountGroup('6', '6[0]')
    await nextTick()
    const alert = w.find('nldd-banner[variant="warning"]')
    expect(alert.exists()).toBe(true)
    expect(alert.attributes('text')).toContain(
      'Vul eerst "Verwerkingsnaam" in bij sectie "3. Verwerkingen".',
    )
    expect(w.find('.form-field-stub').exists()).toBe(false)
  })

  it('returns null (no warning) when the mapped source answer has a value', async () => {
    taskStore.init(mappingTree, true)
    taskStore.setInstanceMappingSource('6[0]', '3.1[0]')
    answerStore.setAnswer('3.1[0]', 'Salarisadministratie')
    const w = mountGroup('6', '6[0]')
    await nextTick()
    expect(w.find('nldd-banner[variant="warning"]').exists()).toBe(false)
    expect(w.findAll('.form-field-stub').length).toBeGreaterThan(0)
  })

  it('returns null when the mapping dependency lacks a source id', () => {
    const tree: Task[] = [
      {
        id: '6',
        task: 'Beveiliging',
        type: ['task_group'],
        repeatable: true,
        dependencies: [{ type: 'instance_mapping', action: 'create' }],
        tasks: [{ id: '6.1', task: 'Maatregel', type: ['text_input'] }],
      },
    ]
    taskStore.init(tree, true)
    const w = mountGroup('6', '6[0]')
    expect(w.find('nldd-banner[variant="warning"]').exists()).toBe(false)
  })

  it('returns null when the instance is not mapped to a source (no mappedFromInstanceId)', () => {
    taskStore.init(mappingTree, true)
    const w = mountGroup('6', '6[0]')
    expect(w.find('nldd-banner[variant="warning"]').exists()).toBe(false)
  })
})

describe('TaskGroup repeatable simple field: delete button visibility', () => {
  const simpleRepeatableTree: Task[] = [
    {
      id: '2',
      task: 'Persoonsgegevens',
      type: ['task_group'],
      tasks: [{ id: '2.1', task: 'Categorie', type: ['text_input'], repeatable: true }],
    },
  ]

  it('hides the per-instance delete button when only one instance exists', () => {
    taskStore.init(simpleRepeatableTree, true)
    const w = mountGroup('2', '2')
    expect(buttonByLabel(w, 'Verwijder veld')).toBeUndefined()
    expect(buttonByLabel(w, 'Voeg extra')).toBeTruthy()
  })

  it('shows a delete button per repeatable instance once more than one exists', async () => {
    taskStore.init(simpleRepeatableTree, true)
    taskStore.addRepeatableTaskInstance('2.1', '2')
    const w = mountGroup('2', '2')
    await nextTick()
    const deleteButtons = w.findAll('nldd-button').filter((b) => b.attributes('text')?.includes('Verwijder veld'))
    expect(deleteButtons.length).toBe(2)
  })
})

describe('TaskGroup delete flow without impacted answers (runDelete direct path)', () => {
  const simpleRepeatableTree: Task[] = [
    {
      id: '2',
      task: 'Persoonsgegevens',
      type: ['task_group'],
      tasks: [{ id: '2.1', task: 'Categorie', type: ['text_input'], repeatable: true }],
    },
  ]

  it('deletes immediately (no confirm dialog) when there are no impacted answers', async () => {
    taskStore.init(simpleRepeatableTree, true)
    taskStore.addRepeatableTaskInstance('2.1', '2')
    expect(taskStore.getInstanceIdsForTask('2.1', '2')).toEqual(['2.1[0]', '2.1[1]'])

    const w = mountGroup('2', '2')
    await nextTick()
    const deleteButton = w.findAll('nldd-button').filter((b) => b.attributes('text')?.includes('Verwijder veld'))[1]
    await deleteButton.trigger('click')
    await nextTick()

    expect(w.find('.confirm-delete-stub').exists()).toBe(false)
    expect(taskStore.getInstanceIdsForTask('2.1', '2')).toEqual(['2.1[0]'])
  })
})

describe('TaskGroup parent-instance delete button (isRepeatable && canCreate && hasMoreThanOneInstance)', () => {
  const repeatableGroupTree: Task[] = [
    {
      id: '2',
      task: 'Persoonsgegeven',
      type: ['task_group'],
      repeatable: true,
      item_name: 'persoonsgegeven',
      tasks: [{ id: '2.1', task: 'Naam', type: ['text_input'] }],
    },
  ]

  it('shows the parent delete button (with item_name) when more than one group instance exists', async () => {
    taskStore.init(repeatableGroupTree, true)
    taskStore.addRepeatableTaskInstance('2')
    const w = mountGroup('2', '2[0]')
    await nextTick()
    expect(buttonByLabel(w, 'Verwijder persoonsgegeven')).toBeTruthy()
  })

  it('falls back to plain task text in the parent delete label when item_name is absent', async () => {
    const tree: Task[] = [
      {
        id: '2',
        task: 'Persoonsgegeven',
        type: ['task_group'],
        repeatable: true,
        tasks: [{ id: '2.1', task: 'Naam', type: ['text_input'] }],
      },
    ]
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    const w = mountGroup('2', '2[0]')
    await nextTick()
    expect(buttonByLabel(w, 'Verwijder persoonsgegeven')).toBeTruthy()
  })

  it('hides the parent delete button when only one group instance exists', () => {
    taskStore.init(repeatableGroupTree, true)
    const w = mountGroup('2', '2[0]')
    expect(buttonByLabel(w, 'Verwijder persoonsgegeven')).toBeUndefined()
  })
})

describe('TaskGroup delete flow WITH impacted answers (confirm dialog)', () => {
  const tree: Task[] = [
    {
      id: '2',
      task: 'Persoonsgegeven',
      type: ['task_group'],
      repeatable: true,
      instance_label_template: 'Gegeven {index}',
      item_name: 'persoonsgegeven',
      tasks: [{ id: '2.1', task: 'Naam', type: ['text_input'] }],
    },
  ]

  beforeEach(() => {
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    answerStore.setAnswer('2.1[1]', 'Emailadres')
  })

  it('opens the confirm dialog with a rendered label when deleting an impacted instance', async () => {
    const w = mountGroup('2', '2[1]')
    await nextTick()
    const deleteButton = buttonByLabel(w, 'Verwijder persoonsgegeven')!
    await deleteButton.trigger('click')
    await nextTick()
    const dialog = w.find('.confirm-delete-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('data-question')).toBe('Weet je zeker dat je "Gegeven {index}" wilt verwijderen?')
  })

  it('confirmPendingDelete removes the instance and closes the dialog', async () => {
    const w = mountGroup('2', '2[1]')
    await nextTick()
    await buttonByLabel(w, 'Verwijder persoonsgegeven')!.trigger('click')
    await nextTick()
    expect(taskStore.getInstanceById('2[1]')).not.toBeNull()

    await w.find('.stub-confirm').trigger('click')
    await nextTick()
    expect(w.find('.confirm-delete-stub').exists()).toBe(false)
    expect(taskStore.getInstanceById('2[1]')).toBeNull()
  })

  it('cancelPendingDelete clears the pending state without deleting', async () => {
    const w = mountGroup('2', '2[1]')
    await nextTick()
    await buttonByLabel(w, 'Verwijder persoonsgegeven')!.trigger('click')
    await nextTick()
    expect(w.find('.confirm-delete-stub').exists()).toBe(true)

    await w.find('.stub-cancel').trigger('click')
    await nextTick()
    expect(w.find('.confirm-delete-stub').exists()).toBe(false)
    expect(taskStore.getInstanceById('2[1]')).not.toBeNull()
  })
})

describe('TaskGroup names the row that goes in the confirm dialog', () => {
  const labelAfterDelete = async (w: ReturnType<typeof mountGroup>, button: string, nth = 0) => {
    await nextTick()
    await w.findAll('nldd-button').filter((b) => b.attributes('text') === button)[nth].trigger('click')
    await nextTick()
    return w.find('.confirm-delete-stub').attributes('data-question')!.match(/"(.*)"/)![1]
  }

  it('names a repeatable field, not the group around it, by its place on screen', async () => {
    taskStore.init([
      {
        id: '1.actiepunten',
        task: 'Actiepunten Deel 1',
        type: ['task_group'],
        tasks: [{ id: '1.actiepunten.tekst', task: 'Actiepunt', type: ['open_text'], repeatable: true }],
      },
    ], true)
    taskStore.addRepeatableTaskInstance('1.actiepunten.tekst', '1.actiepunten')
    taskStore.addRepeatableTaskInstance('1.actiepunten.tekst', '1.actiepunten')
    // Leaves a gap in the numbering: [0] and [2] are the first and second row.
    taskStore.removeRepeatableTaskInstance('1.actiepunten.tekst[1]')
    answerStore.setAnswer('1.actiepunten.tekst[2]', 'Bel de FG')

    const w = mountGroup('1.actiepunten', '1.actiepunten')
    expect(await labelAfterDelete(w, 'Verwijder veld', 1)).toBe('Actiepunt 2')
  })

  it('uses the item name of the delete button, counted within its own parent', async () => {
    taskStore.init([
      {
        id: '8',
        task: 'Verwerking',
        type: ['task_group'],
        repeatable: true,
        tasks: [
          {
            id: '8.1',
            task: 'Verwerkingslocaties',
            type: ['task_group'],
            repeatable: true,
            item_name: 'verwerkingslocatie',
            tasks: [{ id: '8.1.1', task: 'Land', type: ['text_input'] }],
          },
        ],
      },
    ], true)
    const secondParent = taskStore.addRepeatableTaskInstance('8')
    const second = taskStore.addRepeatableTaskInstance('8.1', secondParent)
    const land = taskStore.getInstanceById(second)!.childInstanceIds[0]
    answerStore.setAnswer(land, 'Nederland')

    const w = mountGroup('8.1', second)
    expect(await labelAfterDelete(w, 'Verwijder verwerkingslocatie')).toBe('Verwerkingslocatie 2')
  })

  it('shows an answer in the label template as typed', async () => {
    taskStore.init([
      { id: '3', task: 'Naam', type: ['text_input'] },
      {
        id: '6',
        task: 'Verwerkingen',
        type: ['task_group'],
        repeatable: true,
        instance_label_template: 'Verwerking {3}',
        tasks: [{ id: '6.1', task: 'Doel', type: ['text_input'] }],
      },
    ], true)
    const second = taskStore.addRepeatableTaskInstance('6')
    taskStore.setInstanceMappingSource(second, '3')
    answerStore.setAnswer('3', 'Jansen & <Zn>')
    answerStore.setAnswer('6.1[1]', 'Administratie')

    const w = mountGroup('6', second)
    expect(await labelAfterDelete(w, 'Verwijder verwerkingen')).toBe('Verwerking Jansen & <Zn>')
  })
})

describe('TaskGroup handleDelete label fallback when target instance/template missing', () => {
  const tree: Task[] = [
    {
      id: '2',
      task: '<b>Persoonsgegeven</b>',
      type: ['task_group'],
      repeatable: true,
      tasks: [{ id: '2.1', task: 'Naam', type: ['text_input'] }],
    },
  ]

  it('uses the plain task text (tags stripped) when no instance_label_template', async () => {
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    answerStore.setAnswer('2.1[1]', 'Emailadres')
    const w = mountGroup('2', '2[1]')
    await nextTick()
    await buttonByLabel(w, 'Verwijder')!.trigger('click')
    await nextTick()
    const dialog = w.find('.confirm-delete-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('data-question')).toBe('Weet je zeker dat je "Persoonsgegeven 2" wilt verwijderen?')
  })
})

describe('TaskGroup confirmPendingDelete early return guard', () => {
  it('does nothing when there is no pending delete', () => {
    const tree: Task[] = [
      {
        id: '2',
        task: 'Groep',
        type: ['task_group'],
        tasks: [{ id: '2.1', task: 'Naam', type: ['text_input'] }],
      },
    ]
    taskStore.init(tree, true)
    const w = mountGroup('2', '2')
    const vm = w.vm as unknown as { confirmPendingDelete: () => void }
    expect(() => vm.confirmPendingDelete()).not.toThrow()
  })
})

describe('TaskGroup hasMoreThanOneInstance via child without explicit parentInstanceId', () => {
  it('resolves the parent from the current instance when parentInstanceId is omitted', async () => {
    const tree: Task[] = [
      {
        id: '2',
        task: 'Groep',
        type: ['task_group'],
        tasks: [
          {
            id: '2.1',
            task: 'Sub',
            type: ['task_group'],
            repeatable: true,
            item_name: 'sub',
            tasks: [{ id: '2.1.1', task: 'Naam', type: ['text_input'] }],
          },
        ],
      },
    ]
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2.1', '2')
    const w = mountGroup('2.1', '2.1[0]')
    await nextTick()
    expect(buttonByLabel(w, 'Verwijder sub')).toBeTruthy()
  })
})

describe('TaskGroup complex repeatable add button hidden when no visible instance', () => {
  const tree: Task[] = [
    {
      id: '2',
      task: 'Groep',
      type: ['task_group'],
      tasks: [
        { id: '2.0', task: 'Schakelaar', type: ['radio_option'] },
        {
          id: '2.1',
          task: 'Verborgen subgroep',
          type: ['task_group'],
          repeatable: true,
          item_name: 'subgroep',
          dependencies: [
            {
              type: 'conditional',
              action: 'show',
              condition: { id: '2.0', operator: 'equals', value: true },
            },
          ],
          tasks: [{ id: '2.1.1', task: 'Naam', type: ['text_input'] }],
        },
      ],
    },
  ]

  it('hides both the nested group and its add button while the condition is unmet', async () => {
    taskStore.init(tree, true)
    const w = mountGroup('2', '2')
    await nextTick()
    expect(w.findAll('.form-field-stub').find((f) => f.attributes('data-task') === '2.1.1')).toBeFalsy()
    expect(buttonByLabel(w, 'Voeg extra subgroep toe')).toBeUndefined()
  })

  it('shows the nested group and add button once the condition is met (hasVisibleInstance true)', async () => {
    taskStore.init(tree, true)
    answerStore.setAnswer('2.0', 'true')
    const w = mountGroup('2', '2')
    await nextTick()
    expect(
      w.findAll('.form-field-stub').find((f) => f.attributes('data-task') === '2.1.1'),
    ).toBeTruthy()
    expect(buttonByLabel(w, 'Voeg extra subgroep toe')).toBeTruthy()
  })
})

describe('TaskGroup simple repeatable field hidden by condition (shouldShowTask false in rep loop)', () => {
  it('does not render a repeatable simple field when its condition is unmet', async () => {
    const tree: Task[] = [
      {
        id: '2',
        task: 'Groep',
        type: ['task_group'],
        tasks: [
          { id: '2.0', task: 'Schakelaar', type: ['radio_option'] },
          {
            id: '2.1',
            task: 'Verborgen veld',
            type: ['text_input'],
            repeatable: true,
            item_name: 'veld',
            dependencies: [
              {
                type: 'conditional',
                action: 'show',
                condition: { id: '2.0', operator: 'equals', value: 'true' },
              },
            ],
          },
        ],
      },
    ]
    taskStore.init(tree, true)
    const w = mountGroup('2', '2')
    await nextTick()
    expect(w.findAll('.form-field-stub').find((f) => f.attributes('data-task') === '2.1')).toBeFalsy()
  })
})

describe('TaskGroup non-repeatable simple/complex children hidden by condition', () => {
  it('hides a non-repeatable simple field and a non-repeatable group when condition unmet', async () => {
    const tree: Task[] = [
      {
        id: '2',
        task: 'Groep',
        type: ['task_group'],
        tasks: [
          { id: '2.0', task: 'Schakelaar', type: ['radio_option'] },
          {
            id: '2.1',
            task: 'Verborgen veld',
            type: ['text_input'],
            dependencies: [
              {
                type: 'conditional',
                action: 'show',
                condition: { id: '2.0', operator: 'equals', value: 'true' },
              },
            ],
          },
          {
            id: '2.2',
            task: 'Verborgen groep',
            type: ['task_group'],
            dependencies: [
              {
                type: 'conditional',
                action: 'show',
                condition: { id: '2.0', operator: 'equals', value: 'true' },
              },
            ],
            tasks: [{ id: '2.2.1', task: 'Sub', type: ['text_input'] }],
          },
        ],
      },
    ]
    taskStore.init(tree, true)
    const w = mountGroup('2', '2')
    await nextTick()
    expect(w.findAll('.form-field-stub').find((f) => f.attributes('data-task') === '2.1')).toBeFalsy()
    expect(
      w.findAll('.form-field-stub').find((f) => f.attributes('data-task') === '2.2.1'),
    ).toBeFalsy()
  })
})

describe('TaskGroup hasVisibleInstance returns false when no instances exist (length 0)', () => {
  it('hides the complex repeatable add button when the child has zero instances', async () => {
    const tree: Task[] = [
      {
        id: '2',
        task: 'Groep',
        type: ['task_group'],
        tasks: [
          {
            id: '2.1',
            task: 'Subgroep',
            type: ['task_group'],
            repeatable: true,
            item_name: 'subgroep',
            tasks: [{ id: '2.1.1', task: 'Naam', type: ['text_input'] }],
          },
        ],
      },
    ]
    taskStore.init(tree, true)
    taskStore.removeRepeatableTaskInstance('2.1[0]')
    expect(taskStore.getInstanceIdsForTask('2.1', '2')).toEqual([])

    const w = mountGroup('2', '2')
    await nextTick()
    expect(buttonByLabel(w, 'Voeg extra subgroep toe')).toBeUndefined()
  })
})

describe('TaskGroup handleDelete with a missing target instance (targetTask null → plain text label)', () => {
  it('falls back to the group task text when the deleted instance no longer exists', async () => {
    const tree: Task[] = [
      {
        id: '2',
        task: '<i>Persoonsgegeven</i>',
        type: ['task_group'],
        repeatable: true,
        tasks: [{ id: '2.1', task: 'Naam', type: ['text_input'] }],
      },
    ]
    taskStore.init(tree, true)
    // Answer on an instance id with no registered TaskInstance: an impact is
    // reported but getInstanceById returns null.
    answerStore.setAnswer('2[5]', 'Weesantwoord')

    const w = mountGroup('2', '2[0]')
    const vm = w.vm as unknown as { handleDelete: (id: string) => void }
    vm.handleDelete('2[5]')
    await nextTick()

    const dialog = w.find('.confirm-delete-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.attributes('data-question')).toBe('Weet je zeker dat je "Persoonsgegeven" wilt verwijderen?')

    await w.find('.stub-confirm').trigger('click')
    await nextTick()
    expect(w.find('.confirm-delete-stub').exists()).toBe(false)
    expect(answerStore.getAnswer('2[5]')).toBeNull()
  })
})

describe('TaskGroup collectInstanceIds recurses through child instances on delete', () => {
  it('removes a group instance and all its nested child answers', async () => {
    const tree: Task[] = [
      {
        id: '2',
        task: 'Groep',
        type: ['task_group'],
        repeatable: true,
        item_name: 'groep',
        tasks: [
          {
            id: '2.1',
            task: 'Subgroep',
            type: ['task_group'],
            tasks: [{ id: '2.1.1', task: 'Naam', type: ['text_input'] }],
          },
        ],
      },
    ]
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    answerStore.setAnswer('2.1.1[1]', 'Naamwaarde')
    expect(answerStore.getAnswer('2.1.1[1]')).toBe('Naamwaarde')

    const w = mountGroup('2', '2[1]')
    await nextTick()
    await buttonByLabel(w, 'Verwijder groep')!.trigger('click')
    await nextTick()
    await w.find('.stub-confirm').trigger('click')
    await nextTick()

    expect(taskStore.getInstanceById('2[1]')).toBeNull()
    expect(taskStore.getInstanceById('2.1.1[1]')).toBeNull()
    expect(answerStore.getAnswer('2.1.1[1]')).toBeNull()
  })
})

describe('TaskGroup instanceLabel: prefixQuestionIds', () => {
  it('prefixes the group legend with the task id when prefixQuestionIds is enabled and the group is official', async () => {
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

    taskStore.init(
      [
        {
          id: '3',
          task: 'Officiele groep',
          type: ['task_group'],
          is_official_id: true,
          tasks: [{ id: '3.1', task: 'Veld', type: ['text_input'] }],
        },
      ] as unknown as Task[],
      true,
    )

    const w = mountGroup('3', '3[0]')
    expect(w.find('legend').text()).toBe('3 Officiele groep')
  })

  it('renders a nested group legend with the label-sized class and shows the group description when prefixQuestionIds is on', async () => {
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

    taskStore.init(
      [
        {
          id: '6',
          task: 'Buitenste groep',
          type: ['task_group'],
          tasks: [
            {
              id: '6.1',
              task: 'Binnenste groep',
              type: ['task_group'],
              is_official_id: true,
              description: 'Groepsuitleg',
              tasks: [{ id: '6.1.1', task: 'Veld', type: ['text_input'] }],
            },
          ],
        },
      ] as unknown as Task[],
      true,
    )

    const w = mountGroup('6.1', '6.1[0]')
    // isNestedGroup && prefixQuestionIds -> label-sized legend class.
    const legend = w.find('legend')
    expect(legend.classes()).toContain('task-fieldset__legend--sub')
    // Group description rendered (task.description && prefixQuestionIds).
    expect(w.html()).toContain('Groepsuitleg')
  })
})

describe('TaskGroup isNestedGroup: parent lookup failure', () => {
  it('treats the group as non-nested when its parentId points at a missing task (taskById catch)', () => {
    taskStore.init(
      [
        {
          id: '5',
          task: 'Groep',
          type: ['task_group'],
          tasks: [{ id: '5.1', task: 'Veld', type: ['text_input'] }],
        },
      ] as unknown as Task[],
      true,
    )

    // Point the group at a parent that does not exist so taskById throws inside
    // isNestedGroup and the catch returns false.
    taskStore.flatTasks[FormType.DPIA]['5'].parentId = 'ontbrekend'

    const w = mountGroup('5', '5[0]')
    // A non-nested group renders its legend with the heading-sized font (not the
    // nested label-sized variant). The catch branch simply yields isNestedGroup=false.
    expect(w.find('legend').exists()).toBe(true)
    expect(w.find('legend').text()).toBe('Groep')
  })

  it('treats the group as non-nested when the parent exists but has no type (optional-chaining + ?? false)', () => {
    taskStore.init(
      [
        {
          id: '8',
          task: 'Ouder zonder type',
          type: ['task_group'],
          tasks: [
            {
              id: '8.1',
              task: 'Kindgroep',
              type: ['task_group'],
              tasks: [{ id: '8.1.1', task: 'Veld', type: ['text_input'] }],
            },
          ],
        },
      ] as unknown as Task[],
      true,
    )

    // Remove the parent's type so taskById(parentId).type is undefined -> the
    // optional chaining yields undefined -> `?? false`.
    ;(taskStore.flatTasks[FormType.DPIA]['8'] as { type?: unknown }).type = undefined

    const w = mountGroup('8.1', '8.1[0]')
    expect(w.find('legend').exists()).toBe(true)
  })

  it('treats the group as non-nested when the parent is not a task_group (includes false)', () => {
    taskStore.init(
      [
        {
          id: '9',
          task: 'Niet-groep ouder',
          type: ['signing'],
          tasks: [
            {
              id: '9.1',
              task: 'Kindgroep',
              type: ['task_group'],
              tasks: [{ id: '9.1.1', task: 'Veld', type: ['text_input'] }],
            },
          ],
        },
      ] as unknown as Task[],
      true,
    )

    const w = mountGroup('9.1', '9.1[0]')
    expect(w.find('legend').exists()).toBe(true)
  })
})

describe('TaskGroup read-only role cannot remove items', () => {
  const tree: Task[] = [
    {
      id: '2',
      task: 'Persoonsgegevens',
      type: ['task_group'],
      repeatable: true,
      item_name: 'persoonsgegeven',
      tasks: [{ id: '2.1', task: 'Categorie', type: ['text_input'], repeatable: true }],
    },
  ]

  it('shows no delete buttons with more than one item', async () => {
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    taskStore.addRepeatableTaskInstance('2.1', '2[0]')
    const w = mountGroup('2', '2[0]', false, true)
    await nextTick()
    expect(buttonByLabel(w, 'Verwijder')).toBeUndefined()
  })

  it('does not delete when a confirmed delete still reaches the handler', async () => {
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    const w = mountGroup('2', '2[1]', false, true)
    const vm = w.vm as unknown as { pendingDelete: unknown; confirmPendingDelete: () => void }
    vm.pendingDelete = { instanceId: '2[1]', label: 'x', summary: { total: 0, bySection: [] } }
    vm.confirmPendingDelete()
    await nextTick()
    expect(taskStore.getInstanceById('2[1]')).not.toBeNull()
  })
})

describe('TaskGroup focus after a removal', () => {
  const tree: Task[] = [
    {
      id: '2',
      task: 'Persoonsgegevens',
      type: ['task_group'],
      repeatable: true,
      item_name: 'persoonsgegeven',
      tasks: [{ id: '2.1', task: 'Categorie', type: ['text_input'], repeatable: true, item_name: 'categorie' }],
    },
  ]

  function mountAttached(taskId: string, instanceId: string) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const w = mount(TaskGroup, {
      props: { taskId, instanceId },
      attachTo: host,
      global: {
        provide: { [CONTENT_READONLY_KEY as symbol]: ref(false) },
        stubs: { FormField: FormFieldStub, ConfirmDeleteDialog: ConfirmDeleteDialogStub },
      },
    })
    mounted.push(w)
    return w
  }

  async function flush() {
    await nextTick()
    await nextTick()
  }

  it('moves focus to the add button after a repeatable field is removed', async () => {
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2.1', '2[0]')
    const w = mountAttached('2', '2[0]')
    await nextTick()
    const addButton = buttonByLabel(w, 'Voeg extra categorie toe')!
    expect(addButton.attributes('id')).toBe('add-2.1-2[0]')
    const focusSpy = vi.spyOn(addButton.element as HTMLElement, 'focus')
    const deleteButtons = w.findAll('nldd-button').filter((b) => b.attributes('text') === 'Verwijder veld')
    await deleteButtons[1].trigger('click')
    await flush()
    expect(focusSpy).toHaveBeenCalled()
  })

  it('moves focus to the previous item when a group removes itself', async () => {
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    const first = mountAttached('2', '2[0]')
    const second = mountAttached('2', '2[1]')
    await nextTick()
    await buttonByLabel(second, 'Verwijder persoonsgegeven')!.trigger('click')
    await flush()
    expect(taskStore.getInstanceById('2[1]')).toBeNull()
    expect(document.activeElement).toBe(first.find('legend').element)
    expect(first.find('legend').attributes('tabindex')).toBe('-1')
  })

  it('moves focus to the next item when the first one removes itself', async () => {
    taskStore.init(tree, true)
    taskStore.addRepeatableTaskInstance('2')
    const first = mountAttached('2', '2[0]')
    const second = mountAttached('2', '2[1]')
    await nextTick()
    await buttonByLabel(first, 'Verwijder persoonsgegeven')!.trigger('click')
    await flush()
    expect(document.activeElement).toBe(second.find('legend').element)
  })

  it('leaves focus alone when the removed instance is unknown or has no neighbour', async () => {
    taskStore.init(tree, true)
    const w = mountAttached('2', '2[0]')
    const vm = w.vm as unknown as { focusTargetAfterDelete: (id: string) => string | undefined }
    expect(vm.focusTargetAfterDelete('bestaat-niet')).toBeUndefined()
    expect(vm.focusTargetAfterDelete('2[0]')).toBeUndefined()
  })
})
