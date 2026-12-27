import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import { readAnswer, removeInstance, setText } from '@overheid-assessment/sync'
import * as Y from 'yjs'
import { versionHash } from '../../../boekhouding-backend/src/utils/versionHash'
import { assessments } from '../../src/api'
import { toBase64 } from '../../src/documents/base64'
import { createDocPersistence } from '../../src/documents/docPersistence'
import { closeForms, hasUnsavedForm } from '../../src/documents/inUse'
import { useLeftAnswers } from '../../src/documents/leftAnswers'
import { DOCUMENT_STORAGE_PREFIX, LEFT_ANSWERS_STORAGE_PREFIX, UI_STORAGE_PREFIX } from '../../src/storageKeys'
import { DocumentServer } from '../helpers/documentServer'
import { closeTabs, openTab as open, stopTheClock, type DocumentTab } from '../helpers/documentTab'
import { answer, dpiaState, iamaState, storesOf } from '../helpers/editorTab'

const network = vi.hoisted(() => ({ server: null as unknown as DocumentServer }))
vi.mock('../../src/documents/transport', async (original) => ({
  ...(await original<object>()),
  createTransport: (id: string) => network.server.transport(id),
}))

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const { DPIA, IAMA } = FormType
const MINE = 'a1:sam'

let server: DocumentServer
const serve = (state: object) => { network.server = server = new DocumentServer(state) }
const openTab = (form: FormType, id = MINE) => open(server, id, form, () => pass(1))
const stored = () => server.state.answers as Record<string, any>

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

describe('opening', () => {
  const begin = (state: unknown = server.state) => {
    storesOf(IAMA)
    const persistence = createDocPersistence({ assessmentId: MINE, userId: 'sam', form: IAMA, live: server.live(MINE), loaded: { name: 'Toets', state }, tell: vi.fn(), onOtherAnswer: vi.fn(), mayWrite: () => true, onForbidden: vi.fn() })
    return { persistence, opened: persistence.open() }
  }

  it('says why a form has to do without the document', async () => {
    serve(iamaState())
    server.tab(MINE).isOnline = false
    const offline = begin()
    await pass(1)
    expect(await offline.opened).toBe('no-answer')
    offline.persistence.close()

    server.tab(MINE).isOnline = true
    server.problem = { status: 'refused', problem: 'forbidden' }
    const forbidden = begin()
    await pass(1)
    expect(await forbidden.opened).toBe('forbidden')
    forbidden.persistence.close()
  })

  it('does not wait for a server that takes too long', async () => {
    serve(iamaState())
    server.holdsBack = true
    const { persistence, opened } = begin()
    await pass(10_000)
    expect(await opened).toBe('no-answer')
    persistence.close()
  })

  it('does not take a document in which the form cannot write what it shows', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }], '3.1.1[3]': answer('Los') }))
    await expect(openTab(DPIA)).rejects.toThrow('unreadable')
  })

  it('gives the state of the document, with what only the loaded state has', async () => {
    serve(dpiaState({ '0': answer('Tekst') }))
    server.state._prescanAnswers = { '0.1': { value: 'x' } } as any
    const { persistence, opened } = begin()
    await pass(1)
    expect(await opened).toBeNull()
    const state = persistence.loadAppState() as any
    expect(state.answers['0']).toEqual(stored()['0'])
    expect(state).not.toHaveProperty('_prescanAnswers')
    persistence.close()
  })

  it('gives the state without that when the loaded one is of another form', async () => {
    vi.setSystemTime('2027-01-04T09:00:00.000Z')
    serve(iamaState({ '1.1.1': answer('Tekst') }))
    const { persistence, opened } = begin({ metadata: { urn: 5 }, answers: [] })
    await pass(1)
    await opened
    expect((persistence.loadAppState() as any).answers['1.1.1']).toEqual({ value: 'Tekst', lastEditedAt: new Date().toISOString() })
    persistence.close()
  })
})

