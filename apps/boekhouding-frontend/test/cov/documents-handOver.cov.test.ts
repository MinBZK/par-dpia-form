import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActivePinia } from 'pinia'
import { FormType } from '@overheid-assessment/core'
import type { KeptEntry } from '@overheid-assessment/sync'
import { createApiPersistence } from '../../src/ApiPersistence'
import { createDocPersistence, leaveKept } from '../../src/documents/docPersistence'
import { editsForOrdinarySave } from '../../src/documents/handOver'
import { useLeftAnswers } from '../../src/documents/leftAnswers'
import { DOCUMENT_STORAGE_PREFIX, PENDING_STORAGE_PREFIX } from '../../src/storageKeys'
import { serverHolds, server as ordinary } from '../helpers/assessmentServer'
import { DocumentServer } from '../helpers/documentServer'
import { closeTabs, openTab, stopTheClock, type DocumentTab } from '../helpers/documentTab'
import { answer, dpiaState, iamaState, storesOf } from '../helpers/editorTab'

const network = vi.hoisted(() => ({ server: null as unknown as DocumentServer }))
vi.mock('../../src/api', () => import('../helpers/assessmentServer'))
vi.mock('../../src/composables/useAuth', async () => {
  const { ref } = await import('vue')
  const auth = { user: ref({ id: 'sam' }), sessionExpired: ref(false) }
  return { useAuth: () => auth }
})
vi.mock('../../src/documents/transport', async () => ({ createTransport: (id: string) => network.server.transport(id) }))

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const { DPIA, IAMA } = FormType
const SAM = 'a1:sam'
const list = () => useLeftAnswers().items.value.map(({ address, mine, why }) => ({ address, mine, why }))

