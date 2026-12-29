import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import Ajv2020 from 'ajv/dist/2020'
import addFormats from 'ajv-formats'
import dpia from '../../../sources/generated/DPIA.json' with { type: 'json' }
import outputSchema from '../../../schemas/assessment-output.v2.schema.json' with { type: 'json' }
import { useTaskDependencies } from '../src/composables/useTaskDependencies'
import { FormType, type Task } from '../src/models/dpia'
import { OUTPUT_SCHEMA_URL, type GroupedAnswerValue } from '../src/models/assessmentState'
import { useAnswerStore } from '../src/stores/answers'
import { parseInstanceId, useTaskStore } from '../src/stores/tasks'
import { applyStateToStores, rebuildRepeatableInstances, rowsOfState } from '../src/utils/applyState'
import { collectDeletedInstances, findImpactedByDelete } from '../src/utils/impactedAnswers'
import { shouldShowTask } from '../src/utils/dependency'
import { flattenGroupedAnswers, groupAnswers } from '../src/utils/groupedAnswers'

type Answers = Record<string, GroupedAnswerValue>

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

let taskStore: ReturnType<typeof useTaskStore>
let answerStore: ReturnType<typeof useAnswerStore>
let sync: () => void

// The same order as Form.vue.
function open(answers?: Answers) {
  setActivePinia(createPinia())
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
  taskStore.setActiveNamespace(FormType.DPIA)
  answerStore.setActiveNamespace(FormType.DPIA)
  taskStore.init((dpia as unknown as { tasks: Task[] }).tasks, true)
  if (answers) {
    applyStateToStores({ metadata: { createdAt: '' }, answers }, taskStore, answerStore)
    rebuildRepeatableInstances(taskStore, answerStore, answers)
  }
  const { syncInstances } = useTaskDependencies()
  sync = () => syncInstances.value()
  sync()
}

const save = (): Answers => JSON.parse(JSON.stringify(
  groupAnswers(answerStore.answers.dpia, taskStore.flatTasks.dpia, taskStore.taskInstances.dpia),
))

const rows = (taskId: string, parentId: string) => taskStore.getInstanceIdsForTask(taskId, parentId)

function addProcessing(name: string) {
  const index = taskStore.addRepeatableTaskInstance('3.1', '3').match(/\d+(?=\]$)/)![0]
  answerStore.setAnswer(`3.1.1[${index}]`, name)
  sync()
}

function addRow(taskId: string, parentId: string, fieldId: string, value: string) {
  const id = taskStore.addRepeatableTaskInstance(taskId, parentId)
  answerStore.setAnswer(id.replace(taskId, fieldId), value)
  sync()
}

/** The saved state as it was before rows named their parent row. */
function withoutParentRows(answers: Answers): Answers {
  return Object.fromEntries(Object.entries(answers).map(([key, value]) => [
    key,
    Array.isArray(value)
      ? value.map((row) => Object.fromEntries(
        Object.entries(row).filter(([k, v]) => k === '_index' || typeof v !== 'number'),
      ))
      : value,
  ])) as Answers
}

