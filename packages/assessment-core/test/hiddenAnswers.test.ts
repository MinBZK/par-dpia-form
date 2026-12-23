import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { FormType, type Task } from '../src/models/dpia'

const createPdf = vi.hoisted(() => vi.fn(() => ({ download: vi.fn() })))
vi.mock('pdfmake/build/pdfmake', () => ({
  default: { addVirtualFileSystem: vi.fn(), addFonts: vi.fn(), createPdf },
}))
vi.mock('pdfmake/build/vfs_fonts', () => ({ default: {} }))
vi.mock('../src/services/fontService', () => ({
  default: { getFonts: vi.fn(async () => ({})), getVFS: vi.fn(async () => ({})) },
}))

import dpiaSchema from '../../../sources/generated/DPIA.json' with { type: 'json' }
import iamaSchema from '../../../sources/generated/IAMA.json' with { type: 'json' }
import prescanSchema from '../../../sources/generated/PreScanDPIA.json' with { type: 'json' }
import { useTaskStore } from '../src/stores/tasks'
import { useAnswerStore, type AnswerValue } from '../src/stores/answers'
import { useSchemaStore } from '../src/stores/schemas'
import { useCalculationStore } from '../src/stores/calculations'
import { useConditionalHideReconcile } from '../src/composables/useConditionalHideReconcile'
import { shouldShowTask } from '../src/utils/dependency'
import { buildOutputData } from '../src/utils/jsonExport'
import { exportToMarkdown } from '../src/utils/markdownExport'
import { exportToPdf } from '../src/utils/pdfExport'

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

function fill(answers: Record<string, AnswerValue>) {
  for (const [instanceId, value] of Object.entries(answers)) answerStore.setAnswer(instanceId, value)
}

const isShown = (instanceId: string) =>
  shouldShowTask(taskStore.getInstanceById(instanceId)!.taskId, instanceId, taskStore, answerStore)

const storedValues = () => Object.fromEntries(
  Object.entries(answerStore.answers[taskStore.activeNamespace]).map(([id, answer]) => [id, answer.value]))

/** The exports that hold the text. The PDF counts twice: its pages and the data inside the file. */
async function exportsHolding(text: string): Promise<string[]> {
  let blob: Blob | undefined
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => { blob = b as Blob; return 'blob:test' })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await exportToMarkdown(taskStore, answerStore)
  await exportToPdf(taskStore, answerStore, useCalculationStore())
  const { content, ...file } = (createPdf.mock.lastCall as unknown as [{ content: unknown }])[0]

  const outputs = {
    json: JSON.stringify(buildOutputData(taskStore, answerStore)),
    markdown: await blob!.text(),
    pdfPages: JSON.stringify(content),
    pdfData: JSON.stringify(file),
  }
  vi.restoreAllMocks()
  return Object.entries(outputs).filter(([, output]) => output.includes(text)).map(([name]) => name)
}

const EVERYWHERE = ['json', 'markdown', 'pdfPages', 'pdfData']

beforeEach(() => {
  setActivePinia(createPinia())
  taskStore = useTaskStore()
  answerStore = useAnswerStore()
})

describe('exports leave out the answers to questions that are not shown', () => {
  it.each([
    ['DPIA', FormType.DPIA, '12.1.1', 'true', 'false', '12.1.2.5[0]'],
    ['IAMA', FormType.IAMA, '2.1.1.1', 'niet-zelflerend', 'zelflerend', '2.2A.1'],
  ])('%s: a question inside a group that is hidden', async (_name, namespace, parent, shows, hides, child) => {
    open(namespace)
    fill({ [parent]: shows, [child]: 'Tekst in de groep' })
    expect(await exportsHolding('Tekst in de groep')).toEqual(EVERYWHERE)

    fill({ [parent]: hides })
    expect(await exportsHolding('Tekst in de groep')).toEqual([])

    fill({ [parent]: shows })
    expect(await exportsHolding('Tekst in de groep')).toEqual(EVERYWHERE)
  })

  it('IAMA: a question behind a question that is hidden itself', async () => {
    open(FormType.IAMA)
    fill({ '1.3.1': 'false', '1.3.2': 'true', '1.3.4': 'Tekst achter de keten' })
    expect(await exportsHolding('Tekst achter de keten')).toEqual(EVERYWHERE)

    fill({ '1.3.1': 'true' })
    expect(await exportsHolding('Tekst achter de keten')).toEqual([])
  })
})

