import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const { createPdf } = vi.hoisted(() => ({ createPdf: vi.fn() }))
vi.mock('pdfmake/build/pdfmake', () => ({
  default: {
    addVirtualFileSystem: vi.fn(),
    addFonts: vi.fn(),
    createPdf: (doc: unknown) => {
      createPdf(doc)
      return { download: vi.fn() }
    },
  },
}))
vi.mock('../src/services/fontService', () => ({
  default: { getFonts: async () => ({}), getVFS: async () => ({}) },
}))

import { FormType, type Task } from '../src/models/dpia'
import { useAnswerStore } from '../src/stores/answers'
import { useCalculationStore } from '../src/stores/calculations'
import { useSchemaStore } from '../src/stores/schemas'
import { useTaskStore } from '../src/stores/tasks'
import { shouldShowTask } from '../src/utils/dependency'
import { getPlainTextWithoutDefinitions } from '../src/utils/stripHtml'
import { isTextBlock } from '../src/utils/taskUtils'
import { exportToMarkdown } from '../src/utils/markdownExport'
import { exportToPdf } from '../src/utils/pdfExport'
import dpia from '../../../sources/generated/DPIA.json' with { type: 'json' }
import iama from '../../../sources/generated/IAMA.json' with { type: 'json' }
import preScan from '../../../sources/generated/PreScanDPIA.json' with { type: 'json' }

const FORMS = {
  [FormType.DPIA]: dpia,
  [FormType.IAMA]: iama,
  [FormType.PRE_SCAN]: preScan,
} as unknown as Record<FormType, { urn: string; version: string; tasks: Task[] }>

function open(form: FormType) {
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()
  taskStore.setActiveNamespace(form)
  answerStore.setActiveNamespace(form)
  vi.spyOn(useSchemaStore(), 'getUrn').mockReturnValue(`${FORMS[form].urn}:${FORMS[form].version}`)
  taskStore.init(FORMS[form].tasks, true)
  return { taskStore, answerStore }
}

type Form = ReturnType<typeof open>

async function markdown({ taskStore, answerStore }: Form): Promise<string> {
  let text = Promise.resolve('')
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    text = (blob as Blob).text()
    return 'blob:export'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await exportToMarkdown(taskStore, answerStore)
  return text
}

// Only what is on the pages: the file also carries the whole state unseen.
async function pdfPages({ taskStore, answerStore }: Form): Promise<string> {
  await exportToPdf(taskStore, answerStore, useCalculationStore())
  return JSON.stringify(createPdf.mock.lastCall![0].content)
}

beforeEach(() => {
  setActivePinia(createPinia())
  createPdf.mockClear()
})

afterEach(() => vi.restoreAllMocks())

describe.each([FormType.DPIA, FormType.IAMA, FormType.PRE_SCAN])('the exports of a %s', (form) => {
  it('hold every answer that is on screen', async () => {
    const opened = open(form)
    const { taskStore, answerStore } = opened
    const onScreen = (id: string | null): boolean => {
      if (id === null) return true
      const { taskId, parentInstanceId } = taskStore.getInstanceById(id)!
      return shouldShowTask(taskId, id, taskStore, answerStore) && onScreen(parentInstanceId)
    }
    const given = new Map<string, string>()
    for (const { id, taskId } of Object.values(taskStore.taskInstances[form])) {
      const task = taskStore.taskById(taskId)
      if (task.childrenIds.length > 0 || isTextBlock(task)) continue
      given.set(id, `antwoord-${given.size}-`)
      answerStore.setAnswer(id, given.get(id)!)
    }
    const shown = [...given].filter(([id]) => onScreen(id))
    expect(shown.length).toBeGreaterThan(10)

    for (const text of [await markdown(opened), await pdfPages(opened)]) {
      expect(shown.filter(([, answer]) => !text.includes(answer)).map(([id]) => id)).toEqual([])
    }
  })
})

describe('the exports of an IAMA', () => {
  it.each(['1.4.1', '2.1.1', '4.1.1.0', '4.1.2.0'])('hold the question of group %s', async (id) => {
    const opened = open(FormType.IAMA)
    const question = getPlainTextWithoutDefinitions(opened.taskStore.taskById(id).task)
    expect(await markdown(opened)).toContain(`**${question}**`)
    expect(await pdfPages(opened)).toContain(JSON.stringify(question))
  })

  it('give an answer without a question of its own the full width in the PDF', async () => {
    const opened = open(FormType.IAMA)
    opened.answerStore.setAnswer('2.1.1.1', 'zelflerend')
    await pdfPages(opened)
    const rows: { colSpan?: number }[][] = []
    JSON.stringify(createPdf.mock.lastCall![0].content, (key, value) => {
      if (key === 'body') rows.push(...value)
      return value
    })
    const row = rows.find((cells) => JSON.stringify(cells[0]).includes('zelflerend'))
    expect(row?.[0].colSpan).toBe(2)
  })

  it.each([
    ['zelflerend', '2.2B', '2.2A'],
    ['niet-zelflerend', '2.2A', '2.2B'],
  ])('leave out the heading of the part that "%s" hides', async (answer, shown, hidden) => {
    const opened = open(FormType.IAMA)
    opened.answerStore.setAnswer('2.1.1.1', answer)
    const title = (id: string) => opened.taskStore.taskById(id).task
    const lines = (await markdown(opened)).split('\n')
    const pages = await pdfPages(opened)
    expect(lines).toContain(`### ${title(shown)}`)
    expect(lines).not.toContain(`### ${title(hidden)}`)
    expect(pages).toContain(JSON.stringify(title(shown)))
    expect(pages).not.toContain(JSON.stringify(title(hidden)))
  })
})

describe('the introduction of a DPIA', () => {
  const INTRODUCTION = 'Inleiding'

  it('comes after the summary and before the first section, without the explanation of the form', async () => {
    const opened = open(FormType.DPIA)
    opened.answerStore.setAnswer('0', 'Waarom wij deze DPIA doen')

    const lines = (await markdown(opened)).split('\n')
    const headings = lines.filter((line) => line.startsWith('## '))
    expect(headings.slice(1, 5)).toEqual([
      '## Vaststelling en ondertekening',
      '## Managementsamenvatting',
      `## ${INTRODUCTION}`,
      '## 1. Voorstel',
    ])
    expect(lines.slice(lines.indexOf(`## ${INTRODUCTION}`), lines.indexOf('## 1. Voorstel')).filter(Boolean))
      .toEqual([`## ${INTRODUCTION}`, 'Waarom wij deze DPIA doen'])

    const pages = await pdfPages(opened)
    const places = ['Vaststelling en ondertekening', 'Managementsamenvatting', INTRODUCTION, '1.  Voorstel']
      .map((title) => pages.indexOf(`"text":"${title}","style":"header"`))
    expect(places).not.toContain(-1)
    expect(places).toEqual([...places].sort((a, b) => a - b))
    expect(pages).not.toContain('Dit is het rapportagemodel')
  })

  it.each([undefined, ''])('is left out when nobody wrote one (%s)', async (value) => {
    const opened = open(FormType.DPIA)
    if (value !== undefined) opened.answerStore.setAnswer('0', value)
    expect(await markdown(opened)).not.toContain(INTRODUCTION)
    expect(await pdfPages(opened)).not.toContain(`"${INTRODUCTION}"`)
  })
})