let server: DocumentServer
beforeEach(() => {
  stopTheClock()
  sessionStorage.clear()
  localStorage.clear()
})
afterEach(() => {
  closeTabs()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const open = (form: FormType) => openTab(server, SAM, form, () => pass(1))

/** Sam works without a connection and loads the page again, after which the form saves the ordinary way. */
async function withoutTheDocument(form: FormType, state: object, work: (tab: DocumentTab) => unknown, { meanwhile = (_state: any) => {}, mayWrite = true, opens = true } = {}) {
  network.server = server = new DocumentServer(state)
  const tab = await open(form)
  server.tab(SAM).isOnline = false
  await work(tab)
  await pass(2_500)
  tab.close()

  const now = JSON.parse(JSON.stringify(server.state))
  meanwhile(now)
  serverHolds(now)
  const { pinia, fill, answerStore, taskStore } = storesOf(form)
  const document = createDocPersistence({
    assessmentId: SAM, userId: 'sam', form, live: server.live(SAM), loaded: { name: 'Toets', state: now },
    tell: vi.fn(), onOtherAnswer: vi.fn(), mayWrite: () => mayWrite, onForbidden: vi.fn(),
  })
  if (opens) {
    const opening = document.open()
    await pass(1)
    expect(await opening).toBe('no-answer')
  }
  document.close()

  const save = createApiPersistence(SAM)
  fill(await save.loadAppState(form))
  setActivePinia(pinia)
  document.handOver()
  save.snapshotBaseline!()
  await pass(10)
  return { save, answers: () => answerStore.answers[form], rows: (group: string) => taskStore.getInstanceIdsForTask(group), completed: () => [...taskStore.completedRootTaskIds[form]] }
}

const stored = () => ordinary.state.answers
const keptKeys = () => Object.keys(sessionStorage).filter((key) => key.startsWith(DOCUMENT_STORAGE_PREFIX) || key.startsWith(PENDING_STORAGE_PREFIX))

describe('what a tab did not get into the document', () => {
  it('is stored by the ordinary save', async () => {
    const { save, answers } = await withoutTheDocument(IAMA, iamaState({ '1.1.1': answer('Er stond al iets'), '1.1.2': answer('Weg hiermee') }), (tab) => {
      tab.set('1.1.1', 'Er stond al iets, en meer')
      tab.answerStore.removeAnswer('1.1.2')
      tab.taskStore.completedRootTaskIds[IAMA] = new Set(['1'])
    })
    expect(answers()['1.1.1'].value).toBe('Er stond al iets, en meer')
    expect(save.conflictState.active).toBe(false)
    expect(stored()['1.1.1'].value).toBe('Er stond al iets, en meer')
    expect(stored()['1.1.2']).toBeUndefined()
    expect(ordinary.state.metadata.completedTasks).toEqual(['1'])
    expect(keptKeys()).toEqual([])
    expect(list()).toEqual([])
  })

  it('asks about an answer that somebody else changed meanwhile', async () => {
    const { save } = await withoutTheDocument(IAMA, iamaState({ '1.1.1': answer('Eerst') }), (tab) => tab.set('1.1.1', 'Van Sam'), {
      meanwhile: (state) => { state.answers['1.1.1'] = answer('Van Noor') },
    })
    expect(save.conflictState.active).toBe(true)
    expect(save.conflictState.fields).toMatchObject([{ fieldId: '1.1.1', myFormatted: 'Van Sam', theirFormatted: 'Van Noor' }])
    expect(ordinary.puts).toBe(0)
  })

  it('takes the rows along', async () => {
    const state = dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }, { _index: 2, '3.1.1': answer('C') }] })
    const { rows, save } = await withoutTheDocument(DPIA, state, (tab) => {
      tab.removeRow('3.1[1]')
      tab.set('3.1.1[2]', 'C en meer')
    })
    expect(save.conflictState.active).toBe(false)
    expect(rows('3.1')).toEqual(['3.1[0]', '3.1[2]'])
    expect(stored()['3.1']).toMatchObject([{ _index: 0 }, { _index: 2, '3.1.1': { value: 'C en meer' } }])
  })

  it('is also found when nothing opened the document', async () => {
    const { answers } = await withoutTheDocument(IAMA, iamaState(), (tab) => tab.set('1.1.1', 'Van gisteren'), { opens: false })
    expect(answers()['1.1.1'].value).toBe('Van gisteren')
    expect(stored()['1.1.1'].value).toBe('Van gisteren')
    expect(keptKeys()).toEqual([])
  })

  it('goes on the list for somebody who may only read', async () => {
    const { answers } = await withoutTheDocument(IAMA, iamaState(), (tab) => tab.set('1.1.1', 'Te laat'), { mayWrite: false, opens: false })
    expect(answers()['1.1.1']).toBeUndefined()
    expect(list()).toEqual([{ address: '1.1.1', mine: 'Te laat', why: 'Je mocht dit assessment toen niet wijzigen.' }])
    expect(keptKeys()).toEqual([])
  })

  it('goes on the list when its row is gone', async () => {
    const state = dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] })
    await withoutTheDocument(DPIA, state, (tab) => tab.set('3.1.1[1]', 'B en meer'), { meanwhile: ({ answers }) => { answers['3.1'].pop() } })
    expect(list()).toEqual([{ address: '3.1[1]/3.1.1', mine: 'B en meer', why: 'De rij of het antwoord waar dit bij hoorde, is intussen verwijderd.' }])
    expect(ordinary.puts).toBe(0)
    expect(keptKeys()).toEqual([])
  })

  it('goes on the list once when the storage does not take it', async () => {
    const setItem = Storage.prototype.setItem
    const state = dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] })
    await withoutTheDocument(DPIA, state, (tab) => {
      tab.set('3.1.1[0]', 'Past niet')
      tab.set('3.1.1[1]', 'Hoort nergens')
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (key.startsWith(PENDING_STORAGE_PREFIX)) throw new DOMException('full', 'QuotaExceededError')
        setItem.call(this, key, value)
      })
    }, { meanwhile: ({ answers }) => { answers['3.1'].pop() } })
    expect(list()).toEqual([
      { address: '3.1[1]/3.1.1', mine: 'Hoort nergens', why: 'De rij of het antwoord waar dit bij hoorde, is intussen verwijderd.' },
      { address: '3.1[0]/3.1.1', mine: 'Past niet', why: 'Dit is nog niet bij de server aangekomen.' },
    ])
  })

  it('leaves nothing behind when there was nothing', async () => {
    const { save } = await withoutTheDocument(IAMA, iamaState(), () => {})
    expect(save.saveStatus!.value.state).toBe('saved')
    expect(keptKeys()).toEqual([])
    expect(ordinary.puts).toBe(0)
  })
})

