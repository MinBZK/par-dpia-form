import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import { removeInstance } from '@overheid-assessment/sync'
import { useLeftAnswers } from '../../src/documents/leftAnswers'
import { DocumentServer } from '../helpers/documentServer'
import { closeTabs, openTab as open, stopTheClock, type DocumentTab } from '../helpers/documentTab'
import { answer, dpiaState, iamaState } from '../helpers/editorTab'

const network = vi.hoisted(() => ({ server: null as unknown as DocumentServer }))
vi.mock('../../src/documents/transport', async (original) => ({
  ...(await original<object>()),
  createTransport: (id: string) => network.server.transport(id),
}))

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const { DPIA, IAMA } = FormType
const [SAM, NOOR] = ['a1:sam', 'a1:noor']
const [TEXT, CHOICE, OTHER, THIRD] = ['1.1.1', '1.3.1', '1.1.2', '1.2.1']

let server: DocumentServer
const serve = (state: object) => { network.server = server = new DocumentServer(state) }
const stored = () => server.state.answers as Record<string, any>
const asked = (kind: string) => server.requests.filter((request) => request === kind).length
async function openTab(id = SAM, form: FormType = IAMA) {
  const tab = await open(server, id, form, () => pass(1))
  server.connect(id)
  return tab
}
const CHANGED = 'Iemand anders heeft dit intussen ook gewijzigd. Die wijziging is blijven staan.'
const writes = (tab: DocumentTab) => {
  const { prefill, requestRow, hiddenAnswers } = tab.persistence.hostWrites
  return { prefill: prefill!, requestRow: requestRow!, ...hiddenAnswers! }
}
const left = (tab: DocumentTab) => tab.left()

beforeEach(() => {
  stopTheClock()
  sessionStorage.clear()
})

