import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import { removeAnswer, setText, stateFromDoc } from '@overheid-assessment/sync'
import { COMPOSITION_SETTLES_MS, carryOver } from '../../src/documents/bindEditor'
import { DocumentServer } from '../helpers/documentServer'
import { closeTabs, openTab as open, stopTheClock } from '../helpers/documentTab'
import { answer, dpiaState, iamaState } from '../helpers/editorTab'
import { FakeEditor } from '../helpers/fakeEditor'

const network = vi.hoisted(() => ({ server: null as unknown as DocumentServer }))
vi.mock('../../src/documents/transport', async (original) => ({
  ...(await original<object>()),
  createTransport: (id: string) => network.server.transport(id),
}))

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const TEXT = '1.1.1'

let server: DocumentServer
/** Two people with the same text open in an editor. */
async function twoEditors(text: string) {
  network.server = server = new DocumentServer(iamaState({ [TEXT]: answer(text) }))
  const tabs = []
  for (const id of ['a1:sam', 'a1:noor']) {
    tabs.push(await open(server, id, FormType.IAMA, () => pass(1)))
    server.connect(id)
  }
  const [mine, theirs] = tabs.map((tab) => ({ ...tab.edit(TEXT), text: () => tab.valueOf(TEXT) }))
  return { mine, theirs, tab: tabs[0] }
}

beforeEach(() => {
  stopTheClock()
  sessionStorage.clear()
})