describe('what the form is told', () => {
  it('is saved once the server has it, and when that was', async () => {
    serve(iamaState())
    const { persistence, set } = await openTab(IAMA)
    const { sync, saveStatus } = persistence
    expect(saveStatus.value).toEqual({ state: 'saved', savedAt: undefined })
    server.holdsBack = true
    set('1.1.1', 'x')
    await pass(10)
    expect(saveStatus.value).toEqual({ state: 'saving' })
    expect([sync.hasUnsavedChanges.value, sync.saveFailing.value]).toEqual([true, false])
    server.holdsBack = false
    while (server.carry());
    await pass(1)
    expect(saveStatus.value).toEqual({ state: 'saved', savedAt: new Date(Date.now() - 1) })
    expect(sync.hasUnsavedChanges.value).toBe(false)
    expect(sync.knownVersion.value).toBe(2)
  })

  it('is the document of that moment', async () => {
    serve(iamaState({ '1.1.1': answer('x') }))
    const { persistence } = await openTab(IAMA)
    server.connect(MINE)
    const { doc } = persistence
    server.rebuild(iamaState({ '1.1.2': answer('y') }))
    await pass(1_000)
    expect(persistence.doc).not.toBe(doc)
    expect(persistence.doc.getMap('answers').has('1.1.2')).toBe(true)
  })

  it('is not saved when that keeps failing, until it is asked to try again', async () => {
    serve(iamaState())
    const { persistence, set } = await openTab(IAMA)
    server.tab(MINE).isOnline = false
    set('1.1.1', 'x')
    await pass(10)
    expect(persistence.saveStatus.value).toEqual({ state: 'saving' })
    await pass(20_000)
    expect(persistence.saveStatus.value).toEqual({ state: 'unsaved' })
    expect(persistence.sync.saveFailing.value).toBe(true)

    server.tab(MINE).isOnline = true
    await persistence.sync.retrySaveNow()
    await pass(1)
    expect(persistence.saveStatus.value.state).toBe('saved')

    server.tab(MINE).isOnline = false
    set('1.1.1', 'y')
    await pass(1_000)
    server.tab(MINE).isOnline = true
    await persistence.saveAppState()
    await pass(1)
    expect(stored()['1.1.1'].value).toBe('y')
  })

  it('is not saved while the server has no place for something', async () => {
    serve(iamaState())
    const { persistence, set, left } = await openTab(IAMA)
    server.problem = { status: 'refused', problem: 'update-refused', kind: 'write' }
    set('1.1.1', 'x')
    await pass(60_000)
    expect(persistence.status.value).toMatchObject({ saved: true, stopped: null })
    expect(persistence.saveStatus.value).toEqual({ state: 'unsaved' })
    expect(persistence.sync.hasUnsavedChanges.value).toBe(false)
    expect(left()).toMatchObject([{ address: '1.1.1', assessmentName: 'Toets', mine: 'x' }])
    useLeftAnswers().remove(left()[0].id)
    expect(persistence.saveStatus.value.state).toBe('saved')
  })

  it('leaves what has no place with the client as long as the tab does not keep the list', async () => {
    serve(iamaState())
    const { persistence, set, left } = await openTab(IAMA)
    server.problem = { status: 'refused', problem: 'update-refused', kind: 'write' }
    set('1.1.1', 'x')
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    await pass(60_000)
    expect(left()).toHaveLength(1)
    setItem.mockRestore()
    persistence.close()
    expect(sessionStorage.getItem(DOCUMENT_STORAGE_PREFIX + 'sam:' + MINE)).toContain('1.1.1')

    // Another page: the list is gone, and the client still has it.
    useLeftAnswers().remove(left()[0].id)
    server.problem = null
    await openTab(IAMA)
    await pass(10)
    expect(left()).toEqual([])
    expect(sessionStorage).toHaveLength(0)
  })

  it('names the question of what another page had left, once the form has those', async () => {
    serve(iamaState())
    const { persistence, set } = await openTab(IAMA)
    server.tab(MINE).isOnline = false
    set('1.1.1', 'x')
    await pass(1_000)
    persistence.close()
    server.tab(MINE).isOnline = true
    server.problem = { status: 'refused', problem: 'update-refused', kind: 'write' }
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    const { left } = await openTab(IAMA)
    await pass(60_000)
    setItem.mockRestore()
    expect(left()).toMatchObject([{ address: '1.1.1', question: expect.stringMatching(/^Wat is de aanleiding/) }])
  })

  it('names what is on its way for somebody who wants to leave', async () => {
    serve(iamaState())
    const { persistence, set } = await openTab(IAMA)
    const { unsent } = useLeftAnswers()
    expect(unsent()).toEqual([])
    server.tab(MINE).isOnline = false
    set('1.1.1', 'x')
    await pass(1_000)
    persistence.hostWrites.hiddenAnswers!.putBack('1.1.2', answer('Terug') as any)
    expect(unsent()).toMatchObject([{ address: '1.1.1', mine: 'x', why: 'Dit is nog niet bij de server aangekomen.' }, { address: '1.1.2', mine: 'Terug' }])
    expect(new Set(unsent().map(({ id }) => id)).size).toBe(2)
    expect(hasUnsavedForm()).toBe(true)
    closeForms()
    persistence.close()
    expect(hasUnsavedForm()).toBe(false)
  })

  it('puts what is not stored on the list as it closes, when the tab has no room to keep it', async () => {
    serve(iamaState())
    const { persistence, set, left } = await openTab(IAMA)
    server.tab(MINE).isOnline = false
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    set('1.1.1', 'x')
    await pass(3_000)
    expect(left()).toEqual([])
    persistence.close()
    expect(left()).toMatchObject([{ address: '1.1.1', mine: 'x', why: 'Dit is nog niet bij de server aangekomen.' }])
  })

  it('keeps for the pages after the form what stands at an answer on the list', async () => {
    serve(iamaState())
    const { persistence, set, left } = await openTab(IAMA)
    server.problem = { status: 'refused', problem: 'update-refused', kind: 'write' }
    set('1.1.1', 'x')
    await pass(60_000)
    server.problem = null
    server.answer('1.1.1', 'Van Noor')
    persistence.sync.handleRemoteChange('1')
    await pass(1_000)
    const { storedNow, openForm } = useLeftAnswers()
    expect([left()[0].stored, storedNow(left()[0])]).toEqual([null, 'Van Noor'])
    persistence.close()
    expect(openForm.value).toBeNull()
    expect(left()[0].stored).toBe('Van Noor')
  })

  it('has nothing to do for a change of a colleague but to fetch it', async () => {
    serve(iamaState())
    const { persistence, valueOf } = await openTab(IAMA)
    const { sync, conflictState } = persistence
    server.answer('1.1.1', 'Van Noor')
    expect(await sync.handleRemoteChange('1')).toMatchObject({ backgroundMerged: 0, activeSectionChanges: [] })
    await sync.waitForSaveComplete()
    await pass(10)
    expect(valueOf('1.1.1')).toBe('Van Noor')
    expect(sync.hasDeferredChanges()).toBe(false)
    expect(await sync.applyDeferredChanges({} as any)).toBe('stale')
    sync.applyDeferredOnNavigate('1')
    conflictState.resolve({} as any)
    expect(conflictState.active).toBe(false)
  })

  it('names the answers that were put back in a document that was built anew, until somebody looked', async () => {
    serve(iamaState({ '1.1.1': answer('Een antwoord') }))
    const { persistence, set, valueOf } = await openTab(IAMA)
    server.tab(MINE).isOnline = false
    set('1.1.1', 'Een antwoord van mij')
    await pass(1_000)
    server.rebuild(iamaState({ '1.1.1': answer('Nog een antwoord') }))
    server.tab(MINE).isOnline = true
    await persistence.sync.retrySaveNow()
    for (let waited = 0; waited < 20 && persistence.toCheck.value.size === 0; waited++) await pass(1_000)
    expect(valueOf('1.1.1')).toContain('van mij')
    expect([...persistence.toCheck.value]).toEqual(['1.1.1'])
    set('1.1.1', 'Een antwoord van mij, en ik typ nog')
    expect([...persistence.toCheck.value]).toEqual(['1.1.1'])
    await pass(5_000)
    set('1.1.2', 'Iets anders')
    server.answer('1.1.1', 'Van Noor')
    persistence.sync.handleRemoteChange('1')
    await pass(1_000)
    expect([...persistence.toCheck.value]).toEqual(['1.1.1'])
    set('1.1.1', 'Zo klopt het')
    expect([...persistence.toCheck.value]).toEqual([])
  })

  it('remembers the chapter that is open, and forgets it with the answers', async () => {
    serve(iamaState({ '1.1.1': answer('x') }))
    const first = await openTab(IAMA)
    first.taskStore.currentRootTaskId[IAMA] = '3'
    await pass(1)
    first.close()
    const again = await openTab(IAMA)
    again.persistence.restoreUiState()
    expect(again.taskStore.currentRootTaskId[IAMA]).toBe('3')
    again.persistence.clearSavedState()
    expect(localStorage.getItem(UI_STORAGE_PREFIX + MINE)).toBeNull()
    expect(again.answers()).toEqual({})
  })

  it('fills the stores the way the form does', async () => {
    serve(iamaState())
    const { persistence, answers } = await openTab(IAMA)
    persistence.applyAppState(iamaState({ '1.1.1': answer('x') }) as any)
    expect(answers()['1.1.1'].value).toBe('x')
  })
})

describe('two people who answer the same question at the same moment', () => {
  const NOOR = 'a2:noor'
  const image = (title: string) => ({ data: 'data:image/png;base64,AAAA', title })

  async function both(key: string, first: unknown, second: unknown) {
    serve(dpiaState({ '2.1': [{ _index: 0, '2.1.1': answer('Eerst') }] }))
    server.connect(MINE)
    server.connect(NOOR)
    const [sam, noor] = [await openTab(DPIA), await openTab(DPIA, NOOR)]
    server.holdsBack = true
    sam.set(key, first)
    noor.set(key, second)
    server.holdsBack = false
    while (server.carry()) await pass(1)
    await pass(2_000)
    while (server.carry()) await pass(1)
    expect(sam.valueOf(key)).toEqual(noor.valueOf(key))
    // One list is for the whole test, so both tabs have it.
    const left = useLeftAnswers().items.value.map(({ mine, why, assessmentId }) => ({ mine, why, assessmentId }))
    return { left, held: sam.valueOf(key), sam, noor }
  }
  const WHY = 'Iemand anders heeft dit intussen ook gewijzigd. Die wijziging is blijven staan.'

  it('keep the text that had to make way', async () => {
    const { left, held } = await both('2.1.1[0]', 'Van Sam', 'Van Noor')
    const isOfSam = held === 'Van Sam'
    expect(left).toEqual([{ mine: isOfSam ? 'Van Noor' : 'Van Sam', why: WHY, assessmentId: isOfSam ? NOOR : MINE }])
  })

  it('keep what they typed with an image', async () => {
    const { left, held } = await both('1.2.1[0]', image('Kaart van Sam'), image('Kaart van Noor'))
    expect(left).toMatchObject([{ mine: (held as any).title === 'Kaart van Sam' ? 'Kaart van Noor' : 'Kaart van Sam' }])
  })

  it('have nothing on the list for a choice, an empty answer or the same answer', async () => {
    expect((await both('2.1.4[0]', 'a', 'b')).left).toEqual([])
    expect((await both('2.1.1[0]', '', '')).left).toEqual([])
    expect((await both('2.1.1[0]', 'Zelfde', 'Zelfde')).left).toEqual([])
  })

  it.each([
    [true, MINE], [true, NOOR], [false, MINE], [false, NOOR],
  ])('are told when a choice became the one of somebody else (live: %s, stays: %s)', async (isLive, winner) => {
    serve(dpiaState({ '15.1.1': answer('true') }))
    if (isLive) for (const id of [MINE, NOOR]) server.connect(id)
    const random = vi.spyOn(crypto, 'getRandomValues')
    const openWith = (id: string) => {
      random.mockImplementation((into) => {
        (into as Uint32Array)[0] = id === winner ? 4_000_000_000 : 1_000_000
        return into
      })
      return openTab(DPIA, id)
    }
    const [sam, noor] = [await openWith(MINE), await openWith(NOOR)]
    random.mockRestore()

    // Sam does not hear that Noor changes it and puts it back.
    server.tab(MINE).isOnline = false
    server.disconnect(MINE)
    for (const value of ['false', 'true']) {
      noor.set('15.1.1', value)
      await pass(2_000)
    }
    sam.set('15.1.1', 'false')
    server.tab(MINE).isOnline = true
    window.dispatchEvent(new Event('online'))
    if (isLive) server.connect(MINE)
    await pass(5_000)
    noor.persistence.sync.retrySaveNow()
    await pass(1_000)
    expect([sam, noor].map((tab) => tab.valueOf('15.1.1'))).toEqual(winner === MINE ? ['false', 'false'] : ['true', 'true'])
    expect(sam.onOtherAnswer.mock.calls).toEqual(winner === MINE ? [] : [['15.1.1']])
    expect(sam.left()).toEqual([])
  })

  it('have nothing on the list when one of them saw the other', async () => {
    const { sam, noor } = await both('2.1.2[0]', '', '')
    sam.set('2.1.1[0]', 'Van Sam')
    await pass(2_000)
    expect(noor.valueOf('2.1.1[0]')).toBe('Van Sam')
    noor.set('2.1.1[0]', 'Van Sam, en Noor')
    await pass(2_000)
    expect(sam.valueOf('2.1.1[0]')).toBe('Van Sam, en Noor')
    expect(useLeftAnswers().items.value).toEqual([])
  })
})