describe('the answer to a question that is not shown is no condition for another question', () => {
  it.each([
    ['IAMA 1.3.4', FormType.IAMA, { '1.3.1': 'false', '1.3.2': 'true' }, { '1.3.1': 'true' }, '1.3.4'],
    ['pre-scan 7.1.3', FormType.PRE_SCAN, { '7.1.1': 'true', '7.1.2': 'false' }, { '7.1.1': 'false' }, '7.1.3'],
  ])('%s', (_name, namespace, shows, hides, child) => {
    open(namespace)
    fill(shows)
    expect(isShown(child)).toBe(true)

    fill(hides)
    expect(isShown(child)).toBe(false)

    fill(shows)
    expect(isShown(child)).toBe(true)
  })

  it('looks at the row of the question only', async () => {
    open(FormType.DPIA)
    taskStore.addRepeatableTaskInstance('2.1', '2')
    fill({ '2.1.6[0]': 'false', '2.1.7[0]': 'Rij een', '2.1.6[1]': 'true', '2.1.7[1]': 'Rij twee' })

    expect(await exportsHolding('Rij een')).toEqual([])
    expect(await exportsHolding('Rij twee')).toEqual(EVERYWHERE)
  })
})

describe('a condition outside the rows holds for every row', () => {
  it.each(['12.1', '12.2', '12.3'])('DPIA %s', async (group) => {
    open(FormType.DPIA)
    const rows = `${group}.2`
    const field = taskStore.taskById(rows).childrenIds.at(-1)
    taskStore.addRepeatableTaskInstance(rows, group)
    fill({ [`${group}.1`]: 'true', [`${field}[0]`]: 'Tekst in rij een', [`${field}[1]`]: 'Tekst in rij twee' })
    expect(await exportsHolding('Tekst in rij twee')).toEqual(EVERYWHERE)

    fill({ [`${group}.1`]: 'false' })
    expect(taskStore.getInstanceIdsForTask(rows).map(isShown)).toEqual([false, false])
    expect(await exportsHolding('Tekst in rij')).toEqual([])
  })
})

describe('the outcome of the pre-scan', () => {
  let calculationStore: ReturnType<typeof useCalculationStore>
  // The store recalculates on every change, in promises only.
  const recalculated = () => new Promise((resolve) => setTimeout(resolve))
  const outcome = () => calculationStore.assessmentResults.map(({ id, level }) => `${id} ${level}`)

  beforeEach(async () => {
    open(FormType.PRE_SCAN)
    calculationStore = useCalculationStore()
    calculationStore.init()
    await recalculated()
  })

  it.each([
    ['6.1.2', { '6.1.2': 'true' }],
    ['6.1.3', { '6.1.2': 'false', '6.1.3': 'true' }],
  ])('asks for no IAMA because of %s when 6.1.1 hides it', async (_name, answers) => {
    fill({ '6.1.1': 'true', ...answers })
    await recalculated()
    expect(outcome()).toEqual(['IAMA recommended'])

    fill({ '6.1.1': 'false' })
    await recalculated()
    expect(outcome()).toEqual([])
    expect(storedValues()).toEqual({ '6.1.1': 'false', ...answers })
  })

  it('counts no options that were chosen in a hidden question', async () => {
    fill({ '1.2.1': 'true', '1.2.2': ['Categorie bijzondere persoonsgegevens: Biometrische gegevens'] })
    await recalculated()
    expect(calculationStore.calculatedScores.bijzonder_persoonsgegeven).toBe(1)

    fill({ '1.2.1': 'false' })
    await recalculated()
    expect(calculationStore.calculatedScores.bijzonder_persoonsgegeven).toBe(0)
  })
})

describe('hiding a question leaves its answer in the store', () => {
  it.each([
    ['DPIA', FormType.DPIA, '2.1.6[0]', 'true', 'false', { '2.1.7[0]': 'Bron', '2.1.8[0]': 'Dienst' }],
    ['DPIA, group', FormType.DPIA, '12.1.1', 'true', 'false', { '12.1.2.5[0]': 'Land' }],
    ['IAMA, chain', FormType.IAMA, '1.3.1', 'false', 'true', { '1.3.2': 'true', '1.3.4': 'Uitleg' }],
    ['pre-scan, chain', FormType.PRE_SCAN, '6.1.1', 'true', 'false', { '6.1.2': 'false', '6.1.3': 'true' }],
  ])('%s', async (_name, namespace, parent, shows, hides, children) => {
    open(namespace)
    fill({ [parent]: shows, ...children })
    const wrapper = mount(defineComponent({
      setup() {
        useConditionalHideReconcile().seedFromStore()
      },
      render: () => null,
    }))

    fill({ [parent]: hides })
    await nextTick()
    expect(storedValues()).toEqual({ [parent]: hides, ...children })

    fill({ [parent]: shows })
    await nextTick()
    expect(storedValues()).toEqual({ [parent]: shows, ...children })
    wrapper.unmount()
  })
})