describe('rows within a data processing of the DPIA', () => {
  beforeEach(() => {
    open()
    answerStore.setAnswer('3.1.1[0]', 'Verwerking A')
    answerStore.setAnswer('6.1.1.1[0]', 'Partij een')
    addRow('6.1.1', '6.1[0]', '6.1.1.1', 'Partij twee')
    addRow('5.1.1', '5.1[0]', '5.1.1', 'Doel twee')
  })

  it('come back after a reload, with the rows that follow them', () => {
    open(save())

    expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[0]', '6.1.1[1]'])
    expect(answerStore.getAnswer(rows('6.1.1.1', '6.1.1[1]')[0])).toBe('Partij twee')
    expect(rows('5.1.1', '5.1[0]')).toEqual(['5.1.1[0]', '5.1.1[1]'])
    expect(rows('5.1', '5')).toEqual(['5.1[0]'])
    expect(rows('7.1', '7')).toEqual(['7.1[0]', '7.1[1]'])
  })

  it('stay with their processing when another one is added, also after a reload', () => {
    addProcessing('Verwerking B')
    const check = () => {
      expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[0]', '6.1.1[1]'])
      expect(rows('6.1.1', '6.1[1]')).toEqual(['6.1.1[2]'])
      expect(rows('5.1.1', '5.1[0]')).toEqual(['5.1.1[0]', '5.1.1[1]'])
      expect(rows('5.1.1', '5.1[1]')).toEqual(['5.1.1[2]'])
    }
    check()
    const saved = save()
    open(saved)
    check()
    expect(save()).toEqual(saved)
  })

  it('name their parent row in the file only where the index does not', () => {
    addProcessing('Verwerking B')
    const saved = save()

    expect(saved['6.1.1']).toEqual([
      { _index: 0, '6.1.1.1': answerStore.answers.dpia['6.1.1.1[0]'] },
      { _index: 1, '6.1': 0, '6.1.1.1': answerStore.answers.dpia['6.1.1.1[1]'] },
      { _index: 2, '6.1': 1 },
    ])
    expect(Object.keys(flattenGroupedAnswers(saved)).filter((key) => key.startsWith('6.1['))).toEqual([])

    const ajv = new Ajv2020()
    addFormats(ajv)
    const file = {
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00Z' },
      answers: saved,
    }
    expect(ajv.validate(outputSchema, file), ajv.errorsText()).toBe(true)
  })

  it('come back from a state that does not name the parent row', () => {
    open(withoutParentRows(save()))

    expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[0]', '6.1.1[1]'])
    expect(rows('5.1.1', '5.1[0]')).toEqual(['5.1.1[0]', '5.1.1[1]'])
    expect(save()['6.1.1']).toMatchObject([{ _index: 0 }, { _index: 1, '6.1': 0 }])
  })

  it('keep the field that takes its source from another question', () => {
    addRow('10.1.1', '10.1[0]', '10.1.1.5', 'Een jaar')
    addRow('10.1.1', '10.1[0]', '10.1.1.1', 'Doel drie')
    open(save())
    expect(rows('10.1.1.1', '10.1.1[2]')).toEqual(['10.1.1.1[2]'])
  })
})

describe('a state that does not name the parent row', () => {
  it('shows a row of an unknown processing under the first one', () => {
    open({
      '3.1': [
        { _index: 0, '3.1.1': answer('A') },
        { _index: 1, '3.1.1': answer('B') },
      ],
      '6.1.1': [
        { _index: 0, '6.1.1.1': answer('Een') },
        { _index: 1, '6.1.1.1': answer('Twee') },
        { _index: 2, '6.1.1.1': answer('Drie') },
      ],
    })
    expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[0]', '6.1.1[2]'])
    expect(rows('6.1.1', '6.1[1]')).toEqual(['6.1.1[1]'])
  })

  it('leaves out an empty row of an unknown processing', () => {
    open({
      '3.1': [{ _index: 0, '3.1.1': answer('A') }],
      '6.1.1': [{ _index: 0 }, { _index: 4 }, { _index: 5, '6.1.1.1': answer('') }],
    })
    expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[0]'])
  })
})

describe('a state with the only stored rows under another processing', () => {
  it('gives the processing without rows an empty one', () => {
    open({
      '3.1': [
        { _index: 0, '3.1.1': answer('A') },
        { _index: 1, '3.1.1': answer('B') },
      ],
      '6.1.1': [{ _index: 0 }, { _index: 1, '6.1': 0, '6.1.1.1': answer('Twee') }],
    })
    expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[0]', '6.1.1[1]'])
    expect(rows('6.1.1', '6.1[1]')).toEqual(['6.1.1[2]'])
  })
})