describe('two people who type in one long text while one of them has no connection', () => {
  const NOOR = 'a2:noor'
  const KEY = '1.1.1'
  const marksOf = (tab: DocumentTab) => [...tab.persistence.toCheck.value]

  async function together(isLive = true) {
    serve(iamaState({ [KEY]: answer('Een zin.') }))
    if (isLive) [MINE, NOOR].forEach((id) => server.connect(id))
    return [await openTab(IAMA), await openTab(IAMA, NOOR)] as const
  }
  function lose(tab: DocumentTab): void {
    server.tab(tab.id).isOnline = false
    server.disconnect(tab.id)
  }
  function find(id: string, isLive = true): void {
    server.tab(id).isOnline = true
    if (isLive) server.connect(id)
    window.dispatchEvent(new Event('online'))
  }

  it.each([true, false])('mark it for whoever was away for long (live: %s)', async (isLive) => {
    const [sam, noor] = await together(isLive)
    lose(sam)
    // Just before the connection is back: what counts is how long it was gone.
    noor.set(KEY, 'Een zin van Noor.')
    noor.set('1.1.2', 'Ook van Noor')
    await pass(isLive ? 12_000 : 1_000)
    sam.set(KEY, 'Dit is een zin.')
    await pass(isLive ? 500 : 12_000)
    find(MINE, isLive)
    await pass(10_000)
    expect(sam.valueOf(KEY)).toContain('van Noor')
    expect([marksOf(sam), marksOf(noor)]).toEqual([[KEY], []])
    sam.persistence.checked(KEY)
    if (!isLive) return
    noor.set(KEY, `${noor.valueOf(KEY)} En door.`)
    await pass(500)
    sam.set(KEY, `${sam.valueOf(KEY)} En nog iets.`)
    await pass(15_000)
    noor.set(KEY, `${noor.valueOf(KEY)} Klaar.`)
    await pass(1_000)
    expect(sam.valueOf(KEY)).toContain('Klaar')
    expect(marksOf(sam)).toEqual([])
  })

  it.each([
    ['for a moment', 5_000, 'Een zin van Noor.', 'Dit is een zin.'],
    ['and only one of them typed', 13_000, 'Een zin.', 'Dit is een zin.'],
    ['and only the other typed', 13_000, 'Een zin van Noor.', 'Een zin.'],
  ])('have no mark when it was gone %s', async (_, gone, ofNoor, ofSam) => {
    const [sam, noor] = await together()
    lose(sam)
    sam.set(KEY, ofSam)
    noor.set(KEY, ofNoor)
    await pass(gone)
    find(MINE)
    await pass(10_000)
    expect(sam.valueOf(KEY)).toBe(noor.valueOf(KEY))
    expect([marksOf(sam), marksOf(noor)]).toEqual([[], []])
  })

  it('have none for a text that was on its way when the connection came back', async () => {
    const [sam, noor] = await together()
    lose(sam)
    await pass(13_000)
    server.holdsBack = true
    find(MINE)
    await pass(3_000)
    sam.set(KEY, 'Dit is een zin.')
    server.holdsBack = false
    while (server.carry());
    await pass(60_000)
    noor.set(KEY, `${noor.valueOf(KEY)} Van Noor.`)
    await pass(1_000)
    expect(sam.valueOf(KEY)).toBe('Dit is een zin. Van Noor.')
    expect(marksOf(sam)).toEqual([])
  })

  it('have none for a text that went with its row', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }, { _index: 1, '3.1.1': answer('B'), '3.1.2': answer('C') }] }))
    const [sam, noor] = [await openTab(DPIA), await openTab(DPIA, NOOR)]
    lose(sam)
    for (const { id } of Object.values(sam.taskStore.taskInstances[DPIA])) if (id.startsWith('3.1.') && id.endsWith('[1]')) sam.set(id, 'Van Sam')
    noor.removeRow('3.1[1]')
    await pass(13_000)
    find(MINE, false)
    await pass(10_000)
    expect(marksOf(sam)).toEqual([])
  })

  it.each([['Een zin van Noor.', [KEY]], ['Een zin.', []]])('mark it when the form opens again after that (%s)', async (ofNoor, marks) => {
    const [sam, noor] = await together()
    lose(sam)
    sam.set(KEY, 'Dit is een zin.')
    await pass(1_000)
    sam.close()
    noor.set(KEY, ofNoor)
    await pass(12_000)
    find(MINE)
    const again = await openTab(IAMA)
    await pass(5_000)
    expect(again.valueOf(KEY)).toContain('Dit is')
    expect(marksOf(again)).toEqual(marks)
  })

  it('mark it when the page comes back from another one', async () => {
    const [sam, noor] = await together()
    lose(sam)
    sam.set(KEY, 'Dit is een zin.')
    noor.set(KEY, 'Een zin van Noor.')
    await pass(1_000)
    window.dispatchEvent(new Event('pagehide'))
    await pass(12_000)
    find(MINE)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await pass(10_000)
    expect(sam.valueOf(KEY)).toContain('van Noor')
    expect(marksOf(sam)).toEqual([KEY])
  })
})