afterEach(() => {
  closeTabs()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('gives an editor the text of the document, and the other way round', async () => {
  serve(iamaState({ [TEXT]: answer('Hallo') }))
  const tab = await openTab()
  const { editor, release } = tab.edit(TEXT)
  editor.type(' Sam')
  await pass(1_000)
  expect(stored()[TEXT].value).toBe('Hallo Sam')
  release()
})

describe('an answer that the form fills in', () => {
  it('is there once, also when two forms do it, and is nobody\'s change', async () => {
    serve(iamaState())
    const [mine, theirs] = [await openTab(), await openTab(NOOR)]
    for (const tab of [mine, theirs]) {
      writes(tab).prefill(TEXT, 'Een')
      writes(tab).prefill(TEXT, 'Een begin')
    }
    await pass(10)
    expect([mine, theirs].map((tab) => tab.valueOf(TEXT))).toEqual(['Een begin', 'Een begin'])
    expect(stored()[TEXT].value).toBe('Een begin')
    expect(mine.onOtherAnswer).not.toHaveBeenCalled()
    expect([asked('fill'), asked('write')]).toEqual([2, 0])
  })

  it('stays away from an answer, also from an emptied one that comes meanwhile', async () => {
    serve(iamaState({ [TEXT]: answer('Van Noor') }))
    const tab = await openTab()
    writes(tab).prefill(TEXT, 'Een begin')
    writes(tab).prefill(OTHER, '')
    server.disconnect(SAM)
    server.answer(OTHER, '')
    writes(tab).prefill(OTHER, 'Een begin')
    await pass(20_000)
    expect(tab.valueOf(TEXT)).toBe('Van Noor')
    expect(tab.valueOf(OTHER)).toBe('')
    expect(asked('fill')).toBe(1)
  })

  it('comes after a while when the server could not do it, and not without the form', async () => {
    serve(iamaState())
    const tab = await openTab()
    server.problem = { status: 'busy', afterMs: 1, kind: 'fill' }
    writes(tab).prefill(TEXT, 'Een begin')
    writes(tab).prefill(OTHER, 'Nog een')
    await pass(1_000)
    server.problem = null
    tab.set(OTHER, 'Zelf getypt')
    await pass(15_000)
    expect([tab.valueOf(TEXT), tab.valueOf(OTHER)]).toEqual(['Een begin', 'Zelf getypt'])

    server.problem = { status: 'busy', afterMs: 1, kind: 'fill' }
    writes(tab).prefill(THIRD, 'Te laat')
    await pass(1_000)
    const before = asked('fill')
    tab.close()
    await pass(60_000)
    expect(asked('fill')).toBe(before)
  })

  it('waits for what somebody did here, and is not asked for when that brought an answer', async () => {
    serve(iamaState())
    const tab = await openTab()
    server.disconnect(SAM)
    server.holdsBack = true
    tab.set(OTHER, 'Zelf getypt')
    writes(tab).prefill(TEXT, 'Een begin')
    await pass(1)
    server.answer(TEXT, 'Van Noor')
    server.holdsBack = false
    while (server.carry()) await pass(1)
    expect(tab.valueOf(TEXT)).toBe('Van Noor')
    expect(asked('fill')).toBe(0)
  })

  it('is tried again when what somebody did here does not get stored', async () => {
    serve(iamaState())
    const tab = await openTab()
    server.disconnect(SAM)
    server.tab(SAM).isOnline = false
    tab.set(OTHER, 'Zelf getypt')
    writes(tab).prefill(TEXT, 'Een begin')
    await pass(1_000)
    expect(asked('fill')).toBe(0)
    server.tab(SAM).isOnline = true
    await pass(40_000)
    expect(tab.valueOf(TEXT)).toBe('Een begin')
  })
})

describe('a row that somebody asks for', () => {
  const GROUP = '1.actiepunten.tekst'

  it('does not come without a connection, when the server refuses, and in a row that is gone', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] }))
    const tab = await openTab(SAM, DPIA)
    server.tab(SAM).isOnline = false
    await expect(tab.addRow('3.1', '3')).rejects.toThrow('Failed to fetch')
    expect(tab.tell).toHaveBeenLastCalledWith('Een rij toevoegen kan alleen met verbinding. Typen kan wel.')

    server.tab(SAM).isOnline = true
    server.problem = { status: 'busy', afterMs: 1, kind: 'row' }
    await expect(tab.addRow('3.1', '3')).rejects.toThrow('busy')
    expect(tab.tell).toHaveBeenLastCalledWith('De rij is niet toegevoegd. Probeer het opnieuw.')

    server.problem = null
    server.disconnect(SAM)
    server.write((doc) => {
      doc.getMap('answers').delete('3.1[1]/3.1.1')
      removeInstance(doc, '3.1', 1)
    })
    expect(await tab.addRow('6.1.1', '6.1[1]')).toBeNull()
    expect(tab.tell).toHaveBeenLastCalledWith('De rij is niet toegevoegd. Het onderdeel waar die in hoort, is intussen verwijderd.')
    expect(tab.tell).toHaveBeenCalledTimes(3)
  })

  it('comes after the rows that this form adds itself', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }] }))
    const tab = await openTab(SAM, DPIA)
    server.disconnect(SAM)
    server.holdsBack = true
    let index: number | null = null
    void tab.addRow('3.1', '3').then((added) => { index = added })
    while (index === null) {
      server.carry()
      await pass(0)
    }
    const inner = tab.addRow('6.1.1', `6.1[${index}]`)
    expect(tab.doc().getMap('instances').has(`3.1[${index}]`)).toBe(true)
    expect(tab.persistence.saveStatus.value.state).toBe('saving')
    await pass(1_000)
    expect(asked('row')).toBe(1)
    server.holdsBack = false
    while (server.carry()) await pass(1)
    expect(tab.rowsOf('6.1.1')).toContain(`6.1.1[${await inner}]`)
    expect(tab.tell).not.toHaveBeenCalled()
  })

  it('says that the rows that follow come from the document', async () => {
    serve(iamaState())
    const tab = await openTab()
    expect(tab.persistence.hostWrites.isOwnChange!()).toBe(false)
    expect(await tab.addRow(GROUP)).toBe(1)
  })
})