describe('a processing whose own first row was deleted', () => {
  it('does not get that row back after a reload', () => {
    open()
    answerStore.setAnswer('3.1.1[0]', 'A')
    addRow('6.1.1', '6.1[0]', '6.1.1.1', 'Partij twee')
    taskStore.removeRepeatableTaskInstance('6.1.1[0]')
    sync()
    open(save())
    expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[1]'])
    expect(rows('7.1', '7')).toEqual(['7.1[1]'])
  })
})

describe('the rows a stored state gives', () => {
  const parentsInStore = () => new Map(Object.values(taskStore.flatTasks.dpia)
    .filter((task) => task.repeatable)
    .map((task) => [task.id, new Map(taskStore.getInstancesForTask(task.id).map((instance) =>
      [parseInstanceId(instance.id).index, parseInstanceId(instance.parentInstanceId!).index]))]))
  const sorted = (rowsByTask: Map<string, Map<number | undefined, number | undefined>>) =>
    Array.from(rowsByTask, ([id, taskRows]) => [id, Array.from(taskRows).sort(([a], [b]) => a! - b!)])

  it.each<[string, Answers]>([
    ['nothing', {}],
    ['a list without a first row', { '3.1': [{ _index: 1 }], '6.1.1': [{ _index: 3, '6.1': 1 }] }],
    ['rows without a processing', { '6.1.1': [{ _index: 4, '6.1.1.1': answer('x') }, { _index: 5 }] }],
    ['a processing whose index is taken', {
      '3.1': [{ _index: 0 }, { _index: 1 }],
      '6.1.1': [{ _index: 0 }, { _index: 1, '6.1': 0 }],
      '7.1.1': [{ _index: 2, '7.1': 1 }],
    }],
  ])('are the rows it opens with: %s', (_, answers) => {
    open(answers)
    const flat = flattenGroupedAnswers(answers)
    expect(sorted(rowsOfState(taskStore.flatTasks.dpia, flat, answers))).toEqual(sorted(parentsInStore()))
  })
})

describe('a question with a condition in a second row', () => {
  it('follows the answer in its own row after a reload', () => {
    const ground = 'Toelaatbaar op grond van Unie- of lidstaatrechtelijk recht'
    open()
    addProcessing('Verwerking B')
    addRow('13.1.1', '13.1[0]', '13.1.1.5', ground)
    answerStore.setAnswer('13.1.1.5[0]', 'Anders')
    open(save())

    expect(rows('13.1.1', '13.1[0]')).toEqual(['13.1.1[0]', '13.1.1[2]'])
    const isShown = (index: number) => shouldShowTask('13.1.1.6', `13.1.1.6[${index}]`, taskStore, answerStore)
    expect([0, 1, 2].map(isShown)).toEqual([false, false, true])
  })
})

describe('deleting a processing', () => {
  it('takes every row under it along, and leaves the rows of the others', () => {
    open()
    answerStore.setAnswer('3.1.1[0]', 'A')
    addRow('6.1.1', '6.1[0]', '6.1.1.1', 'Partij van A')
    addProcessing('B')
    addRow('6.1.1', '6.1[1]', '6.1.1.1', 'Partij van B')
    answerStore.setAnswer('7.1.1[3]', 'Belang van partij van B')

    const deleted = collectDeletedInstances('3.1[1]', taskStore)
    expect(deleted).toEqual(expect.arrayContaining(['6.1.1[2]', '6.1.1.1[3]', '7.1[3]', '7.1.1[3]']))
    expect(deleted).not.toContain('6.1.1[1]')
    expect(findImpactedByDelete('3.1[1]', taskStore, answerStore).map((i) => i.value)).toEqual([
      'B', 'Partij van B', 'Belang van partij van B',
    ])

    answerStore.removeAnswerForInstances(deleted)
    taskStore.removeRepeatableTaskInstance('3.1[1]')
    sync()
    open(save())
    expect(rows('6.1.1', '6.1[0]')).toEqual(['6.1.1[0]', '6.1.1[1]'])
  })
})