describe('two people who type in one short text', () => {
  const NOOR = 'a2:noor'
  const KEY = '2.1.1[0]'
  const lists = () => useLeftAnswers().items.value.map(({ mine, assessmentId }) => [assessmentId, mine])

  /** Of two values of the same moment the one of the highest number stays. */
  async function together(winner = NOOR) {
    serve(dpiaState({ '2.1': [{ _index: 0, '2.1.1': answer('') }] }))
    server.connect(MINE)
    server.connect(NOOR)
    const tabs: DocumentTab[] = []
    for (const id of [MINE, NOOR]) {
      const random = vi.spyOn(crypto, 'getRandomValues').mockImplementation((into) => {
        (into as Uint32Array)[0] = id === winner ? 4_000_000_000 : 1_000_000
        return into
      })
      tabs.push(await openTab(DPIA, id))
      random.mockRestore()
    }
    return tabs
  }
  /** Types behind what the field shows, like somebody at a keyboard. */
  const type = async (tab: DocumentTab, text: string, ms = 100) => {
    for (const letter of text) {
      tab.set(KEY, `${tab.valueOf(KEY)}${letter}`)
      await pass(ms)
    }
  }
  const storedText = () => (readAnswer(server.doc, '2.1[0]/2.1.1') as { value: string }).value

  it.each([MINE, NOOR])('each keep their own in the field, and then one of the two stands there, whole (%s)', async (winner) => {
    const [sam, noor] = await together(winner)
    for (let at = 0; at < 'Medewerkers van Sam'.length; at++) {
      await type(sam, 'Medewerkers van Sam'.charAt(at), 40)
      await type(noor, 'Burgers van Noor'.charAt(at), 60)
    }
    expect([sam.valueOf(KEY), noor.valueOf(KEY)]).toEqual(['Medewerkers van Sam', 'Burgers van Noor'])
    expect(noor.persistence.sync.hasUnsavedChanges.value || sam.persistence.sync.hasUnsavedChanges.value).toBe(true)
    await pass(3_000)
    const held = storedText()
    expect(['Medewerkers van Sam', 'Burgers van Noor']).toContain(held)
    expect([sam.valueOf(KEY), noor.valueOf(KEY)]).toEqual([held, held])
    expect(lists()).toEqual([held === 'Burgers van Noor' ? [MINE, 'Medewerkers van Sam'] : [NOOR, 'Burgers van Noor']])
    expect(sam.persistence.saveStatus.value.state === 'saved' || noor.persistence.saveStatus.value.state === 'saved').toBe(true)
  })

  it('go on in their own text when the field shows the other one at a short pause', async () => {
    const [sam, noor] = await together()
    server.holdsBack = true
    await type(sam, 'Van', 10)
    await type(noor, 'Een', 10)
    server.holdsBack = false
    while (server.carry());
    await pass(1_600)
    expect([sam.valueOf(KEY), lists()]).toEqual(['Een', [[MINE, 'Van']]])
    await type(sam, ' Sam')
    expect(sam.valueOf(KEY)).toBe('Van Sam')
    await pass(2_000)
    expect([sam.valueOf(KEY), storedText(), lists()]).toEqual(['Een', 'Een', [[MINE, 'Van Sam']]])
    await type(sam, ', en Sam')
    await pass(2_000)
    expect([storedText(), lists().length]).toEqual(['Een, en Sam', 1])
  })

  it('see what stands there as soon as they leave the field', async () => {
    const [sam, noor] = await together()
    await type(sam, 'Van Sam')
    await pass(600)
    await type(noor, ', en Noor', 50)
    await pass(100)
    expect(sam.valueOf(KEY)).toBe('Van Sam')
    sam.persistence.leftField()
    expect(sam.valueOf(KEY)).toBe('Van Sam, en Noor')
    expect(sam.onOtherAnswer).toHaveBeenCalledWith(KEY)
    expect(lists()).toEqual([])
  })

  it('have nothing on the list when they take turns', async () => {
    const [sam, noor] = await together()
    for (const [tab, text] of [[sam, 'Een'], [noor, ' twee'], [sam, ' drie'], [noor, ' vier']] as const) {
      await type(tab, text)
      await pass(1_500)
    }
    expect(storedText()).toBe('Een twee drie vier')
    expect(lists()).toEqual([])
  })

  it.each([[2_000, MINE], [2_000, NOOR], [13_000, MINE], [13_000, NOOR]])('lose one text once when the connection was gone for %i ms (%s)', async (gone, winner) => {
    const [sam, noor] = await together(winner)
    server.tab(MINE).isOnline = false
    server.disconnect(MINE)
    await type(sam, 'Van Sam')
    await pass(gone)
    await type(noor, 'Van Noor')
    await pass(1_600)
    server.tab(MINE).isOnline = true
    server.connect(MINE)
    window.dispatchEvent(new Event('online'))
    await pass(20_000)
    expect(sam.valueOf(KEY)).toBe(storedText())
    expect(lists()).toEqual([storedText() === 'Van Noor' ? [MINE, 'Van Sam'] : [NOOR, 'Van Noor']])
  })

  it('go on in their own text when the document comes back while they type', async () => {
    const [sam, noor] = await together()
    server.tab(MINE).isOnline = false
    server.disconnect(MINE)
    await type(sam, 'Van')
    await type(noor, 'Van Noor')
    for (const letter of ' Sam zelf, dat duurt') await type(sam, letter, 700)
    server.tab(MINE).isOnline = true
    server.connect(MINE)
    window.dispatchEvent(new Event('online'))
    await type(sam, ' even', 700)
    expect(sam.valueOf(KEY)).toBe('Van Sam zelf, dat duurt even')
    await pass(20_000)
    expect(storedText()).toBe('Van Noor')
    expect(lists()).toEqual([[MINE, 'Van Sam zelf, dat duurt even']])
  })

  /** Sam types on in a text that has to make way. */
  async function whileSamIsBehind(tabs: DocumentTab[]) {
    const [sam, noor] = tabs
    server.holdsBack = true
    sam.set(KEY, 'Van')
    noor.set(KEY, 'Van Noor')
    server.holdsBack = false
    while (server.carry());
    await pass(200)
    expect([storedText(), sam.valueOf(KEY)]).toEqual(['Van Noor', 'Van'])
    await type(sam, ' S')
  }

  it('have nothing on the list when both end with the same text', async () => {
    const [sam, noor] = await together()
    await whileSamIsBehind([sam, noor])
    sam.set(KEY, 'Van Noor')
    await pass(2_000)
    expect([sam.valueOf(KEY), storedText(), lists()]).toEqual(['Van Noor', 'Van Noor', []])
  })

  it('keep the stored text when the form changes elsewhere while somebody types', async () => {
    const [sam, noor] = await together()
    await whileSamIsBehind([sam, noor])
    sam.removeRow(`2.1[${await noor.addRow('2.1')}]`)
    await sam.addRow('2.1')
    await type(sam, 'am')
    expect([sam.valueOf(KEY), storedText()]).toEqual(['Van Sam', 'Van Noor'])
    await pass(2_000)
    expect(lists()).toEqual([[MINE, 'Van Sam']])
  })

  it('find it on the list too when another page has the stores by then', async () => {
    const [sam, noor] = await together()
    await whileSamIsBehind([sam, noor])
    sam.answerStore.answers[DPIA] = {}
    sam.close()
    expect(sam.answers()).toEqual({})
    expect(lists()).toEqual([[MINE, 'Van S']])
  })

  it('begin anew in a field that was made empty just now', async () => {
    const [sam, noor] = await together()
    await type(noor, 'Van Noor')
    await pass(2_000)
    noor.answerStore.removeAnswer(KEY)
    await pass(200)
    expect(sam.valueOf(KEY)).toBeUndefined()
    sam.set(KEY, 'Opnieuw')
    await pass(2_000)
    expect([noor.valueOf(KEY), storedText(), lists()]).toEqual(['Opnieuw', 'Opnieuw', []])
  })

  it('make nothing empty that they had not seen yet', async () => {
    const [sam, noor] = await together()
    noor.set(KEY, null)
    await pass(2_000)
    noor.set(KEY, 'Van Noor')
    await pass(200)
    sam.set(KEY, null)
    await pass(2_000)
    expect([sam.valueOf(KEY), storedText(), lists()]).toEqual(['Van Noor', 'Van Noor', []])
    noor.set(KEY, null)
    await pass(200)
    sam.set(KEY, '!')
    await pass(2_000)
    expect([sam.valueOf(KEY), storedText(), lists()]).toEqual([null, null, [[MINE, expect.stringContaining('Van Noor')]]])
  })

  it('find the text on the list that was in a field of a form that closed', async () => {
    const [sam, noor] = await together()
    await type(noor, 'Van Noor')
    await pass(2_000)
    server.holdsBack = true
    sam.set(KEY, 'Van Sam')
    noor.set(KEY, 'Van Noor zelf')
    server.holdsBack = false
    while (server.carry());
    await pass(1)
    const [loser, mine] = storedText() === 'Van Sam' ? [noor, 'Van Noor zelf'] : [sam, 'Van Sam']
    loser.set(KEY, `${mine}!`)
    await pass(1)
    window.dispatchEvent(new Event('pagehide'))
    expect(lists()).toEqual([[loser.id, `${mine}!`]])
    loser.close()
    expect(lists()).toHaveLength(1)
  })

  it('lose what they typed in a row that somebody removes', async () => {
    const [sam, noor] = await together()
    const index = await (async () => {
      const added = noor.addRow('2.1')
      await pass(10)
      return added
    })()
    const inRow = `2.1.1[${index}]`
    noor.set(inRow, 'Van Noor')
    await pass(2_000)
    server.holdsBack = true
    sam.set(inRow, 'Van Sam')
    noor.set(inRow, 'Van Noor zelf')
    server.holdsBack = false
    while (server.carry());
    await pass(1)
    const isOfSam = (readAnswer(server.doc, `2.1[${index}]/2.1.1`) as { value: string }).value === 'Van Sam'
    const [loser, other] = isOfSam ? [noor, sam] : [sam, noor]
    loser.set(inRow, 'Nog meer')
    other.removeRow(`2.1[${index}]`)
    await pass(500)
    expect(useLeftAnswers().items.value).toMatchObject([{
      mine: 'Nog meer', assessmentId: loser.id, why: expect.stringContaining('intussen verwijderd'), question: expect.stringMatching(/\(rij 2\)$/),
    }])
  })
})