afterEach(() => {
  closeTabs()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('an open text that stands where no editor looks for it', () => {
  // The server puts the answer of a first row in its place itself.
  const LOOSE = '16.1.1[1]'
  const PLACE = '16.1[1]/16.1.1'
  const rows = (second: object) => [{ _index: 0 }, { _index: 1, ...second }]
  const serve = (answers: object) => { network.server = server = new DocumentServer(dpiaState(answers)) }
  const openTab = () => open(server, 'a1:sam', FormType.DPIA, () => pass(1))

  it.each([
    ['under a loose key', { '16.1': rows({}), [LOOSE]: answer('Oude tekst') }],
    ['next to a row without it', { '16.1': rows({ '16.1.2': answer('Bron') }), [LOOSE]: answer('Oude tekst') }],
    ['in a row of another group', { '16.1': rows({}), '17.1': rows({ '16.1.1': answer('Oude tekst') }) }],
  ])('leaves the form to the ordinary save: %s', async (_where, answers) => {
    serve(answers)
    await expect(openTab()).rejects.toThrow('unreadable')
  })

  it('is no reason for that when it is empty, or when the row has a text', async () => {
    serve({ '16.1': rows({ '16.1.1': answer('In de rij') }), [LOOSE]: answer('Oude tekst'), '1.1': answer('') })
    expect((await openTab()).edit(LOOSE).editor.value).toBe('In de rij')
  })

  it.each([
    ['in a change', () => server.write((doc) => {
      removeAnswer(doc, PLACE)
      setText(doc, LOOSE, 'Teruggezet')
    })],
    ['in a document that was built anew', () => server.rebuild(dpiaState({ '16.1': rows({}), [LOOSE]: answer('Teruggezet') }))],
  ])('stops the form when it gets there %s, and nothing goes over it', async (_how, restore) => {
    serve({ '16.1': rows({ '16.1.1': answer('Later') }) })
    const tab = await openTab()
    server.connect(tab.id)
    const { editor } = tab.edit(LOOSE)
    expect(tab.persistence.isUnfit.value).toBe(false)
    restore()
    await pass(1_000)
    expect(tab.persistence.isUnfit.value).toBe(true)
    expect(tab.valueOf(LOOSE)).toBe('Later')
    editor.type('x')
    tab.set('1.1', 'Te laat')
    await pass(5_000)
    expect(stateFromDoc(server.doc).answers).toMatchObject({ [LOOSE]: { value: 'Teruggezet' } })
    expect(server.requests).not.toContain('write')
  })
})

describe('an editor', () => {
  it('shows what a colleague types, and gives them what is typed in it', async () => {
    const { mine, theirs } = await twoEditors('Hallo')
    mine.editor.type(' Sam')
    await pass(10)
    theirs.editor.type('O, ', 0)
    await pass(10)
    expect([mine.editor.value, theirs.editor.value]).toEqual(['O, Hallo Sam', 'O, Hallo Sam'])
  })

  it('shows the text before its first update too, and what comes in before that', async () => {
    const { theirs, tab } = await twoEditors('Hallo')
    const editor = new FakeEditor()
    editor.hasUpdated = false
    const { release } = tab.edit(TEXT, editor)
    expect(editor.value).toBe('Hallo')
    theirs.editor.type(' Noor')
    await pass(10)
    expect(editor.value).toBe('Hallo Noor')
    expect(editor.clearHistory).not.toHaveBeenCalled()
    release()
  })

  it('forgets the question it was at before', async () => {
    const { mine, tab } = await twoEditors('Hallo')
    mine.release()
    tab.edit('1.1.2', mine.editor)
    expect(mine.editor.value).toBe('')
    expect(mine.editor.clearHistory).toHaveBeenCalledTimes(2)
    mine.editor.type('Iets anders')
    expect(tab.valueOf('1.1.2')).toBe('Iets anders')
    expect(mine.text()).toBe('Hallo')
  })

  it('takes no value from the event of the browser itself', async () => {
    const { mine } = await twoEditors('Hallo')
    mine.editor.value = ''
    mine.editor.dispatchEvent(new Event('input'))
    expect(mine.text()).toBe('Hallo')
  })
})

describe('while somebody puts a letter together', () => {
  const start = (editor: FakeEditor) => editor.dispatchEvent(new Event('compositionstart'))
  const end = (editor: FakeEditor) => editor.dispatchEvent(new Event('compositionend'))

  it('what a colleague types waits, and what is typed here goes on', async () => {
    const { mine, theirs } = await twoEditors('Een caf')
    start(mine.editor)
    mine.editor.type('´')
    theirs.editor.type('Nog e', 0, 1)
    await pass(10)
    expect(mine.editor.value).toBe('Een caf´')
    expect(theirs.editor.value).toBe('Nog een caf´')

    mine.editor.type('é', 7, 8)
    end(mine.editor)
    await pass(COMPOSITION_SETTLES_MS - 1)
    expect(mine.editor.value).toBe('Een café')
    expect(theirs.editor.value).toBe('Nog een café')
    await pass(1)
    expect(mine.editor.value).toBe('Nog een café')
  })

  it('goes on waiting when the next letter starts at once, and stops with the editor', async () => {
    const { mine, theirs } = await twoEditors('a')
    start(mine.editor)
    end(mine.editor)
    await pass(COMPOSITION_SETTLES_MS - 1)
    start(mine.editor)
    theirs.editor.type('b')
    await pass(1_000)
    expect(mine.editor.value).toBe('a')

    end(mine.editor)
    mine.release()
    await pass(1_000)
    expect(mine.editor.value).toBe('a')
  })
})

describe('carrying what somebody typed over to a newer text', () => {
  it.each([
    ['before it', 'abc', 'abXc', '12abc', '12abXc'],
    ['after it', 'abc', 'aXbc', 'abc12', 'aXbc12'],
    ['at the same place', 'ab', 'aXb', 'a1b', 'aX1b'],
    ['around it', 'abcd', 'abXcd', 'ad', 'aXd'],
    ['in what was replaced', 'abcd', 'aXd', 'ab1cd', 'aXd'],
    ['nowhere', 'abc', 'abX', 'abc', 'abX'],
  ])('puts it in the right place when the change is %s', (_where, before, after, now, expected) => {
    expect(carryOver(before, after, now)).toBe(expected)
  })
})