describe('an answer that comes back when its question shows again', () => {
  const back = (value: any) => ({ value, lastEditedAt: '2026-12-27T10:00:00.000Z' })

  it('is there again, unless that is nothing or already there', async () => {
    serve(iamaState({ [TEXT]: answer('Zelfde'), [CHOICE]: answer('ja') }))
    const tab = await openTab()
    const { putBack } = writes(tab)
    putBack(TEXT, back('Zelfde'))
    putBack(CHOICE, back(''))
    putBack(OTHER, back(''))
    await pass(10)
    expect([tab.valueOf(TEXT), tab.valueOf(CHOICE), tab.valueOf(OTHER)]).toEqual(['Zelfde', 'ja', ''])
    expect(left(tab)).toEqual([])
    // The emptied one keeps the form from filling something in there.
    expect(stored()[OTHER].value).toBe('')
  })

  it('goes on the list next to what somebody else answered', async () => {
    serve(iamaState({ [TEXT]: answer('Van Noor'), [CHOICE]: answer('nee'), '4.1.1.1': answer(['x']) }))
    const tab = await openTab()
    const { putBack } = writes(tab)
    putBack(TEXT, back('Van mij'))
    putBack(CHOICE, back('ja'))
    putBack('4.1.1.1', back(['y']))
    expect(left(tab)).toMatchObject([
      { address: TEXT, mine: 'Van mij', stored: 'Van Noor', why: CHANGED },
      { address: CHOICE, mine: 'ja', stored: 'nee' },
      { address: '4.1.1.1', mine: 'y', stored: 'x' },
    ])
    expect(tab.persistence.saveStatus.value).toEqual({ state: 'unsaved' })
    expect(tab.valueOf(TEXT)).toBe('Van Noor')
  })

  it('is one text when two people make the question show at the same moment', async () => {
    serve(iamaState())
    const [mine, theirs] = [await openTab(), await openTab(NOOR)]
    server.holdsBack = true
    for (const tab of [mine, theirs]) {
      tab.set(CHOICE, 'ja')
      writes(tab).putBack(TEXT, back('Mijn tekst'))
    }
    expect(mine.persistence.saveStatus.value).toEqual({ state: 'saving' })
    expect(mine.persistence.sync.hasUnsavedChanges.value).toBe(true)
    while (server.carry()) await pass(1)
    server.holdsBack = false
    await pass(1_000)
    expect([mine, theirs].map((tab) => tab.valueOf(TEXT))).toEqual(['Mijn tekst', 'Mijn tekst'])
    expect(stored()[TEXT].value).toBe('Mijn tekst')
    expect(asked('fill')).toBe(2)
    expect(mine.persistence.saveStatus.value.state).toBe('saved')
    expect([...left(mine), ...left(theirs)]).toEqual([])
  })

  it('brings the row that it is in, when that went from another row', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }, { _index: 1 }], '5.1.1': [{ _index: 1, '5.1': 0 }, { _index: 2, '5.1': 1 }, { _index: 3, '5.1': 0 }] }))
    server.write((doc) => {
      removeInstance(doc, '5.1.1', 1)
      removeInstance(doc, '5.1.1', 2)
    })
    const tab = await openTab(SAM, DPIA)
    writes(tab).putBack('5.1.1[1]', back(null))
    expect(tab.doc().getMap('instances').has('5.1.1[1]')).toBe(true)
  })

  it('goes on the list when somebody else answers it first', async () => {
    serve(iamaState())
    const tab = await openTab()
    server.disconnect(SAM)
    server.answer(TEXT, 'Van Noor')
    tab.set(CHOICE, 'ja')
    writes(tab).putBack(TEXT, back('Mijn tekst'))
    await pass(1_000)
    expect(tab.valueOf(TEXT)).toBe('Van Noor')
    expect(left(tab)).toMatchObject([{ mine: 'Mijn tekst', stored: 'Van Noor', why: CHANGED }])
  })

  it('is written here at once without a connection, and when its removal is not stored yet', async () => {
    serve(iamaState({ [TEXT]: answer('Mijn tekst') }))
    const tab = await openTab()
    server.disconnect(SAM)
    const { putBack } = writes(tab)
    tab.answerStore.removeAnswer(TEXT)
    putBack(TEXT, back('Mijn tekst'))
    expect(tab.valueOf(TEXT)).toBe('Mijn tekst')
    await pass(1_000)

    server.tab(SAM).isOnline = false
    tab.set(CHOICE, 'ja')
    await pass(1_000)
    tab.set(CHOICE, 'nee')
    putBack(OTHER, back('Nog een'))
    expect(tab.valueOf(OTHER)).toBe('Nog een')
    server.tab(SAM).isOnline = true
    await pass(20_000)
    expect(stored()).toMatchObject({ [TEXT]: { value: 'Mijn tekst' }, [OTHER]: { value: 'Nog een' } })
    expect(asked('fill')).toBe(0)
  })

  it('is written here when the server does not answer, and only for who made the question show', async () => {
    serve(iamaState())
    const tab = await openTab()
    const { putBack } = writes(tab)
    server.problem = { status: 'busy', afterMs: 1, kind: 'fill' }
    putBack(OTHER, back('Door een ander'))
    // The form asks for this as long as there is no answer.
    writes(tab).prefill(OTHER, 'Een begin')
    tab.set(CHOICE, 'ja')
    putBack(TEXT, back('Mijn tekst'))
    await pass(1_000)
    expect(tab.valueOf(TEXT)).toBe('Mijn tekst')
    expect(tab.valueOf(OTHER)).toBeUndefined()
    expect(tab.persistence.saveStatus.value).toEqual({ state: 'saving' })
    server.problem = null
    await pass(15_000)
    expect(tab.valueOf(OTHER)).toBe('Door een ander')
  })
})

