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
  return { p, tasks, answers, rows, type, addRow, deleteRow }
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

describe('rows within a data processing of a colleague', () => {
  const party = (index: number, value?: string, processing?: number) => ({
    _index: index,
    ...(processing !== undefined && { '6.1': processing }),
    ...(value && { '6.1.1.1': answer(value) }),
  })
  const processings = (...names: string[]) => names.map((name, index) => ({ _index: index, '3.1.1': answer(name) }))
  const parties = [party(0, 'Partij A'), party(1, 'Partij B')]

  beforeEach(() => start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': parties }))

  // The parties per processing, as this tab shows them.
  const shown = ({ tasks, answers }: Awaited<ReturnType<typeof openEditor>>) =>
    Object.fromEntries(tasks.getInstanceIdsForTask('6.1').map(id => [id, tasks.getInstanceIdsForTask('6.1.1', id)
      .map(row => answers.getAnswer(row.replace('6.1.1', '6.1.1.1')) ?? '').sort()]))
  const addParty = async (editor: Awaited<ReturnType<typeof openEditor>>, processing: number, value: string) => {
    const id = editor.tasks.addRepeatableTaskInstance('6.1.1', `6.1[${processing}]`)
    useTaskDependencies().syncInstances.value()
    await editor.type(id.replace('6.1.1', '6.1.1.1'), value)
    return id
  }

  // A colleague's change arrives by polling, or as a conflict on the next save.
  describe.each(['poll', 'conflict'])('by %s', (by) => {
    async function receiveAndSave(editor: Awaited<ReturnType<typeof openEditor>>) {
      if (by === 'poll') await editor.p.sync.handleRemoteChange('1')
      await editor.type('1.1', 'van Sam')
      await pastDebounce()
      expect(editor.p.conflictState.active).toBe(false)
      const here = shown(editor)
      expect(shown(await openEditor(FormType.DPIA))).toEqual(here)
      return here
    }

    it('keeps an added party with its processing', async () => {
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '6.1.1': [...parties, party(2, 'van Noor', 1)] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['Partij B', 'van Noor'] })
    })

    it('keeps an added empty party', async () => {
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '6.1.1': [...parties, party(2, undefined, 0)] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['', 'Partij A'], '6.1[1]': ['Partij B'] })
    })

    it('does not bring a removed party back empty', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'weg', 0)] })
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '6.1.1': parties })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['Partij B'] })
    })

    it('leaves out the first party of a processing when that one is removed', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'blijft', 1)] })
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '6.1.1': [parties[0], party(2, 'blijft', 1)] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['blijft'] })
    })

    it('does not swap a party with the one of a new processing', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A'), '6.1.1': [parties[0]] })
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({
        '3.1': processings('A', 'B'),
        '6.1.1': [parties[0], party(1, 'tweede van A', 0), party(2, 'van B', 1)],
      })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A', 'tweede van A'], '6.1[1]': ['van B'] })
    })

    it('takes every party of a new processing, also the empty first one', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A'), '6.1.1': [parties[0]] })
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '3.1': processings('A', 'B'), '6.1.1': [parties[0], party(1), party(2, 'van B', 1)] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['', 'van B'] })
    })

    it('takes a removed processing out with its parties', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'van B', 1)] })
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '3.1': processings('A'), '6.1.1': [parties[0]] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'] })
    })

    it('keeps two parties apart that were added at the same time', async () => {
      const editor = await openEditor(FormType.DPIA)
      await addParty(editor, 0, 'van Sam')
      await editor.type('7.1.1[2]', 'belang van Sam')
      colleagueSaves({
        '6.1.1': [...parties, party(2, 'van Noor', 1)],
        '7.1': [{ _index: 2, '7.1.1': answer('belang van Noor') }],
      })
      expect(await receiveAndSave(editor)).toEqual({
        '6.1[0]': ['Partij A', 'van Sam'], '6.1[1]': ['Partij B', 'van Noor'],
      })
      expect(server.state.answers['7.1'].map((r: any) => [r._index, r['7.1.1']?.value]))
        .toEqual(expect.arrayContaining([[2, 'belang van Noor'], [3, 'belang van Sam']]))
      const { tasks } = await openEditor(FormType.DPIA)
      expect(tasks.getInstanceIdsForTask('7.1.1', '7.1[3]')).toEqual(['7.1.1[3]'])
    })

    it('keeps the party of a processing added here apart from one added there', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A'), '6.1.1': [parties[0]] })
      const editor = await openEditor(FormType.DPIA)
      await editor.addRow('3.1')
      useTaskDependencies().syncInstances.value()
      await editor.type('3.1.1[1]', 'B')
      await editor.type('6.1.1.1[1]', 'van B')
      colleagueSaves({ '6.1.1': [parties[0], party(1, 'tweede van A', 0)] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A', 'tweede van A'], '6.1[1]': ['van B'] })
    })

    it('follows a party whose number went to another processing', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'weg', 0)] })
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '6.1.1': [...parties, party(2, 'nieuw', 1)] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['Partij B', 'nieuw'] })
    })

    it('follows a party whose number went to its own processing', async () => {
      start('urn:nl:dpia:3.0', {
        '3.1': processings('A', 'B'),
        '6.1.1': [parties[0], party(1, 'weg', 0), party(2, 'ook weg', 1)],
      })
      const editor = await openEditor(FormType.DPIA)
      colleagueSaves({ '6.1.1': [parties[0], party(1, 'nieuw')] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['nieuw'] })
    })

    it('keeps a removed party that holds unsent text, with its processing', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'weg', 1)] })
      const editor = await openEditor(FormType.DPIA)
      await editor.type('6.1.1.2[2]', 'rol')
      colleagueSaves({ '6.1.1': parties })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['', 'Partij B'] })
      expect(server.state.answers['6.1.1'][2]).toMatchObject({ '6.1': 1, '6.1.1.2': { value: 'rol' } })
    })

    it('keeps a removed processing when a party in it holds unsent text', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'weg', 1)] })
      const editor = await openEditor(FormType.DPIA)
      await editor.type('6.1.1.2[2]', 'rol')
      colleagueSaves({ '3.1': processings('A'), '6.1.1': [parties[0]] })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['', ''] })
      expect(server.state.answers['6.1.1'][2]).toMatchObject({ _index: 2, '6.1': 1, '6.1.1.2': { value: 'rol' } })
    })

    it('keeps a removed party that holds an unsent interest', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'weg', 1)] })
      const editor = await openEditor(FormType.DPIA)
      await editor.type('7.1.1[2]', 'belang van Sam')
      colleagueSaves({ '6.1.1': parties })
      expect(await receiveAndSave(editor)).toEqual({ '6.1[0]': ['Partij A'], '6.1[1]': ['', 'Partij B'] })
      const { tasks } = await openEditor(FormType.DPIA)
      expect(tasks.getInstanceIdsForTask('7.1.1', '7.1[2]')).toEqual(['7.1.1[2]'])
    })
  })

  describe('after a login that expired', () => {
    // What this tab has not sent goes into the session. The colleague saves, and
    // the page opens again.
    async function signInAgain(answers: Record<string, unknown>) {
      server.sessionExpired = true
      await pastDebounce()
      server.sessionExpired = false
      cleanups.splice(0).forEach(cleanup => cleanup())
      colleagueSaves(answers)
      const editor = await openEditor(FormType.DPIA)
      expect(editor.p.conflictState.active).toBe(false)
      const here = shown(editor)
      await pastDebounce()
      const saved = await openEditor(FormType.DPIA)
      expect(shown(saved)).toEqual(here)
      return { here, tasks: saved.tasks, answers: saved.answers }
    }

    it('keeps two parties apart that were added at the same time', async () => {
      const editor = await openEditor(FormType.DPIA)
      await addParty(editor, 0, 'van Sam')
      await editor.type('7.1.1[2]', 'belang van Sam')
      const { here, tasks, answers } = await signInAgain({
        '6.1.1': [...parties, party(2, 'van Noor', 1)],
        '7.1': [{ _index: 2, '7.1.1': answer('belang van Noor') }, { _index: 3, '7.1.1': answer('tweede belang van A') }],
        '7.1.1': [{ _index: 0 }, { _index: 1 }, { _index: 2 }, { _index: 3, '7.1': 0 }],
      })
      expect(here).toEqual({ '6.1[0]': ['Partij A', 'van Sam'], '6.1[1]': ['Partij B', 'van Noor'] })
      const interests = (parent: string) => tasks.getInstanceIdsForTask('7.1.1', parent).map(id => answers.getAnswer(id))
      expect(interests('7.1[0]')).toEqual([null, 'tweede belang van A'])
      expect(interests('7.1[2]')).toEqual(['belang van Noor'])
      expect(interests('7.1[3]')).toEqual(['belang van Sam'])
    })

    it('keeps the party of a processing added here apart from one added there', async () => {
      start('urn:nl:dpia:3.0', { '3.1': processings('A'), '6.1.1': [parties[0]] })
      const editor = await openEditor(FormType.DPIA)
      await editor.addRow('3.1')
      useTaskDependencies().syncInstances.value()
      await editor.type('3.1.1[1]', 'B')
      await editor.type('6.1.1.1[1]', 'van B')
      const { here } = await signInAgain({ '6.1.1': [parties[0], party(1, 'tweede van A', 0)] })
      expect(here).toEqual({ '6.1[0]': ['Partij A', 'tweede van A'], '6.1[1]': ['van B'] })
    })

    it('leaves out the interests that were removed from an added party', async () => {
      const editor = await openEditor(FormType.DPIA)
      await addParty(editor, 0, 'van Sam')
      editor.tasks.addRepeatableTaskInstance('7.1.1', '7.1[2]')
      const last = editor.tasks.addRepeatableTaskInstance('7.1.1', '7.1[2]')
      await editor.type(last, 'derde belang')
      await editor.deleteRow('7.1.1', 2)
      await editor.deleteRow('7.1.1', 3)
      const { here, tasks } = await signInAgain({ '6.1.1': [...parties, party(2, 'van Noor', 1)] })
      expect(here).toEqual({ '6.1[0]': ['Partij A', 'van Sam'], '6.1[1]': ['Partij B', 'van Noor'] })
      expect(tasks.getInstanceIdsForTask('7.1.1', '7.1[3]')).toEqual([last])
    })
  })

  it('does not move the parties of a removed processing while their removal waits', async () => {
    start('urn:nl:dpia:3.0', { '3.1': processings('A', 'B'), '6.1.1': [...parties, party(2, 'van B', 1)] })
    const editor = await openEditor(FormType.DPIA)
    colleagueSaves({ '3.1': processings('A'), '6.1.1': [parties[0]] })
    const { changeId } = await editor.p.sync.handleRemoteChange('6')
    expect(shown(editor)).toEqual({ '6.1[0]': ['Partij A'] })
    await editor.p.sync.applyDeferredChanges(changeId)
    expect(shown(editor)).toEqual({ '6.1[0]': ['Partij A'] })
  })

  it('takes the empty interests of an added party, without sending anything back', async () => {
    const editor = await openEditor(FormType.DPIA)
    colleagueSaves({
      '6.1.1': [...parties, party(2, 'van Noor', 1)],
      '7.1': [{ _index: 0 }, { _index: 1 }, { _index: 2 }],
      '7.1.1': [{ _index: 0 }, { _index: 1 }, { _index: 2 }, { _index: 3, '7.1': 2 }],
    })
    await editor.p.sync.handleRemoteChange('1')
    expect(editor.tasks.getInstanceIdsForTask('7.1.1', '7.1[2]')).toEqual(['7.1.1[2]', '7.1.1[3]'])
    await pastDebounce()
    expect(server.puts).toBe(0)
  })

  it('shows an added party at once in the open section, without sending it back', async () => {
    const editor = await openEditor(FormType.DPIA)
    colleagueSaves({ '6.1.1': [...parties, party(2, 'van Noor', 1)] })
    const result = await editor.p.sync.handleRemoteChange('6')
    expect(result.activeSectionChanges).toEqual([])
    await pastDebounce()
    expect(server.puts).toBe(0)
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