describe('a row that a colleague removes while somebody types in it', () => {
  const NOOR = 'a2:noor'
  const risks = { '16.1': ['Eerste', 'Tweede', 'Derde'].map((risk, index) => ({ _index: index, '16.1.1': answer(risk) })) }
  /** The form keeps the first field of the second row by itself. */
  const fields = {
    '3.1': [{ _index: 0 }, { _index: 1 }],
    '5.1': [{ _index: 0 }, { _index: 1, '5.1.1': answer('Tweede') }],
    '5.1.1': [{ _index: 1, '5.1': 0 }, { _index: 2, '5.1': 1 }, { _index: 3, '5.1': 0 }],
  }
  const lists = () => useLeftAnswers().items.value

  /** Up to where Sam heard of the removal, and the server did not store it yet. */
  async function removed(state: object, question: string, row: string, ...others: string[]) {
    serve(dpiaState(state))
    server.connect(MINE)
    server.connect(NOOR)
    const [sam, noor] = [await openTab(DPIA), await openTab(DPIA, NOOR)]
    const { editor, release } = sam.edit(question)
    editor.type(' met no')
    await pass(1_000)
    server.holdsBack = true
    editor.type('g')
    for (const gone of [row, ...others]) noor.removeRow(gone)
    await pass(1)
    while (sam.doc().getMap('instances').has(row)) if (!server.carry()) await pass(5)
    expect(server.doc.getMap('instances').has(row)).toBe(true)
    return { sam, noor, editor, release }
  }
  async function goOn(ms = 5_000) {
    server.holdsBack = false
    while (server.carry());
    await pass(ms)
  }

  it('does not come back, and all of the text is on the list once', async () => {
    const { sam, noor, editor, release } = await removed(risks, '16.1.1[1]', '16.1[1]')
    expect(sam.rowsOf('16.1')).toEqual(['16.1[0]', '16.1[2]'])
    editor.type(' veel')
    editor.type(' meer')
    await pass(200)
    expect(sam.doc().getMap('instances').has('16.1[1]')).toBe(false)
    release()
    await goOn()
    for (const tab of [sam, noor]) {
      expect(tab.rowsOf('16.1')).toEqual(['16.1[0]', '16.1[2]'])
      expect(tab.shown()).toEqual(tab.loaded())
    }
    expect(stored()['16.1'].map((row: any) => row['16.1.1'].value)).toEqual(['Eerste', 'Derde'])
    expect(lists().map(({ mine, why }) => [mine, why])).toEqual([['Tweede met nog veel meer', expect.stringContaining('intussen verwijderd')]])
    expect(server.refusals).toEqual([])
  })

  it('takes nothing that somebody fills in at that very moment', async () => {
    const { sam, noor, release } = await removed(risks, '16.1.1[1]', '16.1[1]')
    const field = sam.taskStore.flatTasks[DPIA]['16.1'].childrenIds.find((id) => sam.taskStore.flatTasks[DPIA][id].type.includes('radio_option'))!
    release()
    sam.set(`${field}[1]`, '')
    sam.set('16.1.1[1]', 'Een ander risico')
    expect(sam.valueOf('16.1.1[1]')).toBeUndefined()
    await goOn()
    for (const tab of [sam, noor]) expect(tab.rowsOf('16.1')).toEqual(['16.1[0]', '16.1[2]'])
    expect(lists().map(({ mine }) => mine)).toEqual(['Tweede met nog', 'Een ander risico'])
  })

  it('is there again for new text when the form has it by itself', async () => {
    const { sam, noor, editor } = await removed(fields, '5.1.1[1]', '5.1.1[1]', '5.1.1[2]')
    expect(sam.rowsOf('5.1.1')).toContain('5.1.1[1]')
    editor.type(' veel')
    await pass(200)
    expect(sam.doc().getMap('instances').has('5.1.1[1]')).toBe(false)
    expect(lists().map(({ mine }) => mine)).toEqual(['Tweede met nog veel'])
    await goOn()
    expect(editor.value).toBe(sam.valueOf('5.1.1[1]') ?? '')
    editor.type(' Opnieuw.')
    await pass(5_000)
    for (const tab of [sam, noor]) {
      expect(tab.valueOf('5.1.1[1]')).toBe(editor.value)
      expect(tab.shown()).toEqual(tab.loaded())
    }
    expect(editor.value).toMatch(/ Opnieuw\.$/)
    expect(server.refusals).toEqual([])
  })

  it('has a word on the list in one piece that somebody puts together', async () => {
    const { sam, editor } = await removed(fields, '5.1.1[1]', '5.1.1[1]', '5.1.1[2]')
    const from = editor.value.length
    editor.dispatchEvent(new Event('compositionstart'))
    for (const [length, letters] of [' ', ' m', ' me', ' mee', ' meer'].entries()) editor.type(letters, from, from + length)
    editor.dispatchEvent(new Event('compositionend'))
    await pass(200)
    expect(lists().map(({ mine }) => mine)).toEqual(['Tweede met nog meer'])
    expect(editor.value).toBe('Tweede met nog meer')

    await goOn()
    expect(editor.value).toBe(sam.valueOf('5.1.1[1]') ?? '')
  })

  it('stays with its text when the server refuses the removal', async () => {
    const { sam, noor, editor, release } = await removed(risks, '16.1.1[1]', '16.1[1]')
    release()
    expect(editor.value).toBe('Tweede met nog')
    server.problem = { status: 'refused', problem: 'forbidden', kind: 'live' }
    server.holdsBack = false
    while (server.carry());
    server.problem = null
    await pass(30_000)
    for (const tab of [sam, noor]) {
      expect(tab.rowsOf('16.1').sort()).toEqual(['16.1[0]', '16.1[1]', '16.1[2]'])
      expect(tab.valueOf('16.1.1[1]')).toBe('Tweede met nog')
    }
    expect(stored()['16.1'][1]['16.1.1'].value).toBe('Tweede met nog')
    expect(sam.left()).toEqual([])
  })
})