describe('an answer that a colleague hides', () => {
  it('leaves what this form typed and is not stored on the list, and the rest where it is', async () => {
    serve(iamaState({ [TEXT]: answer('Van Noor'), [OTHER]: answer('Ook van Noor') }))
    const tab = await openTab()
    tab.set(CHOICE, 'ja')
    tab.set(TEXT, 'Van Noor en Sam')
    const { onHidden } = writes(tab)
    onHidden(TEXT, CHOICE)
    onHidden(OTHER, CHOICE)
    onHidden(CHOICE, TEXT)
    expect(tab.valueOf(TEXT)).toBe('Van Noor')
    expect(tab.valueOf(OTHER)).toBe('Ook van Noor')
    expect(left(tab)).toMatchObject([
      { address: TEXT, mine: ' en Sam', why: expect.stringContaining('Een ander antwoord verbergt deze vraag nu.') },
    ])

    tab.set(THIRD, 'Alles van mij')
    onHidden(THIRD, CHOICE)
    expect(tab.valueOf(THIRD)).toBeUndefined()
    expect(tab.doc().getMap('answers').has(THIRD)).toBe(false)
    expect(left(tab)).toHaveLength(2)
  })
})

describe('a question that a colleague hides under somebody who types in it', () => {
  const [ASKED, REASON] = ['15.1.1', '15.1.2']
  const WHY = expect.stringContaining('Een ander antwoord verbergt deze vraag nu.')

  async function openBoth() {
    serve(dpiaState({ [ASKED]: answer('true'), [REASON]: answer('Zo.') }))
    const [noor, sam] = [await openTab(NOOR, DPIA), await openTab(SAM, DPIA)]
    const { editor } = sam.edit(REASON)
    editor.type(' En dit typte Sam')
    await pass(2_000)
    return { noor, sam, editor }
  }

  /** As the form of Noor does it: the choice and the text go together. */
  function hide(noor: DocumentTab) {
    noor.set(ASKED, 'false')
    noor.answerStore.removeAnswer(REASON)
  }

  it('leaves all that was typed on the list, until the text is back in the form', async () => {
    const { noor, sam } = await openBoth()
    hide(noor)
    await pass(2_000)
    expect(sam.valueOf(REASON)).toBeUndefined()
    expect(left(sam)).toMatchObject([{ address: REASON, mine: ' En dit typte Sam', why: WHY }])

    noor.set(ASKED, 'true')
    await pass(2_000)
    expect(left(sam)).toHaveLength(1)
    const { isShown } = useLeftAnswers()
    isShown.value = true
    noor.set(REASON, 'Zo. En dit typte Sam')
    await pass(2_000)
    expect(left(sam)).toHaveLength(1)
    isShown.value = false
    noor.set('1.1', 'Een ander antwoord')
    await pass(2_000)
    expect(left(sam)).toEqual([])
  })

  it('does that too when the last letters come after it', async () => {
    const { noor, sam, editor } = await openBoth()
    server.tab(SAM).isOnline = false
    server.disconnect(SAM)
    hide(noor)
    await pass(2_000)
    editor.type('p')
    server.tab(SAM).isOnline = true
    server.connect(SAM)
    await pass(20_000)
    expect(left(sam)).toMatchObject([{ address: REASON, mine: ' En dit typte Samp', why: WHY }])
    expect(stored()[REASON]).toBeUndefined()
  })

  it('leaves nothing for a text that a colleague takes out while the question stays', async () => {
    const { noor, sam } = await openBoth()
    noor.answerStore.removeAnswer(REASON)
    await pass(2_000)
    expect(sam.valueOf(REASON)).toBeUndefined()
    expect(left(sam)).toEqual([])
  })

  it('keeps words from two places apart, and an item that is only a letter until the whole text is back', async () => {
    const { noor, sam, editor } = await openBoth()
    editor.type('O. ', 0)
    await pass(2_000)
    hide(noor)
    await pass(2_000)
    expect(left(sam)).toMatchObject([{ mine: 'O. \n En dit typte Sam' }])
    noor.set(ASKED, 'true')
    noor.set(REASON, 'O. Zo.')
    await pass(2_000)
    expect(left(sam)).toHaveLength(1)
    noor.set(REASON, 'O. Zo. En dit typte Sam')
    await pass(2_000)
    expect(left(sam)).toEqual([])
  })

  it.each([
    ['nothing', '', []],
    ['only what they typed after that', ' Ja.', [{ address: REASON, mine: ' Ja.' }]],
  ])('leaves %s with somebody who only brought the text back', async (_what, more, expected) => {
    const { noor, sam } = await openBoth()
    const text = noor.valueOf(REASON)
    server.tab(NOOR).isOnline = false
    server.disconnect(NOOR)
    hide(noor)
    await pass(5_000)
    noor.set(ASKED, 'true')
    writes(noor).putBack(REASON, answer(text))
    const { editor } = noor.edit(REASON)
    if (more) editor.type(more)
    server.tab(NOOR).isOnline = true
    server.connect(NOOR)
    await pass(20_000)
    expect(stored()[REASON].value).toBe(text + more)
    server.disconnect(NOOR)
    writes(noor).onHidden(REASON, ASKED)
    expect(left(noor)).toMatchObject(expected)
    expect(noor.valueOf(REASON)).toBe(text)
    server.connect(NOOR)
    hide(sam)
    await pass(2_000)
    expect(left(noor)).toHaveLength(expected.length)
  })

  it('leaves no empty answer behind when everything in it was typed after that', async () => {
    const { noor } = await openBoth()
    server.tab(NOOR).isOnline = false
    hide(noor)
    await pass(5_000)
    noor.set(ASKED, 'true')
    writes(noor).putBack(REASON, answer('Terug.'))
    const { editor } = noor.edit(REASON)
    editor.type('Nieuw', 0, 6)
    writes(noor).onHidden(REASON, ASKED)
    expect(left(noor)).toMatchObject([{ mine: 'Nieuw' }])
    expect(noor.valueOf(REASON)).toBeUndefined()
  })

  it('puts no words of a colleague on the list with a text that was put together', async () => {
    const { noor, sam, editor } = await openBoth()
    server.tab(SAM).isOnline = false
    server.disconnect(SAM)
    editor.type('.')
    await pass(1_000)
    server.rebuild(dpiaState({ [ASKED]: answer('true'), [REASON]: answer('Zo is dat. En dit typte Sam') }))
    server.tab(SAM).isOnline = true
    server.connect(SAM)
    await pass(20_000)
    expect([...sam.persistence.toCheck.value]).toEqual([REASON])
    server.disconnect(SAM)
    server.tab(SAM).isOnline = false
    hide(noor)
    editor.type('!')
    await pass(2_000)
    server.tab(SAM).isOnline = true
    server.connect(SAM)
    await pass(20_000)
    expect(left(sam)).toMatchObject([{ address: REASON, mine: '!', why: WHY }])
  })
})
