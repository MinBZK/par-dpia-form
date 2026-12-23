/**
 * @vitest-environment jsdom
 *
 * A colleague's rows and action points must survive a save from this tab, and
 * show up in it. The real ApiPersistence runs against an in-memory server with
 * the backend's optimistic-lock semantics.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import {
  useTaskStore, useAnswerStore, useSchemaStore, useTaskDependencies, FormType, OUTPUT_SCHEMA_URL,
  rebuildRepeatableInstances, buildInstanceId,
} from '@overheid-assessment/core'
import preScan from '../../../sources/generated/PreScanDPIA.json'
import dpia from '../../../sources/generated/DPIA.json'
import iama from '../../../sources/generated/IAMA.json'

const { server, ApiError, SessionExpiredError } = vi.hoisted(() => ({
  server: { version: 1, state: null as any, updatedAt: '', puts: 0, sessionExpired: false, duringPut: null as null | (() => void) },
  ApiError: class ApiError extends Error { constructor(public status: number) { super(String(status)) } },
  SessionExpiredError: class extends Error {},
}))

vi.mock('../src/api', () => ({
  assessments: {
    get: async () => ({
      currentVersion: server.version,
      updatedAt: server.updatedAt,
      state: JSON.parse(JSON.stringify(server.state)),
    }),
    update: async (_id: string, state: any, opts: { expectedVersion: number }) => {
      if (server.sessionExpired) throw new SessionExpiredError()
      if (opts.expectedVersion !== server.version) throw new ApiError(409)
      server.version++
      server.puts++
      server.state = JSON.parse(JSON.stringify(state))
      server.duringPut?.()
      return { currentVersion: server.version }
    },
  },
  ApiError,
  SessionExpiredError,
}))

// Edits kept over a new login go back to the person who made them.
vi.mock('../src/composables/useAuth', () => ({
  useAuth: () => ({ user: { value: { id: 'user-sam' } }, sessionExpired: { value: false } }),
}))

import { createApiPersistence } from '../src/ApiPersistence'

const answer = (value: string) => ({ value, lastEditedAt: '2026-12-23T09:00:00.000Z' })
const pastDebounce = () => new Promise(resolve => setTimeout(resolve, 650))

function colleagueSaves(answers: Record<string, unknown>) {
  Object.assign(server.state.answers, answers)
  server.version++
}

const serverRows = (groupId: string) =>
  (server.state.answers[groupId] ?? []).map(({ _index, ...fields }: any) =>
    [_index, ...Object.values(fields).map((a: any) => a.value)])

const cleanups: (() => void)[] = []

async function openEditor(ns: FormType) {
  setActivePinia(createPinia())
  const schemaStore = useSchemaStore()
  schemaStore.init({ preScan: preScan as any, dpia: dpia as any, iama: iama as any })
  const tasks = useTaskStore()
  const answers = useAnswerStore()
  tasks.setActiveNamespace(ns)
  answers.setActiveNamespace(ns)

  const p = createApiPersistence('a1')
  const saved = await p.loadAppState(ns)
  tasks.init(schemaStore.getSchema(ns)!.tasks)
  p.applyAppState(saved!)
  rebuildRepeatableInstances(tasks, answers, saved!.answers)
  useTaskDependencies().syncInstances.value()
  p.snapshotBaseline!()
  cleanups.push(p.setupWatchers() as () => void)

  const rows = (groupId: string) => tasks.getInstanceIdsForTask(groupId)
  const type = async (key: string, value: string) => {
    answers.setAnswer(key, value)
    await nextTick()
  }
  const addRow = async (groupId: string) => {
    const id = tasks.addRepeatableTaskInstance(groupId, tasks.flatTasks[ns][groupId].parentId!)
    await nextTick()
    return id
  }
  const deleteRow = async (groupId: string, index: number) => {
    const id = buildInstanceId(groupId, index)
    answers.removeAnswerForInstances([id, ...tasks.getInstanceById(id)!.childInstanceIds])
    tasks.removeRepeatableTaskInstance(id)
    await nextTick()
  }
  return { p, answers, rows, type, addRow, deleteRow }
}

const start = (urn: string, answers: Record<string, unknown> = {}) => {
  server.state = {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: '2026-12-23T09:00:00.000Z', urn },
    answers,
  }
}
const row = (index: number, value?: string) => ({ _index: index, ...(value && { '2.1.1': answer(value) }) })

beforeEach(() => {
  Object.assign(server, { version: 1, puts: 0, sessionExpired: false, duringPut: null })
  sessionStorage.clear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
  vi.restoreAllMocks()
})

describe('rows of a colleague in a DPIA', () => {
  beforeEach(() => start('urn:nl:dpia:3.0'))

  it('keeps an added empty row when this tab polls it and then saves', async () => {
    const { p, rows, type } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(0), row(1)] })

    const result = await p.sync.handleRemoteChange('1')
    expect(result.backgroundMerged).toBe(1)
    expect(rows('2.1')).toEqual(['2.1[0]', '2.1[1]'])

    await type('1.1', 'van Sam')
    await pastDebounce()
    expect(serverRows('2.1')).toEqual([[0], [1]])
  })

  it('keeps an added empty row when the save meets it as a conflict', async () => {
    const { rows, type } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(0), row(1)] })

    await type('1.1', 'van Sam')
    await pastDebounce()
    expect(rows('2.1')).toEqual(['2.1[0]', '2.1[1]'])
    expect(serverRows('2.1')).toEqual([[0], [1]])
    expect(server.state.answers['1.1'].value).toBe('van Sam')
  })

  it('does not send a merged row back as a change of its own', async () => {
    const { p } = await openEditor(FormType.DPIA)
    colleagueSaves({ '3.1': [{ _index: 0 }, { _index: 1 }] })

    await p.sync.handleRemoteChange('1')
    await pastDebounce()
    expect(server.puts).toBe(0)
  })

  it('adds the rows that follow a merged row', async () => {
    const { p, rows } = await openEditor(FormType.DPIA)
    colleagueSaves({ '3.1': [{ _index: 0 }, { _index: 1 }] })

    await p.sync.handleRemoteChange('1')
    expect(rows('6.1')).toEqual(['6.1[0]', '6.1[1]'])
  })

  it('takes a removed row out, also the first one', async () => {
    start('urn:nl:dpia:3.0', { '2.1': [row(0, 'nul'), row(1, 'een'), row(2)] })
    const { p, rows, type } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(1, 'een')] })

    await p.sync.handleRemoteChange('1')
    expect(rows('2.1')).toEqual(['2.1[1]'])
    await type('1.1', 'van Sam')
    await pastDebounce()
    expect(serverRows('2.1')).toEqual([[1, 'een']])
  })

  it('puts the first row back when a colleague restores it', async () => {
    start('urn:nl:dpia:3.0', { '2.1': [row(1, 'een')] })
    const { p, rows } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(0), row(1, 'een')] })

    await p.sync.handleRemoteChange('1')
    expect(rows('2.1').sort()).toEqual(['2.1[0]', '2.1[1]'])
  })

  it('gives a row added here its own index, also in the section both work in', async () => {
    const { p, addRow, answers } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(0), row(1, 'van Noor')] })

    const result = await p.sync.handleRemoteChange('2')
    expect(result.activeSectionChanges).toEqual([])
    expect(answers.getAnswer('2.1.1[1]')).toBe('van Noor')

    expect(await addRow('2.1')).toBe('2.1[2]')
    await pastDebounce()
    expect(serverRows('2.1')).toEqual([[0], [1, 'van Noor'], [2]])
  })

  it('announces a row removed in the open section as one change', async () => {
    start('urn:nl:dpia:3.0', { '2.1': [row(0), row(1, 'een')] })
    const { p, rows } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(0)] })

    const result = await p.sync.handleRemoteChange('2')
    expect(result.activeSectionFieldLabels).toHaveLength(1)
    expect(rows('2.1')).toHaveLength(2)

    await p.sync.applyDeferredChanges(result.changeId)
    expect(rows('2.1')).toEqual(['2.1[0]'])
  })

  it('names an empty row removed in the open section', async () => {
    start('urn:nl:dpia:3.0', { '2.1': [row(0), row(1)] })
    const { p, rows } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(0)] })

    const result = await p.sync.handleRemoteChange('2')
    expect(result.activeSectionFieldLabels).toHaveLength(1)
    p.sync.applyDeferredOnNavigate()
    expect(rows('2.1')).toEqual(['2.1[0]'])
  })

  it('keeps a removed row that holds unsent text of this tab', async () => {
    start('urn:nl:dpia:3.0', { '2.1': [row(0), row(1, 'een')] })
    const { p, rows, type } = await openEditor(FormType.DPIA)
    await type('2.1.2[1]', 'van Sam')
    colleagueSaves({ '2.1': [row(0)] })

    await p.sync.handleRemoteChange('1')
    await pastDebounce()
    expect(rows('2.1')).toEqual(['2.1[0]', '2.1[1]'])
    expect(serverRows('2.1')).toEqual([[0], [1, 'van Sam']])
  })

  it.each([
    ['mine', [[0]]],
    ['theirs', [[0], [1, 'aangepast']]],
  ] as const)('asks when a row removed here was changed there, and follows "%s"', async (choice, expected) => {
    start('urn:nl:dpia:3.0', { '2.1': [row(0), row(1, 'een'), row(2)] })
    const { p, rows, deleteRow } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(0), row(1, 'aangepast')] })

    await deleteRow('2.1', 1)
    await pastDebounce()
    expect(p.conflictState.active).toBe(true)
    p.conflictState.resolve(new Map([['2.1.1[1]', choice]]))
    await pastDebounce()

    // A lone first row is what a load gives, so it is not saved as a list.
    expect(serverRows('2.1')).toEqual(choice === 'mine' ? [] : expected)
    expect(rows('2.1')).toHaveLength(expected.length)
  })

  it('leaves the empty first row when each of two people removes the other row', async () => {
    start('urn:nl:dpia:3.0', { '2.1': [row(0, 'een'), row(1, 'twee')] })
    const { rows, deleteRow } = await openEditor(FormType.DPIA)
    colleagueSaves({ '2.1': [row(1, 'twee')] })

    await deleteRow('2.1', 1)
    await pastDebounce()
    expect(rows('2.1')).toEqual(['2.1[0]'])
    expect((await openEditor(FormType.DPIA)).rows('2.1')).toEqual(['2.1[0]'])
  })

  describe.each([
    ['merged by itself', '18'],
    ['merged after a choice', '1.1'],
  ])('a save that is %s', (_name, colleagueField) => {
    async function saveOverColleague() {
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ [colleagueField]: answer('van Noor') })
      await editor.addRow('2.1')
      await editor.type('1.1', 'van Sam')
      return editor
    }
    const settle = async ({ p }: Awaited<ReturnType<typeof openEditor>>) => {
      await pastDebounce()
      expect(p.conflictState.active).toBe(colleagueField === '1.1')
      if (p.conflictState.active) p.conflictState.resolve(new Map([['1.1', 'mine']]))
      await pastDebounce()
    }

    it('has nothing left to send', async () => {
      const editor = await saveOverColleague()
      await settle(editor)
      expect(server.puts).toBe(1)
      await editor.p.saveAppState()
      expect(server.puts).toBe(1)
    })

    it('still sends what was typed while it was under way', async () => {
      const editor = await saveOverColleague()
      server.duringPut = () => {
        server.duringPut = null
        editor.answers.setAnswer('2.1.1[1]', 'intussen getypt')
      }
      await settle(editor)
      await pastDebounce()
      expect(serverRows('2.1')).toEqual([[0], [1, 'intussen getypt']])
    })
  })

  it('leaves an indexed answer to a question the form no longer has alone', async () => {
    const { p, answers } = await openEditor(FormType.DPIA)
    colleagueSaves({ 'oud.1[1]': answer('van een vorige versie') })

    await p.sync.handleRemoteChange('1')
    expect(answers.getAnswer('oud.1[1]')).toBe('van een vorige versie')
  })

  it('brings an unsent row back after a new login', async () => {
    const first = await openEditor(FormType.DPIA)
    server.sessionExpired = true
    await first.addRow('2.1')
    await pastDebounce()

    server.sessionExpired = false
    const second = await openEditor(FormType.DPIA)
    expect(second.rows('2.1')).toEqual(['2.1[0]', '2.1[1]'])
  })
})

describe('action points of a colleague in an IAMA', () => {
  const points = '1.actiepunten.tekst'
  beforeEach(() => start('urn:nl:iama:1.0'))

  it('shows an added action point and keeps it on a save', async () => {
    const { p, rows, type } = await openEditor(FormType.IAMA)
    colleagueSaves({ [points]: [{ _index: 0 }, { _index: 1 }], [`${points}[1]`]: answer('van Noor') })

    await p.sync.handleRemoteChange('2')
    expect(rows(points)).toEqual([`${points}[0]`, `${points}[1]`])
    await type('2.1.1', 'van Sam')
    await pastDebounce()
    expect(serverRows(points)).toEqual([[0], [1]])
    expect(server.state.answers[`${points}[1]`].value).toBe('van Noor')
  })

  it('shows an action point again that an earlier save left without its row', async () => {
    const { p, rows } = await openEditor(FormType.IAMA)
    colleagueSaves({ [`${points}[1]`]: answer('van Noor') })

    await p.sync.handleRemoteChange('2')
    expect(rows(points)).toEqual([`${points}[0]`, `${points}[1]`])
  })

  it('does not bring a removed action point back empty', async () => {
    start('urn:nl:iama:1.0', { [points]: [{ _index: 0 }, { _index: 1 }], [`${points}[1]`]: answer('weg') })
    const { p, rows, type } = await openEditor(FormType.IAMA)
    delete server.state.answers[points]
    delete server.state.answers[`${points}[1]`]
    server.version++

    await p.sync.handleRemoteChange('2')
    expect(rows(points)).toEqual([`${points}[0]`])
    await type('2.1.1', 'van Sam')
    await pastDebounce()
    expect(serverRows(points)).toEqual([])
  })
})