describe('a document that was built anew without a row that somebody still had', () => {
  const NOOR = 'a2:noor'
  const state = {
    '3.1': [{ _index: 0 }],
    '6.1.1': [{ _index: 0, '6.1.1.1': answer('x') }, { _index: 1, '6.1.1.1': answer('y'), '6.1': 0 }],
  }

  /** Noor has no connection when Sam removes the second row, and the page of Noor added the one that follows it. */
  async function removedMeanwhile(text?: string) {
    serve(dpiaState(state))
    const sam = await openTab(DPIA)
    const noor = await openTab(DPIA, NOOR)
    server.tab(NOOR).isOnline = false
    noor.set('1.1', 'Van Noor')
    if (text !== undefined) noor.set('7.1.1[1]', text)
    void noor.persistence.sync.versionForExport(new AbortController().signal, () => {})
    await pass(2_000)
    expect(noor.doc().getMap('instances').has('7.1[1]')).toBe(true)
    sam.removeRow('6.1.1[1]')
    await pass(2_000)
    server.rebuild()
    return { sam, noor }
  }

  it.each([undefined, 'Een risico'])('gets all other work, and has that row nowhere (%s)', async (text) => {
    const { sam, noor } = await removedMeanwhile(text)
    server.tab(NOOR).isOnline = true
    window.dispatchEvent(new Event('online'))
    await pass(30_000)
    expect(server.refusals.filter((refusal) => !refusal.startsWith('lineage'))).toEqual([])
    expect(stored()['1.1'].value).toBe('Van Noor')
    for (const tab of [sam, noor]) {
      expect(tab.doc().getMap('instances').has('7.1[1]')).toBe(false)
      expect(tab.shown()).toEqual(tab.loaded())
    }
    expect(noor.left().map(({ mine, why }) => [mine, why])).toEqual(text === undefined ? [] : [[text, expect.stringContaining('intussen verwijderd')]])
  })

  it('gets it from the next page too', async () => {
    const { noor } = await removedMeanwhile('Een risico')
    noor.close()
    server.tab(NOOR).isOnline = true
    const next = await openTab(DPIA, NOOR)
    await pass(30_000)
    expect(server.refusals.filter((refusal) => !refusal.startsWith('lineage'))).toEqual([])
    expect(stored()['1.1'].value).toBe('Van Noor')
    expect(next.left().map(({ mine }) => mine)).toEqual(['Een risico'])
    expect(next.shown()).toEqual(next.loaded())
  })

  describe('with a row that follows a row that follows it', () => {
    const gone = expect.stringMatching(/^De rij of het antwoord waar dit bij hoorde, is intussen verwijderd\.$/)
    const lines = (tab: DocumentTab) => tab.left().map(({ address, mine, why }) => [address, mine, why])
    const both = [['6.1.1[1]/6.1.1.1', 'Een partij', gone], ['7.1[1]/7.1.1', 'Een risico', gone]]

    /** The first request of Noor after that is a write. */
    async function chainRemoved(back = (_noor: DocumentTab) => {}, before = async (_noor: DocumentTab) => {}) {
      serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] }))
      const sam = await openTab(DPIA)
      const noor = await openTab(DPIA, NOOR)
      await before(noor)
      server.tab(NOOR).isOnline = false
      for (const [key, text] of [['1.1', 'Van Noor'], ['6.1.1.1[1]', 'Een partij'], ['7.1.1[1]', 'Een risico']]) {
        noor.set(key, text)
        await pass(50)
      }
      sam.removeRow('3.1[1]')
      await pass(2_500)
      sam.close()
      server.rebuild()
      const from = server.requests.length
      server.tab(NOOR).isOnline = true
      back(noor)
      window.dispatchEvent(new Event('online'))
      return { noor, from }
    }

    it('takes both out, and tells of what was in them only', async () => {
      const { noor, from } = await chainRemoved()
      await pass(30_000)
      expect(server.requests[from]).toBe('write')
      expect(server.refusals.filter((refusal) => !refusal.startsWith('lineage'))).toEqual([])
      expect(stored()['1.1'].value).toBe('Van Noor')
      expect(Object.keys(stored()).filter((key) => /^[67]\./.test(key))).toEqual([])
      expect(lines(noor)).toEqual(both)
      expect(noor.shown()).toEqual(noor.loaded())
    })

    it('does not say that somebody removed them when the server refuses what comes after', async () => {
      const { noor } = await chainRemoved(() => { server.problem = { status: 'refused', problem: 'update-refused', kind: 'write' } })
      await pass(30_000)
      expect(lines(noor)).toEqual([...both, ['1.1', 'Van Noor', 'De server kon dit niet opslaan.']])
    })

    it('stops at the row where this person may not write any more, and keeps what is in the others', async () => {
      let [mayWrite, refusals, asked] = [true, 0, 0]
      const { noor } = await chainRemoved((noor) => noor.set('8.1.1.1[1]', 'Nog een'), async (noor) => {
        // The tab does not keep the list, so the client tells of the refused answer again with every other one.
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
        noor.onForbidden.mockImplementation(() => {
          refusals++
          mayWrite = false
        })
        // Whoever goes on asking may write in the end, so that this test fails instead of never ending.
        Object.defineProperty(noor.rights, 'mayWrite', { get: () => mayWrite || ++asked > 50 })
        server.problem = { status: 'refused', problem: 'forbidden', kind: 'write' }
        noor.set('1.1', 'Geweigerd')
        await pass(5_000)
        expect(refusals).toBeGreaterThan(0)
        server.problem = null
        mayWrite = true
        noor.set('1.1', 'Weer')
        await pass(5_000)
        expect(stored()['1.1'].value).toBe('Weer')
        refusals = asked = 0
      })
      while (refusals === 0) await pass(10)
      expect(asked).toBeLessThan(50)
      expect(noor.doc().getMap('instances').has('6.1.1[1]')).toBe(false)
      for (const row of ['7.1[1]', '8.1.1[1]']) expect(noor.doc().getMap('instances').has(row)).toBe(true)
      expect(noor.left().map(({ mine }) => mine)).toEqual(['Geweigerd', 'Een partij'])
    })

    it('has what was in them on the next page when this one closes before the rest is stored', async () => {
      const { noor } = await chainRemoved()
      while (noor.doc().getMap('instances').has('3.1[1]')) await pass(10)
      expect(stored()['1.1']).toBeUndefined()
      const kept = JSON.parse(sessionStorage.getItem(`${LEFT_ANSWERS_STORAGE_PREFIX}undefined`)!)
      expect(kept.map(({ mine }: { mine: string }) => mine)).toEqual(['Een partij', 'Een risico'])
      noor.close()
      const next = await openTab(DPIA, NOOR)
      await pass(30_000)
      expect(stored()['1.1'].value).toBe('Van Noor')
      expect(lines(next)).toEqual(both)
      expect(server.refusals.filter((refusal) => !refusal.startsWith('lineage'))).toEqual([])
    })
  })
})

describe('a row', () => {
  const rowsIn = (tab: DocumentTab, parent: string) =>
    tab.rowsOf('6.1.1').filter((id) => tab.taskStore.getInstanceById(id)?.parentInstanceId === parent)

  it('is in the form once it has a number', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }] }))
    const tab = await openTab(DPIA)
    const [top, inside] = [tab.addRow('3.1', '3'), tab.addRow('6.1.1', '6.1[0]')]
    await pass(1)
    expect(tab.rowsOf('3.1')).toContain(`3.1[${await top}]`)
    expect(rowsIn(tab, '6.1[0]')).toContain(`6.1.1[${await inside}]`)
  })

  it('has none when the row around it is gone', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }, { _index: 1 }] }))
    const tab = await openTab(DPIA)
    server.write((doc) => removeInstance(doc, '3.1', 1))
    const added = tab.addRow('6.1.1', '6.1[1]')
    await pass(1)
    expect(await added).toBeNull()
    expect(tab.rowsOf('6.1')).toEqual(['6.1[0]'])
  })

  it('is the same one when it is asked for again after no answer', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    const group = '1.actiepunten.tekst'
    server.holdsBack = true
    const lost = tab.addRow(group).catch((error: Error) => error)
    server.carry()
    server.tab(MINE).isOnline = false
    while (server.carry());
    expect(await lost).toBeInstanceOf(Error)

    server.holdsBack = false
    server.tab(MINE).isOnline = true
    const [again] = [tab.addRow(group)]
    await pass(1)
    const index = await again
    expect(tab.rowsOf(group)).toEqual([`${group}[0]`, `${group}[${index}]`])
    const another = tab.addRow(group)
    await pass(1)
    expect(await another).not.toBe(index)
  })

  describe('that a form starts with, where its number is taken', () => {
    const START = {
      '3.1': [{ _index: 0 }, { _index: 4 }],
      '6.1.1': [{ _index: 0 }, { _index: 4, '6.1.1.1': answer('x'), '6.1': 0 }],
    }
    const asked = () => server.requests.filter((kind) => kind === 'row').length

    it('comes from the server, one for everybody', async () => {
      serve(dpiaState(START))
      server.problem = { status: 'busy', afterMs: 1, kind: 'row' }
      const [mine, theirs] = [await openTab(DPIA), await openTab(DPIA, 'a1:noor')]
      await pass(10)
      expect(rowsIn(mine, '6.1[4]')).toEqual([])

      server.problem = null
      await pass(20_000)
      expect(asked()).toBe(4)
      expect(rowsIn(mine, '6.1[4]')).toHaveLength(1)
      expect(rowsIn(theirs, '6.1[4]')).toEqual(rowsIn(mine, '6.1[4]'))
      expect(rowsIn(mine, '6.1[0]')).toEqual(['6.1.1[0]', '6.1.1[4]'])
    })

    it('is another one when the one before it was removed', async () => {
      serve(dpiaState(START))
      const tab = await openTab(DPIA)
      await pass(1_000)
      const [first] = rowsIn(tab, '6.1[4]')
      tab.removeRow(first)
      await pass(20_000)
      expect(asked()).toBeLessThan(5)
      expect(rowsIn(tab, '6.1[4]')).toHaveLength(1)
      expect(rowsIn(tab, '6.1[4]')).not.toEqual([first])
    })

    it.each([
      ['before the answer comes', 0],
      ['before it asks again', 10],
    ])('is not asked for again when the form goes %s', async (_when, ms) => {
      serve(dpiaState(START))
      const tab = await openTab(DPIA)
      server.tab(MINE).isOnline = false
      await pass(ms)
      tab.close()
      server.tab(MINE).isOnline = true
      const { length } = server.requests
      await pass(60_000)
      expect(server.requests.slice(length)).not.toContain('row')
    })
  })
})

