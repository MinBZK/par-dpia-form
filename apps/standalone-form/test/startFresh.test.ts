import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import {
  FormType,
  useAnswerStore,
  useCalculationStore,
  useSchemaStore,
  useTaskStore,
} from '@overheid-assessment/core'
import App from '../src/App.vue'

// App with the real landing page, form, stores and localStorage: the answers
// that came back lived in the gap between those.

const TYPES = [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA]

const LABELS: Record<FormType, { start: string; fresh: string; confirm: string; begin: string }> = {
  [FormType.PRE_SCAN]: {
    start: 'Start pre-scan',
    fresh: 'Start nieuwe pre-scan',
    confirm: 'Ja, start nieuwe Pre-scan',
    begin: 'Beginnen met de pre-scan',
  },
  [FormType.DPIA]: {
    start: 'Start DPIA',
    fresh: 'Start nieuwe DPIA',
    confirm: 'Ja, start nieuwe DPIA',
    begin: 'Beginnen met de DPIA',
  },
  [FormType.IAMA]: {
    start: 'Start IAMA',
    fresh: 'Start nieuwe IAMA',
    confirm: 'Ja, start nieuwe IAMA',
    begin: 'Beginnen met het IAMA',
  },
}

function schema(type: FormType) {
  const isPreScan = type === FormType.PRE_SCAN
  return {
    name: type,
    urn: `urn:nl:${type}`,
    version: '1.0',
    description: '',
    tasks: [
      {
        id: '0',
        task: 'Inleiding',
        type: ['open_text'],
        ...(isPreScan && {
          references: { DPIA: [{ id: '1.2', type: 'pre-fill' }] },
          calculation: {
            expression: 'answers("0") != null',
            scoreKey: 'ingevuld',
            riskScore: [{ when: 'ingevuld == true', value: 1 }],
          },
        }),
      },
      {
        id: '1',
        task: 'Gegevens',
        type: ['task_group'],
        tasks: [
          {
            id: '1.1',
            task: 'Rij',
            type: ['task_group'],
            repeatable: true,
            tasks: [{ id: '1.1.1', task: 'Gegeven', type: ['text_input'] }],
          },
          { id: '1.2', task: 'Toelichting', type: ['text_input'] },
        ],
      },
    ],
    ...(isPreScan && {
      assessments: [
        {
          id: 'DPIA',
          levels: [{ level: 'required', expression: 'scores.ingevuld == 1', result: 'Verplicht' }],
        },
      ],
    }),
  }
}

describe('leaving nothing of an earlier session behind', () => {
  let wrapper: VueWrapper
  let taskStore: ReturnType<typeof useTaskStore>
  let answerStore: ReturnType<typeof useAnswerStore>
  let calculationStore: ReturnType<typeof useCalculationStore>

  const press = async (text: string) => {
    await wrapper.get(`nldd-button[text="${text}"]`).trigger('click')
    await flushPromises()
  }
  const toOverview = async () => {
    await wrapper.getComponent({ name: 'AppBanner' }).vm.$emit('back')
    await flushPromises()
  }
  const secret = (type: FormType) => `  "Zoë's" ${type}-geheim 漢字 `
  const fieldValues = () =>
    wrapper.findAll('nldd-rich-text-editor, nldd-text-field').map((field) => field.attributes('value') ?? '')

  const fillIn = async (type: FormType) => {
    await press(LABELS[type].start)
    await press(LABELS[type].begin)
    answerStore.setAnswer('0', secret(type))
    answerStore.setAnswer('1.1.1[0]', secret(type))
    taskStore.addRepeatableTaskInstance('1.1', '1')
    answerStore.setAnswer('1.1.1[1]', secret(type))
    taskStore.toggleCompleteForTaskId('0')
    taskStore.setRootTask('1')
    await flushPromises()
    await toOverview()
  }

  const inMemory = (type: FormType) => ({
    answers: Object.keys(answerStore.answers[type]).sort(),
    completed: [...taskStore.completedRootTaskIds[type]],
    rows: Object.keys(taskStore.taskInstances[type]).filter((id) => id.startsWith('1.1[')),
    step: taskStore.currentRootTaskId[type],
  })
  const FILLED = {
    answers: ['0', '1.1.1[0]', '1.1.1[1]'],
    completed: ['0'],
    rows: ['1.1[0]', '1.1[1]'],
    step: '1',
  }
  // Opening another form takes the answers out of memory, so they cannot
  // pre-fill it. They stay in storage.
  const LEFT = { ...FILLED, answers: [] }
  const stored = (type: FormType) => localStorage.getItem(`app_state_${type}`)

  beforeEach(async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    localStorage.clear()
    useSchemaStore().init({
      preScan: schema(FormType.PRE_SCAN),
      dpia: schema(FormType.DPIA),
      iama: schema(FormType.IAMA),
    })
    taskStore = useTaskStore()
    answerStore = useAnswerStore()
    calculationStore = useCalculationStore()
    wrapper = mount(App, { global: { plugins: [pinia] }, attachTo: document.body })

    // The pre-scan last: its result stays in memory until the next form opens.
    for (const type of [FormType.DPIA, FormType.IAMA, FormType.PRE_SCAN]) await fillIn(type)
    expect(inMemory(FormType.PRE_SCAN)).toEqual(FILLED)
    for (const type of [FormType.DPIA, FormType.IAMA]) {
      expect(inMemory(type)).toEqual(LEFT)
      expect(stored(type)).toContain(`${type}-geheim`)
    }
    expect(calculationStore.assessmentResults).toHaveLength(1)
  })

  afterEach(() => wrapper.unmount())

  it.each(TYPES)('"Start nieuwe" empties %s and leaves the other forms alone', async (type) => {
    const others = TYPES.filter((other) => other !== type)
    const storedOthers = others.map((other) => stored(other))

    await press(LABELS[type].fresh)
    await press(LABELS[type].confirm)

    expect(inMemory(type)).toEqual({ answers: [], completed: [], rows: ['1.1[0]'], step: '0' })
    expect(stored(type)).toBeNull()
    expect(calculationStore.assessmentResults).toHaveLength(type === FormType.PRE_SCAN ? 0 : 1)

    await press(LABELS[type].begin)
    expect(fieldValues()).toEqual([''])

    for (const other of others) expect(inMemory(other)).toEqual(LEFT)
    expect(others.map((other) => stored(other))).toEqual(storedOthers)
  })

  it('"Wis alle opgeslagen gegevens" empties every form without a reload', async () => {
    await press('Wis alle opgeslagen gegevens')
    await press('Ja, wis alles')

    for (const type of TYPES) {
      expect(inMemory(type)).toEqual({ answers: [], completed: [], rows: [], step: '0' })
      expect(stored(type)).toBeNull()
    }
    expect(calculationStore.assessmentResults).toEqual([])
    expect(calculationStore.calculatedScores).toEqual({})

    for (const type of [FormType.DPIA, FormType.IAMA, FormType.PRE_SCAN]) {
      await press(LABELS[type].start)
      await press(LABELS[type].begin)
      expect(fieldValues()).toEqual([''])
      // The second step holds the rows and the field the pre-scan pre-fills.
      await press('Volgende stap')
      expect(fieldValues()).toEqual(['', ''])
      await toOverview()
    }
  })
})