describe('what a tab kept of an assessment that the server does not give any more', () => {
  const refuse = async (refused: 'forbidden' | 'deleted', work: (tab: DocumentTab) => unknown) => {
    network.server = server = new DocumentServer(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] }))
    const tab = await open(DPIA)
    await work(tab)
    await pass(2_500)
    tab.close()
    storesOf(IAMA)
    leaveKept({
      assessmentId: SAM, userId: 'sam', form: DPIA, live: server.live(SAM), loaded: { name: 'Toets' },
      tell: vi.fn(), onOtherAnswer: vi.fn(), onForbidden: vi.fn(),
    }, refused)
    await pass(10)
    return useLeftAnswers().items.value
  }

  it.each([
    ['forbidden', 'Je mocht dit assessment toen niet wijzigen.'],
    ['deleted', 'Het assessment is verwijderd.'],
  ] as const)('goes on the list, with its question and nothing about what is stored: %s', async (refused, why) => {
    const items = await refuse(refused, (tab) => {
      server.tab(SAM).isOnline = false
      tab.set('3.1.1[1]', 'B en meer')
    })
    expect(items).toMatchObject([{ mine: 'B en meer', why, stored: null, assessmentName: 'Toets', question: expect.not.stringMatching(/^Vraag/) }])
    expect(keptKeys()).toEqual([])
  })
})

describe('the edits for the ordinary save', () => {
  const since = Date.parse('2026-12-01T10:00:00.000Z')
  const text = (value: string) => ({ kind: 'text' as const, value })
  const convert = (work: KeptEntry[], answers = {}, form: FormType = DPIA) => {
    storesOf(form).fill((form === DPIA ? dpiaState : iamaState)(answers) as any)
    return editsForOrdinarySave(work, form)
  }

  it('are made over what stands there now when that is what stood there', () => {
    const { edits } = convert([
      { kind: 'answer', address: '1.1.1', since, base: text('Zelfde'), mine: text('Nieuw') },
      { kind: 'answer', address: '1.1.2', since, base: text(''), mine: text('Nieuw') },
      { kind: 'answer', address: '1.3.4', since, base: text('Anders'), mine: null },
      { kind: 'answer', address: '1.2.1', since, mine: text('Zonder te weten') },
      { kind: 'answer', address: '1.2.2', since, base: { kind: 'raw', raw: { x: 1 } } as any, mine: text('Over iets') },
    ], { '1.1.1': answer('Zelfde'), '1.3.4': answer('Nu') }, IAMA)
    const value = { value: 'Nieuw', lastEditedAt: '2026-12-01T10:00:00.000Z' }
    expect(edits).toEqual([
      { key: '1.1.1', value, base: answer('Zelfde') },
      { key: '1.1.2', value, base: null },
      { key: '1.3.4', value: null, base: { value: 'Anders' } },
      { key: '1.2.1', value: { ...value, value: 'Zonder te weten' } },
      { key: '1.2.2', value: { ...value, value: 'Over iets' }, base: { kind: 'raw', raw: { x: 1 } } },
    ])
  })

  it('are one for each place, over what stood there first', () => {
    const { edits } = convert([
      { kind: 'answer', address: '1.1.1', since, base: null, mine: text('Een') },
      { kind: 'answer', address: '1.1.1', since, base: text('Een'), mine: text('Een en twee') },
    ], {}, IAMA)
    expect(edits).toMatchObject([{ key: '1.1.1', value: { value: 'Een en twee' }, base: null }])
  })

  it('know the first row of a group as a row that is there', () => {
    expect(convert([
      { kind: 'row', address: '3.1[0]', since, base: { '3.1[0]/3.1.1': text('A') }, mine: false },
      { kind: 'row', address: '3.1[4]', since, base: null, mine: true },
      { kind: 'answer', address: '3.1[4]/3.1.1', since, base: null, mine: text('D') },
      { kind: 'row', address: '3.1[5]', since, mine: false },
    ], { '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1 }] }).edits).toMatchObject([
      { key: '3.1.1[0]', value: null, base: answer('A') },
      { key: 'row.3.1[0]', value: false, base: null },
      { key: 'row.3.1[4]', value: true, base: null },
      { key: '3.1.1[4]', value: { value: 'D' }, base: null },
      { key: 'row.3.1[5]', value: null, base: true },
    ])
  })

  it('leave out what the form has no place for', () => {
    const work: KeptEntry[] = [
      { kind: 'left', address: '1.1', since },
      { kind: 'answer', address: '1.1', since, mine: { kind: 'raw', raw: 3 } as any },
      { kind: 'row', address: '6.1.1[9]', since, base: null, mine: true },
      { kind: 'answer', address: '6.1.1[9]/6.1.1.1', since, base: null, mine: text('In een rij van een rij') },
      { kind: 'row', address: '6.1.1[0]', since, base: {}, mine: false },
    ]
    const { edits, left } = convert(work)
    expect(edits).toEqual([])
    expect(left).toEqual([
      { entry: work[0], reason: 'not-kept' },
      { entry: work[1], reason: 'gone' },
      { entry: work[3], reason: 'gone' },
      { entry: work[4], reason: 'changed' },
    ])
  })
})
