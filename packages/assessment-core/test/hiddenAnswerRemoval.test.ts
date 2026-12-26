import { describe, it, expect, beforeEach, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { FormType, type Task } from '../src/models/dpia'
import dpiaSchema from '../../../sources/generated/DPIA.json' with { type: 'json' }
import iamaSchema from '../../../sources/generated/IAMA.json' with { type: 'json' }
import prescanSchema from '../../../sources/generated/PreScanDPIA.json' with { type: 'json' }
import { parseInstanceId, useTaskStore } from '../src/stores/tasks'
import { useAnswerStore, type Answer, type AnswerValue } from '../src/stores/answers'
import { useSchemaStore } from '../src/stores/schemas'
import { useConditionalHideReconcile } from '../src/composables/useConditionalHideReconcile'
import { PERSISTENCE_KEY, type PersistenceProvider } from '../src/persistence'
import { shouldShowTask, shownWith } from '../src/utils/dependency'
import Form from '../src/components/Form.vue'

let taskStore: ReturnType<typeof useTaskStore>
let answerStore: ReturnType<typeof useAnswerStore>

function open(namespace: FormType) {
  const schemaStore = useSchemaStore()
  schemaStore.init({
    preScan: structuredClone(prescanSchema),
    dpia: structuredClone(dpiaSchema),
    iama: structuredClone(iamaSchema),
  } as unknown as Parameters<typeof schemaStore.init>[0])
  taskStore.setActiveNamespace(namespace)
  answerStore.setActiveNamespace(namespace)
  taskStore.init(schemaStore.getSchema(namespace)!.tasks as Task[], true)
}

const EARLIER = '2026-01-01T09:00:00.000Z'
const stored = () => answerStore.answers[taskStore.activeNamespace]
const snapshot = (): Record<string, Answer> => JSON.parse(JSON.stringify(stored()))

/** What a load, a merge or a restore does: straight into the store. */
function put(answers: Record<string, AnswerValue>) {
  for (const [id, value] of Object.entries(answers)) stored()[id] = { value, lastEditedAt: EARLIER }
}

const isShown = (id: string) => shouldShowTask(parseInstanceId(id).taskId, id, taskStore, answerStore)
const hiddenAnswers = () => Object.keys(stored()).filter((id) => !isShown(id)).sort()
const without = (answers: Record<string, Answer>, id: string) =>
  Object.fromEntries(Object.entries(answers).filter(([key]) => key !== id))

beforeEach(() => {
  setActivePinia(createPinia())
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
})

type Case = [string, FormType, string, AnswerValue, AnswerValue, Record<string, AnswerValue>]
const CASES: Case[] = [
  ['DPIA, two questions in a row', FormType.DPIA, '2.1.6[0]', 'true', 'false',
    { '2.1.7[0]': 'Bron', '2.1.8[0]': 'Dienst' }],
  ['DPIA, a group with rows', FormType.DPIA, '12.1.1', 'true', 'false',
    { '12.1.2.5[0]': 'Land', '12.1.2.5[1]': 'Ander land', '12.1.2.1[1]': ['Leverancier'] }],
  ['DPIA, a dropdown', FormType.DPIA, '17.1.4[0]', 'hoog', 'laag', { '17.1.5[0]': 'Maatregel', '17.1.6[0]': 'Wie' }],
  ['IAMA, a chain', FormType.IAMA, '1.3.1', 'false', 'true', { '1.3.2': 'true', '1.3.4': 'Uitleg' }],
  ['IAMA, a group', FormType.IAMA, '2.1.1.1', 'niet-zelflerend', 'zelflerend', { '2.2A.1': 'Tekst' }],
  ['pre-scan, a chain', FormType.PRE_SCAN, '6.1.1', 'true', 'false', { '6.1.2': 'false', '6.1.3': 'true' }],
  ['pre-scan, shown by one question and hidden by another', FormType.PRE_SCAN, '6.1.2', 'false', 'true',
    { '6.1.3': 'true' }],
  ['pre-scan, checkboxes', FormType.PRE_SCAN, '1.1.2', ['Categorie gewone persoonsgegevens: Overige'], [],
    { '1.1.3': 'Kenteken' }],
  ['an emptied answer', FormType.DPIA, '2.1.6[0]', 'true', '', { '2.1.7[0]': 'Bron' }],
]
const AROUND: Record<string, AnswerValue> = { '6.1.1': 'true', '1.1.1': 'true' }

describe('an answer that hides a question', () => {
  function start([, namespace, parent, shows, , children]: Case) {
    open(namespace)
    if (namespace === FormType.DPIA) taskStore.addRepeatableTaskInstance('12.1.2', '12.1')
    put({ ...(namespace === FormType.PRE_SCAN ? AROUND : {}), [parent]: shows, ...children })
    expect(hiddenAnswers()).toEqual([])
    return useConditionalHideReconcile()
  }

  it.each(CASES)('takes the hidden answers out and puts them back as they were: %s', (...testCase) => {
    const [, , parent, shows, hides, children] = testCase
    const { answerQuestion } = start(testCase)
    const before = snapshot()

    // The radio group reports one click twice.
    answerQuestion(parent, hides)
    answerQuestion(parent, hides)
    for (const id of Object.keys(children)) expect(stored()).not.toHaveProperty([id])
    expect(stored()[parent].value).toEqual(hides)
    expect(Object.keys(stored())).toHaveLength(Object.keys(before).length - Object.keys(children).length)

    answerQuestion(parent, shows)
    answerQuestion(parent, shows)
    expect(without(snapshot(), parent)).toEqual(without(before, parent))
  })

  it('has no time limit for going back', () => {
    vi.useFakeTimers()
    const { answerQuestion } = start(CASES[0])
    answerQuestion('2.1.6[0]', 'false')
    vi.advanceTimersByTime(8 * 60 * 60 * 1000)
    answerQuestion('2.1.6[0]', 'true')
    expect(stored()['2.1.7[0]']).toEqual({ value: 'Bron', lastEditedAt: EARLIER })
    vi.useRealTimers()
  })

  it('keeps the rows of a hidden group', () => {
    const { answerQuestion } = start(CASES[1])
    const rows = taskStore.getInstanceIdsForTask('12.1.2')
    answerQuestion('12.1.1', 'false')
    expect(taskStore.getInstanceIdsForTask('12.1.2')).toEqual(rows)
    expect(rows).toHaveLength(2)
  })

  it('leaves the completed sections alone', () => {
    const { answerQuestion } = start(CASES[1])
    taskStore.toggleCompleteForTaskId('12')
    answerQuestion('12.1.1', 'false')
    expect(taskStore.isRootTaskCompleted('12')).toBe(true)
  })

  it('forgets nothing when a second question hides the same answer', () => {
    open(FormType.PRE_SCAN)
    put({ '6.1.1': 'true', '6.1.2': 'false', '6.1.3': 'true' })
    const { answerQuestion } = useConditionalHideReconcile()

    answerQuestion('6.1.2', 'true')
    answerQuestion('6.1.1', 'false')
    expect(Object.keys(stored())).toEqual(['6.1.1'])

    answerQuestion('6.1.1', 'true')
    expect(hiddenAnswers()).toEqual([])
    expect(stored()['6.1.2'].value).toBe('true')
    answerQuestion('6.1.2', 'false')
    expect(stored()['6.1.3']).toEqual({ value: 'true', lastEditedAt: EARLIER })
  })
})

describe('an answer that was hidden already', () => {
  it('stays when another question is answered', () => {
    open(FormType.DPIA)
    taskStore.addRepeatableTaskInstance('2.1', '2')
    put({
      '2.1.6[0]': 'false', '2.1.7[0]': 'Verborgen in rij een',
      '2.1.6[1]': 'true', '2.1.7[1]': 'Rij twee',
      '12.1.1': 'false', '12.1.2.5[0]': 'Land',
    })
    const { answerQuestion } = useConditionalHideReconcile()

    answerQuestion('2.1.6[1]', 'false')
    answerQuestion('15.1.1', 'false')
    answerQuestion('1.1', 'Een tekst')
    expect(hiddenAnswers()).toEqual(['12.1.2.5[0]', '2.1.7[0]'])
    expect(stored()).not.toHaveProperty(['2.1.7[1]'])
  })

  it.each([
    ['a dropdown that goes from one hiding value to another', '17.1.4[0]', 'midden', 'laag', '17.1.5[0]'],
    ['"Nee" that is answered again', '2.1.6[0]', 'false', 'false', '2.1.7[0]'],
    ['a group', '12.1.1', 'false', 'false', '12.1.2.5[0]'],
  ])('goes when its own question is answered: %s', (_name, parent, from, to, child) => {
    open(FormType.DPIA)
    put({ [parent]: from, [child]: 'Tekst' })
    const { answerQuestion } = useConditionalHideReconcile()
    answerQuestion(parent, to)
    expect(Object.keys(stored())).toEqual([parent])
  })

  it('shows again after "Ja" and goes after "Nee"', () => {
    open(FormType.DPIA)
    put({ '2.1.6[0]': 'false', '2.1.7[0]': 'Bron' })
    const { answerQuestion } = useConditionalHideReconcile()

    answerQuestion('2.1.6[0]', 'true')
    expect(stored()['2.1.7[0]']).toEqual({ value: 'Bron', lastEditedAt: EARLIER })
    answerQuestion('2.1.6[0]', 'false')
    expect(stored()).not.toHaveProperty(['2.1.7[0]'])
  })

  it('stays when this form has no row or question for it', () => {
    open(FormType.DPIA)
    put({ '12.1.1': 'true', '12.1.2.5[7]': 'Rij van een collega', '99.1': 'Vraag van vroeger' })
    const { answerQuestion } = useConditionalHideReconcile()
    answerQuestion('12.1.1', 'false')
    expect(Object.keys(stored()).sort()).toEqual(['12.1.1', '12.1.2.5[7]', '99.1'])
  })
})

describe('going back', () => {
  beforeEach(() => {
    open(FormType.DPIA)
    put({ '2.1.6[0]': 'true', '2.1.7[0]': 'Bron', '2.1.8[0]': 'Dienst' })
  })

  it('does not put an answer over a newer one of a colleague', () => {
    const { answerQuestion } = useConditionalHideReconcile()
    answerQuestion('2.1.6[0]', 'false')
    put({ '2.1.7[0]': 'Nieuwer' })
    answerQuestion('2.1.6[0]', 'true')
    expect(stored()['2.1.7[0]'].value).toBe('Nieuwer')
    expect(stored()['2.1.8[0]'].value).toBe('Dienst')

    // What was put aside before the newer answer is not remembered either.
    answerQuestion('2.1.6[0]', 'false')
    answerQuestion('2.1.6[0]', 'true')
    expect(stored()['2.1.7[0]'].value).toBe('Nieuwer')
  })

  it('leaves a question empty that a colleague showed again', () => {
    const { answerQuestion } = useConditionalHideReconcile()
    answerQuestion('2.1.6[0]', 'false')
    put({ '2.1.6[0]': 'true' })
    answerQuestion('15.1.1', 'true')
    expect(stored()).not.toHaveProperty(['2.1.7[0]'])

    answerQuestion('2.1.6[0]', 'false')
    answerQuestion('2.1.6[0]', 'true')
    expect(stored()).not.toHaveProperty(['2.1.7[0]'])
  })

  it.each([
    ['"Nee"', 'false', []],
    ['"Ja"', 'true', []],
    ['"Ja" and a new text', 'true', ['2.1.7[0]']],
  ])('forgets what a colleague did not see, once they answered the question: %s', (_name, value, typed) => {
    const { answerQuestion } = useConditionalHideReconcile()
    answerQuestion('2.1.6[0]', 'false')
    // Between two saves of this form they can have shown it, filled it in and hidden it again.
    put({ '2.1.6[0]': value, ...Object.fromEntries(typed.map((id) => [id, 'Nieuwer'])) })
    answerQuestion('2.1.6[0]', 'false')
    answerQuestion('2.1.6[0]', 'true')
    expect(stored()['2.1.7[0]']?.value).toBe(typed.length ? 'Nieuwer' : undefined)
    expect(stored()).not.toHaveProperty(['2.1.8[0]'])
  })

  it('does not give the text of a deleted row to a new row with the same number', () => {
    const { answerQuestion } = useConditionalHideReconcile()
    taskStore.addRepeatableTaskInstance('2.1', '2')
    put({ '2.1.6[1]': 'true', '2.1.7[1]': 'Bron van de oude rij' })
    answerQuestion('2.1.6[1]', 'false')

    answerStore.removeAnswerForInstances(['2.1.6[1]'])
    taskStore.removeRepeatableTaskInstance('2.1[1]')
    expect(taskStore.addRepeatableTaskInstance('2.1', '2')).toBe('2.1[1]')
    answerQuestion('2.1.6[1]', 'true')
    expect(stored()).not.toHaveProperty(['2.1.7[1]'])
  })

  it('starts empty for a form that is opened again', () => {
    useConditionalHideReconcile().answerQuestion('2.1.6[0]', 'false')
    useConditionalHideReconcile().answerQuestion('2.1.6[0]', 'true')
    expect(stored()).not.toHaveProperty(['2.1.7[0]'])
  })
})

describe('any sequence of answers', () => {
  // Repeatable, so a failure can be run again.
  function generator(seed: number) {
    let state = seed
    return (below: number) => {
      state = (state * 1103515245 + 12345) % 2147483648
      return Math.floor((state / 2147483648) * below)
    }
  }

  /** Every question that decides about another one, with the values it can get. */
  function conditionQuestions(): Map<string, AnswerValue[]> {
    const tasks = taskStore.flatTasks[taskStore.activeNamespace]
    const values = new Map<string, AnswerValue[]>()
    for (const { dependencies } of Object.values(tasks)) {
      for (const { type, condition } of dependencies ?? []) {
        if (type !== 'conditional') continue
        const options = (tasks[condition!.id].options ?? []).map((option) => String(option.value))
        values.set(condition!.id, tasks[condition!.id].type.includes('checkbox_option')
          ? [[], [options[0]], [String(condition!.value)], options]
          : [...options, ''])
      }
    }
    return values
  }

  /** The questions with a condition on `parent`, and everything inside their groups. */
  function behind(parent: string): (id: string) => boolean {
    const { taskId, index } = parseInstanceId(parent)
    const tasks = taskStore.flatTasks[taskStore.activeNamespace]
    return (id) => {
      const child = parseInstanceId(id)
      if (index !== undefined && index !== child.index) return false
      for (let task = tasks[child.taskId]; task; task = tasks[task.parentId!]) {
        if (task.dependencies?.some(({ type, condition }) => type === 'conditional' && condition!.id === taskId)) return true
      }
      return false
    }
  }

  function fillAtRandom(namespace: FormType, random: (below: number) => number) {
    if (namespace === FormType.DPIA) {
      for (const [rows, parent] of [['2.1', '2'], ['12.1.2', '12.1'], ['17.1', '17']]) {
        taskStore.addRepeatableTaskInstance(rows, parent)
      }
    }
    const values = conditionQuestions()
    const choose = (taskId: string) => values.get(taskId)![random(values.get(taskId)!.length)]
    const instances = Object.values(taskStore.taskInstances[namespace])
    for (const { id, taskId, childInstanceIds } of instances) {
      if (childInstanceIds.length > 0 || random(4) === 0) continue
      put({ [id]: values.has(taskId) ? choose(taskId) : `Tekst bij ${id}` })
    }
    const conditions = instances.filter(({ taskId }) => values.has(taskId))
    return () => {
      const shown = conditions.filter(({ id }) => isShown(id))
      const { id, taskId } = shown[random(shown.length)]
      return { id, value: choose(taskId) }
    }
  }

  const SEEDS = 8

  describe.each([
    ['DPIA', FormType.DPIA], ['IAMA', FormType.IAMA], ['pre-scan', FormType.PRE_SCAN],
  ])('%s', (_name, namespace) => {
    it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))('hides no stored answer (seed %i)', (seed) => {
      open(namespace)
      const next = fillAtRandom(namespace, generator(seed))
      const { answerQuestion } = useConditionalHideReconcile()
      let hiddenFromTheStart = hiddenAnswers()

      for (let step = 0; step < 30; step++) {
        const { id, value } = next()
        answerQuestion(id, value)
        hiddenFromTheStart = hiddenFromTheStart.filter((hidden) => !isShown(hidden) && !behind(id)(hidden))
        expect(hiddenAnswers(), `step ${step}: ${id} = ${value}`).toEqual(hiddenFromTheStart)
      }
    })

    it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))('can be taken back step by step (seed %i)', (seed) => {
      open(namespace)
      const next = fillAtRandom(namespace, generator(seed))
      answerStore.removeAnswerForInstances(hiddenAnswers())
      const { answerQuestion } = useConditionalHideReconcile()
      const start = snapshot()
      const steps = Array.from({ length: 30 }, () => {
        const { id, value } = next()
        const step = { id, from: stored()[id]?.value ?? '' }
        answerQuestion(id, value)
        return step
      })

      for (const { id, from } of steps.reverse()) answerQuestion(id, from)

      // An answer the steps gave has a new time, and one that was not there is empty now.
      const answered = new Set(steps.map(({ id }) => id))
      for (const id of answered) expect(stored()[id]?.value ?? '', id).toEqual(start[id]?.value ?? '')
      const others = (answers: Record<string, Answer>) =>
        Object.fromEntries(Object.entries(answers).filter(([id]) => !answered.has(id)))
      expect(others(snapshot())).toEqual(others(start))
    })
  })
})