describe('the version of an export', () => {
  /** The server names version 3 when it holds what the form shows. */
  const compare = () => vi.spyOn(assessments, 'closeVersion').mockImplementation(async (_id, state) => {
    const stateMatches = versionHash(state) === server.hash
    return { version: stateMatches ? 3 : null, contentHash: server.hash, currentVersion: server.revision, stateMatches }
  })
  const search = (tab: DocumentTab, signal = new AbortController().signal) =>
    tab.persistence.sync.versionForExport(signal, () => {})

  it('is the one that holds what was just written', async () => {
    serve(iamaState())
    compare()
    const tab = await openTab(IAMA)
    tab.set('1.1.1', 'x')
    const found = search(tab)
    await pass(1_000)
    expect(await found).toEqual({ stamp: { version: 3, versionHash: server.hash } })
    expect(stored()['1.1.1'].value).toBe('x')
  })

  it('is there after a retry when saving failed before', async () => {
    serve(iamaState())
    compare()
    const tab = await openTab(IAMA)
    server.tab(MINE).isOnline = false
    tab.set('1.1.1', 'x')
    await pass(1_000)
    server.tab(MINE).isOnline = true
    const found = search(tab)
    await pass(10)
    expect(await found).toMatchObject({ stamp: { version: 3 } })
  })

  it('is not there for work that does not get stored', async () => {
    serve(iamaState())
    const closeVersion = compare()
    const tab = await openTab(IAMA)
    server.tab(MINE).isOnline = false
    tab.set('1.1.1', 'x')
    const found = search(tab)
    await pass(1_000)
    expect(await found).toEqual({ reason: 'unsaved' })
    expect(closeVersion).not.toHaveBeenCalled()

    server.tab(MINE).isOnline = true
    server.problem = { status: 'refused', problem: 'forbidden' }
    const refused = search(tab)
    await pass(1_000)
    expect(await refused).toEqual({ reason: 'unsaved' })
  })

  it('takes over what a colleague saved, and looks again', async () => {
    serve(iamaState())
    const closeVersion = compare()
    const tab = await openTab(IAMA)
    server.answer('1.1.1', 'Van Noor')
    const found = search(tab)
    await pass(1_000)
    expect(await found).toEqual({ stamp: { version: 3, versionHash: server.hash } })
    expect(tab.valueOf('1.1.1')).toBe('Van Noor')
    expect(closeVersion).toHaveBeenCalledTimes(2)
  })

  it('looks no further when colleagues keep saving', async () => {
    serve(iamaState())
    let count = 0
    const closeVersion = vi.spyOn(assessments, 'closeVersion').mockImplementation(async () => {
      server.answer('1.1.1', `Van Noor ${++count}`)
      return { version: null, contentHash: 'x', currentVersion: server.revision, stateMatches: false }
    })
    const tab = await openTab(IAMA)
    const found = search(tab)
    await pass(10_000)
    expect(await found).toEqual({ reason: 'changed' })
    expect(closeVersion).toHaveBeenCalledTimes(3)
  })

  it('is asked for again when somebody typed in the meantime', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    const closeVersion = compare()
    closeVersion.mockImplementationOnce(async () => {
      tab.set('1.1.1', 'Nog iets')
      return { version: 2, contentHash: 'x', currentVersion: 1, stateMatches: true }
    })
    const found = search(tab)
    await pass(5_000)
    expect(await found).toEqual({ stamp: { version: 3, versionHash: server.hash } })
  })

  it.each([
    ['a colleague gives an answer', () => server.answer('1.1.1', 'Van Noor')],
    ['the document is built anew', () => server.rebuild(iamaState({ '1.1.1': answer('Van Noor') }))],
  ])('is asked for again when %s during the request', async (_what, happens) => {
    serve(iamaState())
    server.connect(MINE)
    const tab = await openTab(IAMA)
    const answered = compare().getMockImplementation()!
    const closeVersion = compare().mockImplementationOnce(async (...asked) => {
      const found = await answered(...asked)
      happens()
      await pass(1)
      expect(tab.valueOf('1.1.1')).toBe('Van Noor')
      return found
    })
    const found = search(tab)
    await pass(1_000)
    expect(await found).toEqual({ stamp: { version: 3, versionHash: versionHash(tab.state()) } })
    expect(closeVersion).toHaveBeenCalledTimes(2)
  })

  it('is not there when changes keep coming in during the request', async () => {
    serve(iamaState())
    server.connect(MINE)
    const tab = await openTab(IAMA)
    const answered = compare().getMockImplementation()!
    let count = 0
    const closeVersion = compare().mockImplementation(async (...asked) => {
      const found = await answered(...asked)
      server.answer('1.1.1', `Van Noor ${++count}`)
      await pass(1)
      return found
    })
    const found = search(tab)
    await pass(1_000)
    expect(await found).toEqual({ reason: 'changed' })
    expect(closeVersion).toHaveBeenCalledTimes(3)
  })

  it('is not there while the text of a colleague is on the screen before it is stored', async () => {
    serve(iamaState())
    server.connect(MINE)
    const closeVersion = compare()
    const tab = await openTab(IAMA)
    const doc = server.doc
    setText(doc, '1.1.1', 'Van Noor')
    server.tell({ type: 'update', lineage: server.lineage, update: toBase64(Y.encodeStateAsUpdate(doc, Y.encodeStateVector(server.doc))) })
    await pass(1)
    expect(tab.valueOf('1.1.1')).toBe('Van Noor')
    const early = search(tab)
    await pass(1_000)
    expect(await early).toEqual({ reason: 'changed' })
    expect(closeVersion).toHaveBeenCalledTimes(3)

    server.answer('1.1.1', 'Van Noor')
    const found = search(tab)
    await pass(1_000)
    expect(await found).toEqual({ stamp: { version: 3, versionHash: server.hash } })
  })

  it('is not there when no version holds what the form shows', async () => {
    serve(iamaState())
    vi.spyOn(assessments, 'closeVersion').mockImplementation(async () =>
      ({ version: null, contentHash: 'x', currentVersion: 1, stateMatches: false }))
    const tab = await openTab(IAMA)
    const found = search(tab)
    await pass(1_000)
    expect(await found).toEqual({ reason: 'none' })
  })

  it('is looked for no longer once nobody waits for it', async () => {
    serve(iamaState())
    const closeVersion = compare()
    const tab = await openTab(IAMA)
    const controller = new AbortController()
    controller.abort()
    expect(await search(tab, controller.signal)).toEqual({ reason: 'unsaved' })

    server.holdsBack = true
    tab.set('1.1.1', 'x')
    const later = new AbortController()
    const found = search(tab, later.signal)
    await pass(10)
    later.abort()
    await pass(1)
    expect(await found).toEqual({ reason: 'unsaved' })
    expect(closeVersion).not.toHaveBeenCalled()
  })

  it('says nothing about another assessment that is open by then', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    vi.spyOn(assessments, 'closeVersion').mockImplementation(async () => {
      tab.persistence.close()
      return { version: 3, contentHash: 'x', currentVersion: 1, stateMatches: true }
    })
    const found = search(tab)
    await pass(1)
    expect(await found).toEqual({ reason: 'unsaved' })
  })

  it('stops between two rounds as well', async () => {
    serve(iamaState())
    const controller = new AbortController()
    vi.spyOn(assessments, 'closeVersion').mockImplementation(async () => {
      server.holdsBack = true
      return { version: null, contentHash: 'x', currentVersion: 9, stateMatches: false }
    })
    const tab = await openTab(IAMA)
    const found = search(tab, controller.signal)
    await pass(10)
    controller.abort()
    await pass(1)
    expect(await found).toEqual({ reason: 'changed' })
  })
})

