import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import Ajv2020 from 'ajv/dist/2020'
import addFormats from 'ajv-formats'
import { useTaskStore, type FlatTask, type TaskInstance } from '../src/stores/tasks'
import { useAnswerStore } from '../src/stores/answers'
import { buildOutputData, exportToJson } from '../src/utils/jsonExport'
import { exportToMarkdown } from '../src/utils/markdownExport'
import { parseAndValidateImport } from '../src/utils/importDetect'
import { OUTPUT_SCHEMA_URL, type VersionStamp } from '../src/models/assessmentState'
import { FormType } from '../src/models/dpia'

vi.mock('../src/stores/schemas', () => ({
  useSchemaStore: vi.fn(() => ({
    getUrn: (ns: string) => (ns === 'dpia' ? 'urn:nl:dpia:3.0' : 'urn:nl:prescan:2.0'),
    // The import validates a file against the definition of its type.
    getSchema: () => null,
  })),
}))

const HASH = 'a3f9c2e1b07d4c55e1f0a9d8c7b6a5948372615049382716a5b4c3d2e1f00918'
const stamp: VersionStamp = { version: 12, versionHash: HASH }
const NOW = '2026-12-23T10:00:00.000Z'

const tasks: Record<string, FlatTask> = {
  '0': { id: '0', task: 'Sectie', type: ['task_group'], parentId: null, childrenIds: ['0.1'] },
  '0.1': { id: '0.1', task: 'Vraag', type: ['text_input'], parentId: '0', childrenIds: [] },
}
const instances: Record<string, TaskInstance> = {
  '0': { id: '0', taskId: '0', groupId: 'g0', parentInstanceId: null, childInstanceIds: ['0.1'] },
  '0.1': { id: '0.1', taskId: '0.1', groupId: 'g0', parentInstanceId: '0', childInstanceIds: [] },
}

function stores() {
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()
  taskStore.activeNamespace = FormType.PRE_SCAN
  answerStore.activeNamespace = FormType.PRE_SCAN
  taskStore.flatTasks[FormType.PRE_SCAN] = tasks
  taskStore.rootTaskIds[FormType.PRE_SCAN] = ['0']
  taskStore.taskInstances[FormType.PRE_SCAN] = instances
  answerStore.answers[FormType.PRE_SCAN] = {
    '0.1': { value: 'Een antwoord', lastEditedAt: '2026-01-01T00:00:00.000Z' },
  }
  return { taskStore, answerStore }
}

// The text of the file a download hands to the browser.
async function downloaded(run: () => void | Promise<void>): Promise<string> {
  let text: Promise<string> = Promise.resolve('')
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    text = (blob as Blob).text()
    return 'blob:mock'
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  await run()
  return text
}

const generatedOn = () => new Intl.DateTimeFormat('nl-NL', {
  day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(NOW))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('an export without a version', () => {
  it('is the JSON file it always was', async () => {
    const { taskStore, answerStore } = stores()

    const file = await downloaded(() => exportToJson(taskStore, answerStore))

    expect(file).toBe(`{
    "$schema": "${OUTPUT_SCHEMA_URL}",
    "metadata": {
        "urn": "urn:nl:prescan:2.0",
        "createdAt": "${NOW}"
    },
    "answers": {
        "0.1": {
            "value": "Een antwoord",
            "lastEditedAt": "2026-01-01T00:00:00.000Z"
        }
    }
}`)
  })

  it('is the Markdown file it always was', async () => {
    const { taskStore, answerStore } = stores()

    const file = await downloaded(() => exportToMarkdown(taskStore, answerStore))

    expect(file).toBe(`# Pre-scan DPIA

*Gegenereerd op ${generatedOn()}*

---

## 1. Sectie

### Vraag

Een antwoord
`)
  })
})

describe('an export of a version', () => {
  it('names the number and the hash of the version in the JSON metadata', async () => {
    const { taskStore, answerStore } = stores()

    const file = JSON.parse(await downloaded(() => exportToJson(taskStore, answerStore, undefined, stamp)))

    expect(file.metadata).toEqual({
      urn: 'urn:nl:prescan:2.0',
      createdAt: NOW,
      version: 12,
      versionHash: HASH,
    })
  })

  it('leaves the rest of the JSON file as it is without a version', () => {
    const { taskStore, answerStore } = stores()

    const { version, versionHash, ...metadata } = buildOutputData(taskStore, answerStore, stamp).metadata
    const plain = buildOutputData(taskStore, answerStore)

    expect({ version, versionHash }).toEqual(stamp)
    expect(metadata).toEqual(plain.metadata)
    expect(buildOutputData(taskStore, answerStore, stamp).answers).toEqual(plain.answers)
  })

  it('names the version at the line that says when the Markdown file was made', async () => {
    const { taskStore, answerStore } = stores()

    const file = await downloaded(() => exportToMarkdown(taskStore, answerStore, undefined, stamp))

    expect(file.split('\n').slice(0, 7)).toEqual([
      '# Pre-scan DPIA',
      '',
      `*Gegenereerd op ${generatedOn()}*`,
      '',
      `*Inhoud van versie 12 · a3f9c2e1. Volledige hash van die versie: ${HASH}*`,
      '',
      '---',
    ])
  })
})

describe('the output schema', () => {
  let validate: ReturnType<Ajv2020['compile']>

  beforeAll(() => {
    const ajv = new Ajv2020({ allErrors: true })
    addFormats(ajv)
    validate = ajv.compile(JSON.parse(readFileSync(resolve(__dirname, '../../../schemas/assessment-output.v2.schema.json'), 'utf-8')))
  })

  it('accepts a file that names its version', () => {
    const { taskStore, answerStore } = stores()

    validate(buildOutputData(taskStore, answerStore, stamp))

    expect(validate.errors).toBeNull()
  })

  it.each([
    ['a version number that is not a whole number above zero', { version: 0, versionHash: HASH }],
    ['a version number as text', { version: '12', versionHash: HASH }],
    ['a hash that is cut short', { version: 12, versionHash: HASH.slice(0, 8) }],
    ['a hash in capitals', { version: 12, versionHash: HASH.toUpperCase() }],
  ])('refuses %s', (_name, metadata) => {
    const { taskStore, answerStore } = stores()
    const output = buildOutputData(taskStore, answerStore)

    expect(validate({ ...output, metadata: { ...output.metadata, ...metadata } })).toBe(false)
  })
})

describe('importing a file that names its version', () => {
  it('works, and does not carry the version into the new assessment', () => {
    const { taskStore, answerStore } = stores()
    const file = JSON.stringify(buildOutputData(taskStore, answerStore, stamp))

    const state = parseAndValidateImport(file)

    expect(state.answers).toEqual({ '0.1': { value: 'Een antwoord', lastEditedAt: '2026-01-01T00:00:00.000Z' } })
    expect(state.metadata).toEqual({ urn: 'urn:nl:prescan:2.0', createdAt: NOW })
  })
})