describe('the check of a whole form', () => {
  const rows = (count: number) => {
    open(FormType.DPIA)
    for (let row = 1; row < count; row++) taskStore.addRepeatableTaskInstance('12.1.2', '12.1')
    for (let row = 1; row < count; row++) taskStore.addRepeatableTaskInstance('2.1', '2')
    put({ '12.1.1': 'true' })
    for (const { id, taskId } of Object.values(taskStore.taskInstances[FormType.DPIA])) {
      if (/^(12\.1\.2|2\.1)\./.test(taskId)) put({ [id]: taskId === '2.1.6' ? 'true' : 'Tekst' })
    }
  }

  it('judges a group once for every question in it', () => {
    rows(3)
    const asked: string[] = []
    const answers = new Proxy(snapshot(), { get: (all, id: string) => (asked.push(id), all[id]) })
    const isShownThere = shownWith(answers, taskStore)
    for (const id of Object.keys(stored()).filter((id) => id.startsWith('12.1.2.'))) expect(isShownThere(id)).toBe(true)
    expect(asked).toEqual(['12.1.1', '12.1.1', '12.1.1'])
  })

  it('goes through all questions for no row', () => {
    rows(3)
    const search = vi.spyOn(taskStore, 'findRelatedInstance')
    const { answerQuestion } = useConditionalHideReconcile()
    answerQuestion('2.1.6[1]', 'false')
    answerQuestion('2.1.6[1]', 'true')
    expect(search).not.toHaveBeenCalled()
  })
})