it('stops with the scope of the form', async () => {
  serve(iamaState())
  const tab = await openTab(IAMA)
  const scope = effectScope()
  scope.run(() => tab.persistence.setupWatchers())!()
  scope.stop()
  tab.set('1.1.1', 'x')
  await pass(5_000)
  expect(server.requests).not.toContain('write')
})

describe('somebody whose rights change', () => {
  const reasons = (tab: DocumentTab) => tab.left().map(({ why, mine }) => [why, mine])

  it('finds text that the server does not take any more on the list, and goes on following the others', async () => {
    serve(iamaState({ '1.1.1': answer('Een') }))
    const tab = await openTab(IAMA)
    tab.onForbidden.mockImplementation(() => { tab.rights.mayWrite = false })
    server.tab(MINE).role = 'viewer'
    tab.set('1.1.1', 'Een en meer')
    await pass(5_000)
    expect(tab.onForbidden).toHaveBeenCalledOnce()
    expect(reasons(tab)).toEqual([['Je mocht dit assessment toen niet wijzigen.', 'Een en meer']])
    expect(tab.valueOf('1.1.1')).toBe('Een')

    server.connect(MINE, 'viewer')
    server.connect('a1:noor')
    const noor = await openTab(IAMA, 'a1:noor')
    server.requests.length = 0
    noor.set('1.1.1', 'Van Noor')
    await pass(1_000)
    // It went over the live connection, which only takes somebody who may write.
    expect(server.requests).not.toContain('write')
    expect(tab.valueOf('1.1.1')).toBe('Van Noor')
  })

  it.each([
    ['a row', (tab: DocumentTab) => tab.addRow('1.actiepunten.tekst').catch(() => {})],
    ['an answer that is filled in', (tab: DocumentTab) => tab.persistence.hostWrites.prefill!('1.1.2', 'Overgenomen')],
  ])('hears it when the server refuses %s', async (_, ask) => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    server.tab(MINE).role = 'viewer'
    void ask(tab)
    await pass(10)
    expect(tab.onForbidden).toHaveBeenCalledOnce()
    expect(tab.persistence.status.value).toMatchObject({ stopped: null, saved: true })
  })

  it('leaves a text where it is that somebody else hides', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    tab.set('1.1.1', 'Van mij')
    await pass(5_000)
    tab.rights.mayWrite = false
    tab.persistence.hostWrites.hiddenAnswers!.onHidden('1.1.1', '1.3.1')
    await pass(5_000)
    expect(stored()['1.1.1'].value).toBe('Van mij')
    expect(tab.left()).toEqual([])
  })

  it('writes nothing any more, and does again when that is allowed', async () => {
    serve(iamaState({ '1.1.1': answer('Een') }))
    const { set, rights, persistence, tell } = await openTab(IAMA)
    rights.mayWrite = false
    set('1.1.1', 'Twee')
    persistence.hostWrites.prefill!('1.1.2', 'Overgenomen')
    await pass(20_000)
    expect(persistence.saveStatus.value.state).toBe('saved')
    expect(server.requests).not.toContain('write')
    expect(server.requests).not.toContain('fill')
    rights.mayWrite = true
    set('1.1.1', 'Drie')
    await pass(5_000)
    expect(stored()['1.1.1'].value).toBe('Drie')
    expect(tell).not.toHaveBeenCalled()
  })

  it('asks for no rows that a form starts with', async () => {
    serve(dpiaState({
      '3.1': [{ _index: 0 }, { _index: 4 }],
      '6.1.1': [{ _index: 0 }, { _index: 4, '6.1.1.1': answer('x'), '6.1': 0 }],
    }))
    server.problem = { status: 'busy', afterMs: 1, kind: 'row' }
    const { rights } = await openTab(DPIA)
    await pass(10)
    const asked = () => server.requests.filter((kind) => kind === 'row').length
    expect(asked()).toBe(1)
    rights.mayWrite = false
    await pass(20_000)
    expect(asked()).toBe(1)
  })

  it('keeps a text aside that was coming back', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    server.tab(MINE).role = 'viewer'
    tab.persistence.hostWrites.hiddenAnswers!.putBack('1.1.2', answer('Terug') as any)
    tab.rights.mayWrite = false
    await pass(16_000)
    expect(reasons(tab)).toEqual([['Je mocht dit assessment toen niet wijzigen.', 'Terug']])
  })

  it('hears that the document is closed, and opens it again when that was not so', async () => {
    serve(iamaState())
    const { persistence, onForbidden } = await openTab(IAMA)
    server.tab(MINE).role = null
    persistence.reopen()
    expect(server.requests).toEqual(['open'])
    persistence.sync.handleRemoteChange('1')
    await pass(10_000)
    expect(persistence.status.value.stopped).toBe('forbidden')
    expect(onForbidden).toHaveBeenCalled()

    server.tab(MINE).role = 'editor'
    persistence.reopen()
    await pass(1)
    expect(persistence.status.value.stopped).toBeNull()
  })

  it('says so when it turns out that the assessment is deleted', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    server.tab(MINE).role = null
    tab.set('1.1.1', 'Net te laat')
    await pass(16_000)
    expect(reasons(tab)).toEqual([['Je mocht dit assessment toen niet wijzigen.', 'Net te laat']])
    tab.set('1.1.2', 'Nog later')
    tab.persistence.giveUp(true)
    expect(reasons(tab).map(([why]) => why)).toEqual(['Het assessment is verwijderd.', 'Het assessment is verwijderd.'])
  })

  it('names the row of an answer that went with it', async () => {
    serve(dpiaState({ '2.1': [{ _index: 0, '2.1.1': answer('A') }, { _index: 3, '2.1.1': answer('B') }] }))
    const tab = await openTab(DPIA)
    server.tab(MINE).isOnline = false
    tab.set('2.1.1[3]', 'Van mij')
    server.write((doc) => removeInstance(doc, '2.1', 3))
    await pass(2_000)
    server.tab(MINE).isOnline = true
    await tab.persistence.sync.retrySaveNow()
    await pass(10_000)
    expect(tab.left()).toMatchObject([{ mine: 'Van mij', question: expect.stringMatching(/ \(rij 2\)$/) }])
  })

  it('takes what is not stored to the list when the form closes for good', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    server.tab(MINE).isOnline = false
    tab.set('1.1.1', 'Nog niet weg')
    tab.persistence.giveUp()
    tab.close()
    expect(reasons(tab)).toEqual([['Je mocht dit assessment toen niet wijzigen.', 'Nog niet weg']])
    expect(Object.keys(sessionStorage).filter((key) => key.startsWith(DOCUMENT_STORAGE_PREFIX))).toEqual([])
  })
})