describe('the form', () => {
  let wrapper: VueWrapper

  async function openForm(persistence: Partial<PersistenceProvider>, contentInert = false) {
    open(FormType.DPIA)
    wrapper = mount(Form, {
      props: {
        navigation: { goToLanding() {}, goToPreScanDPIA() {}, goToDPIA() {} },
        namespace: FormType.DPIA,
        validData: useSchemaStore().getSchema(FormType.DPIA) as never,
        showBanner: false, showNavHeader: false, showFileActions: false, autoStart: true, contentInert,
      },
      global: {
        provide: {
          [PERSISTENCE_KEY as symbol]: {
            saveAppState() {}, loadAppState: () => null, applyAppState() {}, clearSavedState() {}, setupWatchers() {},
            ...persistence,
          },
        },
      },
    })
    await flushPromises()
    put({ '2.1.6[0]': 'true', '2.1.7[0]': 'Bron' })
    taskStore.setRootTask('2')
    await flushPromises()
  }

  const choose = async (value: string) => {
    wrapper.get('nldd-radio-button-group[name="group-2.1.6-2.1.6[0]"]').element
      .dispatchEvent(new CustomEvent('change', { detail: { value } }))
    await flushPromises()
  }

  it('takes out what the user hides, where a version history keeps it', async () => {
    await openForm({ removesHiddenAnswers: true })
    await choose('false')
    expect(stored()).not.toHaveProperty(['2.1.7[0]'])
    await choose('true')
    expect(stored()['2.1.7[0]']).toEqual({ value: 'Bron', lastEditedAt: EARLIER })
    wrapper.unmount()
  })

  it.each(['false', ''])('keeps it where nothing else does (answered "%s")', async (hides) => {
    await openForm({})
    await choose(hides)
    expect(stored()['2.1.7[0]']).toEqual({ value: 'Bron', lastEditedAt: EARLIER })
    wrapper.unmount()
  })

  it('takes nothing out for what arrives some other way', async () => {
    await openForm({ removesHiddenAnswers: true })
    put({ '2.1.6[0]': 'false' })
    await flushPromises()
    put({ '2.1.6[0]': '' })
    await flushPromises()
    expect(stored()['2.1.7[0]']).toEqual({ value: 'Bron', lastEditedAt: EARLIER })
    wrapper.unmount()
  })

  it('takes nothing out for a "Nee" that the pre-scan fills in', async () => {
    open(FormType.PRE_SCAN)
    put({ '1.2.1': 'false' })
    await openForm({ removesHiddenAnswers: true })
    put({ '12.1.2.5[0]': 'Land' })
    taskStore.setRootTask('12')
    await flushPromises()
    expect(stored()['12.1.1'].value).toBe('false')
    expect(stored()['12.1.2.5[0]']).toEqual({ value: 'Land', lastEditedAt: EARLIER })
    wrapper.unmount()
  })

  it('takes nothing out for a reader', async () => {
    await openForm({ removesHiddenAnswers: true }, true)
    await choose('false')
    expect(stored()['2.1.6[0]'].value).toBe('true')
    expect(stored()['2.1.7[0]']).toEqual({ value: 'Bron', lastEditedAt: EARLIER })
    wrapper.unmount()
  })
})
