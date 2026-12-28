import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRaw } from 'vue'
import { encodeStateAsUpdate } from 'yjs'
import { FormType, hasInstanceMapping, taskIsOfTaskType } from '@overheid-assessment/core'
import { addInstance, rawText, readAnswer, removeAnswer, removeInstance, setText, setValue, stateFromDoc } from '@overheid-assessment/sync'
import { versionHash } from '../../../boekhouding-backend/src/utils/versionHash'
import { assessments } from '../../src/api'
import { DocumentServer } from '../helpers/documentServer'
import { closeTabs, openTab as open, stopTheClock } from '../helpers/documentTab'
import { answer, dpiaState, iamaState, preScanState, storesOf } from '../helpers/editorTab'

const network = vi.hoisted(() => ({ server: null as unknown as DocumentServer }))
vi.mock('../../src/documents/transport', async (original) => ({
  ...(await original<object>()),
  createTransport: (id: string) => network.server.transport(id),
}))

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const { DPIA, IAMA, PRE_SCAN } = FormType

let server: DocumentServer
const serve = (state: object) => { network.server = server = new DocumentServer(state) }
const openTab = (form: FormType, id = 'a1:sam') => open(server, id, form, () => pass(1))
const stored = () => stateFromDoc(server.doc).answers as Record<string, any>
/** The answers that somebody who loads the assessment now gets in the form. */
const loaded = (form: FormType) => {
  const stores = storesOf(form)
  stores.fill(JSON.parse(JSON.stringify(server.state)))
  return stores.answerStore.answers[form]
}
const markers = () => [...server.doc.getMap('instances').keys()].sort()

beforeEach(() => {
  stopTheClock()
  sessionStorage.clear()
})

afterEach(() => {
  closeTabs()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('what the form does', () => {
  const FORMS = [
    { form: PRE_SCAN, state: preScanState() },
    { form: DPIA, state: dpiaState() },
    { form: IAMA, state: iamaState() },
  ]

  it.each(FORMS)('gets every answer of a $form to where the server has it', async ({ form, state }) => {
    serve(state)
    const tab = await openTab(form)
    const tasks = tab.taskStore.flatTasks[form]
    const questions = Object.values(tab.taskStore.taskInstances[form]).filter(({ taskId }) => !taskIsOfTaskType(tasks[taskId], 'task_group'))
    for (const { id } of questions) tab.set(id, `bij ${id}`)
    await pass(5_000)

    expect(server.refusals).toEqual([])
    expect(tab.persistence.status.value.saved).toBe(true)
    const answers = loaded(form)
    for (const { id } of questions) expect(answers[id]?.value).toBe(`bij ${id}`)
  })

  it('writes only what is different, and an open answer as a text', async () => {
    serve(iamaState({ '1.1.1': answer('Een antwoord') }))
    const [mine, theirs] = [await openTab(IAMA), await openTab(IAMA, 'a1:noor')]
    server.holdsBack = true
    mine.set('1.1.1', 'Een goed antwoord')
    theirs.set('1.1.1', 'Een antwoord van twee')
    server.holdsBack = false
    while (server.carry());
    await pass(5_000)
    // Without a live connection a form hears of it when it asks.
    await mine.persistence.sync.handleRemoteChange({} as any)
    await pass(10)
    expect(stored()['1.1.1'].value).toBe('Een goed antwoord van twee')
    expect(mine.valueOf('1.1.1')).toBe('Een goed antwoord van twee')
    expect(theirs.valueOf('1.1.1')).toBe('Een goed antwoord van twee')
  })

  it('leaves out what cannot be saved, in the form too', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    tab.set('1.1.1', 'nul\0nul')
    expect(tab.valueOf('1.1.1')).toBe('nulnul')
    await pass(10)
    expect(server.refusals).toEqual([])
    expect(stored()['1.1.1'].value).toBe('nulnul')
  })

  it('writes nothing for a question that is not in the form', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    tab.set('99.1', 'x')
    await pass(10)
    expect(tab.valueOf('99.1')).toBeUndefined()
    expect(server.requests).not.toContain('write')
  })

  it('takes an answer away, and a chapter that is completed or no longer is', async () => {
    serve(iamaState({ '1.1.1': answer('x'), '1.3.1': answer('ja') }))
    const tab = await openTab(IAMA)
    tab.answerStore.removeAnswer('1.1.1')
    tab.taskStore.toggleCompleteForTaskId('2')
    tab.taskStore.toggleCompleteForTaskId('3')
    await pass(10)
    expect(stored()['1.1.1']).toBeUndefined()
    expect(server.state.metadata.completedTasks).toEqual(['2', '3'])
    tab.taskStore.toggleCompleteForTaskId('2')
    await pass(5_000)
    expect(server.state.metadata.completedTasks).toEqual(['3'])
  })

  it('writes an image, and not once more when it is the same', async () => {
    serve(dpiaState())
    const tab = await openTab(DPIA)
    const { id } = Object.values(tab.taskStore.taskInstances[DPIA]).find(({ taskId }) => taskIsOfTaskType(tab.taskStore.flatTasks[DPIA][taskId], 'image'))!
    const image = { data: 'data:image/png;base64,AA', title: 'Schema' }
    tab.set(id, image)
    await pass(10)
    expect(loaded(DPIA)[id].value).toEqual(image)
    const { seq } = server
    tab.set(id, { ...image })
    await pass(5_000)
    expect(server.seq).toBe(seq)
    tab.set(id, { ...image, title: 'Overzicht' })
    await pass(5_000)
    expect(loaded(DPIA)[id].value).toEqual({ ...image, title: 'Overzicht' })
  })

  it('writes a list of choices', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    const [first, second] = tab.taskStore.flatTasks[IAMA]['4.1.1.1'].options!.map(({ value }) => value as string)
    tab.set('4.1.1.1', [first])
    tab.set('4.1.1.1', [first, second])
    await pass(5_000)
    expect(stored()['4.1.1.1'].value).toEqual([first, second])
  })

  it('takes no part in what another page does with the stores', async () => {
    serve(iamaState({ '1.1.1': answer('Blijft') }))
    const tab = await openTab(IAMA)
    server.connect(tab.id)
    tab.removeRow('1.actiepunten.tekst[0]')
    // A page that shows an old version, or another assessment, fills the stores as a whole.
    tab.taskStore.init(tab.taskStore.flatTasks[IAMA] && Object.values(tab.taskStore.flatTasks[IAMA]) as any, true)
    tab.answerStore.answers[IAMA] = {}
    tab.answerStore.setAnswer('1.1.1', 'Van een andere pagina')
    await pass(5_000)
    server.answer('1.1.1', 'Van Noor')
    await pass(5_000)
    server.rebuild()
    await pass(5_000)
    expect(rawText(tab.doc(), '1.1.1')).toBe('Van Noor')
    expect(tab.valueOf('1.1.1')).toBe('Van een andere pagina')
    expect(stored()['1.1.1'].value).toBe('Van Noor')
    expect(server.requests).not.toContain('write')
  })
})

describe('rows of the form', () => {
  it('follow the rows that somebody adds and removes', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }] }))
    const tab = await openTab(DPIA)
    const added = tab.addRow('3.1', '3')
    await pass(10)
    const index = await added
    await pass(5_000)
    expect(tab.rowsOf('3.1')).toEqual(['3.1[0]', `3.1[${index}]`])
    expect(markers()).toEqual(expect.arrayContaining([`3.1[${index}]`, `6.1[${index}]`, `6.1.1[${index}]`]))

    tab.removeRow(`3.1[${index}]`)
    await pass(5_000)
    expect(markers().filter((marker) => marker.endsWith(`[${index}]`))).toEqual([])
    expect(server.refusals).toEqual([])
    expect(tab.shown()).toEqual(tab.loaded())
  })

  it('that did not come from the document do not go into it, and go', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }] }))
    const tab = await openTab(DPIA)
    tab.taskStore.addRepeatableTaskInstance('3.1', '3', 9)
    tab.set('3.1.1[9]', 'Te vroeg')
    await pass(5_000)
    expect(tab.rowsOf('3.1')).toEqual(['3.1[0]'])
    expect(tab.valueOf('3.1.1[9]')).toBeUndefined()
    expect(server.requests).not.toContain('write')
  })

  it('are stored with the first one as soon as there is another, so that their order stays', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }] }))
    const tab = await openTab(DPIA)
    tab.set('3.1.1[0]', 'B')
    await pass(5_000)
    expect(markers()).toEqual(['3.1[0]'])

    const added = tab.addRow('3.1', '3')
    await pass(5_000)
    const index = await added
    // Of a row that nobody asks for, only the form knows that it is there.
    expect(markers()).toEqual(expect.arrayContaining(['6.1.1[0]', `6.1.1[${index}]`]))
    expect(tab.loaded().rows).toEqual(tab.shown().rows)
    expect(Object.keys(tab.loaded().rows)).toEqual(Object.keys(tab.shown().rows))
  })

  it('stay for as long as an answer is in them', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] }))
    const tab = await openTab(DPIA)
    tab.taskStore.removeRepeatableTaskInstance('3.1[1]')
    await pass(10)
    expect(tab.rowsOf('3.1')).toEqual(['3.1[0]', '3.1[1]'])
    expect(stored()['3.1']).toHaveLength(2)
  })

  it('start with one that the server gives a number, where the number of the row around it is taken', async () => {
    serve(dpiaState({
      '3.1': [{ _index: 0 }, { _index: 4 }],
      '6.1.1': [{ _index: 0 }, { _index: 4, '6.1.1.1': answer('x'), '6.1': 0 }],
    }))
    const [mine, theirs] = [await openTab(DPIA), await openTab(DPIA, 'a1:noor')]
    server.connect(mine.id)
    server.connect(theirs.id)
    await pass(5_000)
    const added = mine.rowsOf('6.1.1').filter((id) => mine.taskStore.getInstanceById(id)?.parentInstanceId === '6.1[4]')
    expect(added).toHaveLength(1)
    expect(theirs.rowsOf('6.1.1')).toEqual(mine.rowsOf('6.1.1'))
    expect(server.requests.filter((kind) => kind === 'row').length).toBeGreaterThan(0)
  })

  it('that went from another row are in the document before an editor types in them', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }, { _index: 1 }], '5.1': [{ _index: 0 }, { _index: 1 }], '5.1.1': [{ _index: 1, '5.1': 0 }, { _index: 2, '5.1': 1 }, { _index: 3, '5.1': 0 }] }))
    server.write((doc) => {
      removeInstance(doc, '5.1.1', 1)
      removeInstance(doc, '5.1.1', 2)
    })
    const tab = await openTab(DPIA)
    const { editor } = tab.edit('5.1.1[1]')
    editor.type('')
    await pass(5_000)
    expect(markers()).not.toContain('5.1.1[1]')
    editor.type('E')
    await pass(5_000)
    expect(markers()).toContain('5.1.1[1]')
    expect(stored()['5.1'].find(({ _index }: { _index: number }) => _index === 1)['5.1.1'].value).toBe('E')
  })

  describe.each([0, 1])('that went from another row and are the first of the one with their number (%i)', (index) => {
    const other = 1 - index
    const purposes = {
      '5.1': [{ _index: 0 }, { _index: 1 }],
      '5.1.1': [{ _index: index, '5.1': other }, { _index: 2, '5.1': index }, { _index: 3, '5.1': other }],
    }
    const processing = {
      '6.1': [{ _index: 0 }, { _index: 1 }],
      '6.1.1': [{ _index: index, '6.1': other }, { _index: 2, '6.1': index }, { _index: 3, '6.1': other }],
    }

    it.each([
      { question: `5.1.1[${index}]`, row: `5.1.1[${index}]`, state: purposes },
      { question: `7.1.1[${index}]`, row: `6.1.1[${index}]`, state: processing },
    ])('are in the document only just before $question is filled in, whoever removed them', async ({ question, row, state }) => {
      const [group] = row.split('[')
      for (const isMine of [true, false]) {
        serve(dpiaState({ '3.1': [{ _index: 0 }, { _index: 1 }], ...state }))
        vi.spyOn(assessments, 'closeVersion').mockImplementation(async (_id, content) => {
          const stateMatches = versionHash(content) === server.hash
          return { version: stateMatches ? 1 : null, contentHash: server.hash, currentVersion: server.revision, stateMatches }
        })
        const tab = await openTab(DPIA, `a1:sam:${isMine}`)
        server.connect(tab.id)
        await pass(5_000)
        if (isMine) {
          tab.removeRow(row)
          tab.removeRow(`${group}[2]`)
        } else {
          server.write((doc) => {
            removeInstance(doc, group, index)
            removeInstance(doc, group, 2)
          })
        }
        await pass(5_000)
        expect(tab.rowsOf(group)).toContain(row)
        const exported = tab.persistence.sync.versionForExport(new AbortController().signal, () => {})
        await pass(5_000)
        expect(await exported).toMatchObject({ stamp: { version: 1 } })
        expect(markers()).not.toContain(row)
        // What follows the row waits with it.
        if (row !== question) expect(markers()).not.toContain(`7.1[${index}]`)

        tab.set(question, 'Een antwoord')
        expect(tab.doc().getMap('instances').has(row)).toBe(true)
        await pass(5_000)
        expect(markers()).toContain(row)
        expect(loaded(DPIA)[question].value).toBe('Een antwoord')
        expect(versionHash(tab.state())).toBe(server.hash)
        expect(server.refusals).toEqual([])
      }
    })
  })

  it('go with the only answer they are there for', async () => {
    serve(iamaState({ '1.actiepunten.tekst': [{ _index: 0 }], '1.actiepunten.tekst[2]': answer('Een actie') }))
    const tab = await openTab(IAMA)
    expect(tab.rowsOf('1.actiepunten.tekst')).toContain('1.actiepunten.tekst[2]')
    tab.answerStore.removeAnswer('1.actiepunten.tekst[2]')
    await pass(1)
    expect(tab.rowsOf('1.actiepunten.tekst')).toEqual(['1.actiepunten.tekst[0]'])
  })

  it('take the answer of a question that is a row itself out of the row around it', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }], '5.1': [{ _index: 0, '5.1.1': answer('Een doel') }] }))
    const tab = await openTab(DPIA)
    const added = tab.addRow('5.1.1', '5.1[0]')
    await pass(10)
    const row = `5.1.1[${await added}]`
    tab.set(row, 'Nog een doel')
    await pass(5_000)
    expect(readAnswer(server.doc, `5.1[${await added}]/5.1.1`)).toEqual({ kind: 'text', value: 'Nog een doel' })
    // Its number is that of no row around it, so it names that one.
    expect(readAnswer(server.doc, `${row}/5.1`)).toEqual({ kind: 'raw', raw: 0 })

    tab.removeRow(row)
    await pass(5_000)
    expect(markers()).not.toContain(row)
    expect(markers()).not.toContain(`5.1[${await added}]`)
    expect(tab.shown()).toEqual(tab.loaded())
  })
})

describe('what a colleague does', () => {
  it('shows in what it is about, and touches nothing else', async () => {
    serve(iamaState({ '1.1.1': answer('A'), '1.1.2': answer('B') }))
    const [mine, theirs] = [await openTab(IAMA), await openTab(IAMA, 'a1:noor')]
    server.connect(mine.id)
    server.connect(theirs.id)
    const [other, rows] = [mine.answers()['1.1.2'], { ...mine.taskStore.taskInstances[IAMA] }]
    theirs.set('1.1.1', 'A van Noor')
    theirs.taskStore.toggleCompleteForTaskId('2')
    await pass(10)
    expect(mine.valueOf('1.1.1')).toBe('A van Noor')
    expect(mine.taskStore.completedRootTaskIds[IAMA]).toEqual(new Set(['2']))
    expect(mine.answers()['1.1.2']).toBe(other)
    expect(mine.taskStore.taskInstances[IAMA]).toEqual(rows)
  })

  it('shows as rows that come and go', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] }))
    const tab = await openTab(DPIA)
    const kept = tab.taskStore.getInstanceById('3.1[0]')
    server.write((doc) => {
      removeAnswer(doc, '3.1[1]/3.1.1')
      removeInstance(doc, '3.1', 1)
    })
    server.connect(tab.id)
    server.answer('3.1[0]/3.1.1', 'A van Noor', false)
    await pass(5_000)
    expect(tab.rowsOf('3.1')).toEqual(['3.1[0]'])
    expect(tab.rowsOf('6.1')).toEqual(['6.1[0]'])
    expect(tab.valueOf('3.1.1[0]')).toBe('A van Noor')
    expect(tab.taskStore.getInstanceById('3.1[0]')).toBe(kept)
  })

  it('shows whole when an earlier version comes back with its answers at other places', async () => {
    serve(dpiaState({ '2.1': [{ _index: 0, '2.1.1': answer('Iets anders'), '2.1.2': answer('Klanten') }, { _index: 1, '2.1.1': answer('Weg') }] }))
    const tab = await openTab(DPIA)
    server.connect(tab.id)
    server.write((doc) => {
      removeInstance(doc, '2.1', 1)
      for (const [address, value] of [['2.1.1', 'Naam'], ['2.1.2', 'Medewerkers']]) {
        removeAnswer(doc, `2.1[0]/${address}`)
        setValue(doc, `${address}[0]`, value)
      }
    })
    await pass(5_000)
    expect([tab.valueOf('2.1.1[0]'), tab.valueOf('2.1.2[0]')]).toEqual(['Naam', 'Medewerkers'])
    expect(tab.rowsOf('2.1')).toEqual(['2.1[0]'])
    expect(tab.shown()).toEqual(tab.loaded())
  })

  it('shows for the rest when something is wrong with one answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    serve(dpiaState({ '2.1': [{ _index: 0, '2.1.1': answer('Naam') }] }))
    const tab = await openTab(DPIA)
    server.connect(tab.id)
    Object.defineProperty(toRaw(tab.answers()), '1.1', { configurable: true, enumerable: true, get: () => undefined, set() { throw new Error('broken') } })
    server.write((doc) => {
      setText(doc, '1.1', 'Een voorstel')
      setText(doc, '1.2', 'Een aanleiding')
      addInstance(doc, '2.1', 1)
    })
    await pass(10)
    delete toRaw(tab.answers())['1.1']
    expect(tab.valueOf('1.2')).toBe('Een aanleiding')
    expect(tab.rowsOf('2.1')).toEqual(['2.1[0]', '2.1[1]'])
    expect(console.error).toHaveBeenCalledOnce()
  })

  it('shows after the document was built anew', async () => {
    serve(iamaState({ '1.1.1': answer('A'), '1.1.2': answer('B') }))
    const tab = await openTab(IAMA)
    server.connect(tab.id)
    server.rebuild(iamaState({ '1.1.1': answer('Teruggezet') }))
    await pass(5_000)
    expect(tab.valueOf('1.1.1')).toBe('Teruggezet')
    expect(tab.valueOf('1.1.2')).toBeUndefined()
    expect(server.requests).not.toContain('write')
  })

  it('has the form walked through as often for one answer as for many, and not at all for a row that goes', async () => {
    serve(dpiaState({ '0': answer('A'), '3.1': [{ _index: 0, '3.1.1': answer('B') }] }))
    const tab = await openTab(DPIA)
    server.connect(tab.id)
    const walked = vi.fn()
    const countWalks = (held: object) => Object.defineProperty(toRaw(held), 'walked', { enumerable: true, get: walked })
    const walksFor = async (rows: number[]) => {
      walked.mockClear()
      server.write((doc) => { for (const index of rows) setValue(doc, `3.1[${index}]/3.1.1`, 'C') })
      await pass(1_000)
      expect(tab.valueOf(`3.1.1[${rows.at(-1)}]`)).toBe('C')
      return walked.mock.calls.length
    }
    countWalks(tab.answers()['0'])
    const forOne = await walksFor([1])
    expect(await walksFor([2, 3, 4, 5, 6, 7])).toBe(forOne)

    countWalks(tab.taskStore.getInstanceById('3.1[0]')!)
    walked.mockClear()
    tab.taskStore.removeRepeatableTaskInstance('3.1[7]')
    expect(walked).not.toHaveBeenCalled()
  })

  it('does not come back when this form adds to it', async () => {
    serve(iamaState({ '1.1.1': answer('A') }))
    const tab = await openTab(IAMA)
    server.connect(tab.id)
    server.write((doc) => removeAnswer(doc, '1.1.1'))
    await pass(1_000)
    expect(tab.valueOf('1.1.1')).toBeUndefined()
    tab.set('1.1.2', 'B')
    await pass(1_000)
    expect(stored()['1.1.1']).toBeUndefined()
  })
})

describe('an answer in a row that goes without it', () => {
  it.each([
    { form: DPIA, state: dpiaState({ '16.1': [{ _index: 0 }, { _index: 1, '16.1.1': answer('Een risico') }, { _index: 2 }] }), row: '16.1[1]', question: '16.1.1[1]' },
    {
      form: IAMA,
      state: iamaState({ '1.actiepunten.tekst': [{ _index: 0 }, { _index: 2 }], '1.actiepunten.tekst[2]': answer('Een actie') }),
      row: '1.actiepunten.tekst[2]', question: '1.actiepunten.tekst[2]',
    },
  ])('is out of the $form with its row, and back when the server leaves it there', async ({ form, state, row, question }) => {
    serve(state)
    const tab = await openTab(form)
    server.connect(tab.id)
    const { editor } = tab.edit(question)
    const text = editor.value
    server.write((doc) => { doc.getMap('instances').delete(row) })
    await pass(1_000)
    expect(tab.taskStore.getInstanceById(row)).toBeNull()
    expect(tab.valueOf(question)).toBeUndefined()

    editor.type(' erbij')
    tab.set(question, 'Iets anders')
    await pass(1_000)
    expect(tab.valueOf(question)).toBeUndefined()
    expect(tab.left().map(({ mine }) => mine)).toEqual([`${text} erbij`, 'Iets anders'])
    expect(server.requests).not.toContain('write')

    await pass(10_000)
    server.write((doc) => setValue(doc, '1.1.2', 'Later'))
    await pass(1_000)
    expect(tab.valueOf(question)).toBe(text)
    expect(editor.value).toBe(text)
    expect(tab.shown()).toEqual(tab.loaded())
  })
})

describe('an answer that changes', () => {
  it('is told when somebody else did it, and not when this form or its editor did', async () => {
    serve(iamaState({ '1.1.1': answer('A') }))
    const [mine, theirs] = [await openTab(IAMA), await openTab(IAMA, 'a1:noor')]
    server.connect(mine.id)
    server.connect(theirs.id)
    mine.set('1.3.1', 'ja')
    mine.edit('1.1.1').editor.type(' van Sam')
    await pass(1_000)
    expect(mine.onOtherAnswer).not.toHaveBeenCalled()
    expect(theirs.onOtherAnswer.mock.calls).toEqual([['1.3.1'], ['1.1.1']])

    theirs.set('1.3.1', 'nee')
    await pass(1_000)
    expect(mine.onOtherAnswer.mock.calls).toEqual([['1.3.1']])
  })

  it('is not told for a question that the form does not have, or in a row that is new', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }] }))
    const tab = await openTab(DPIA)
    server.connect(tab.id)
    server.write((doc) => {
      setText(doc, '99.1', 'Van een andere vragenlijst')
      addInstance(doc, '3.1', 1)
      setValue(doc, '3.1[1]/3.1.1', 'B')
    })
    await pass(1_000)
    expect(tab.valueOf('3.1.1[1]')).toBe('B')
    expect(tab.onOtherAnswer).not.toHaveBeenCalled()
  })

  it('is not told when it goes away', async () => {
    serve(iamaState({ '1.1.1': answer('A') }))
    const tab = await openTab(IAMA)
    server.connect(tab.id)
    server.write((doc) => removeAnswer(doc, '1.1.1'))
    await pass(1_000)
    expect(tab.valueOf('1.1.1')).toBeUndefined()
    expect(tab.onOtherAnswer).not.toHaveBeenCalled()
  })
})

describe('a text that an editor writes in the document itself', () => {
  it('shows in the stores, and what the form writes there does not go over it', async () => {
    serve(iamaState({ '1.1.1': answer('Hallo') }))
    const tab = await openTab(IAMA)
    const { editor } = tab.edit('1.1.1')
    expect(editor.value).toBe('Hallo')
    editor.type(' Sam')
    expect(tab.valueOf('1.1.1')).toBe('Hallo Sam')

    tab.set('1.1.1', 'Hallo')
    expect(tab.valueOf('1.1.1')).toBe('Hallo Sam')
    await pass(10)
    expect(stored()['1.1.1'].value).toBe('Hallo Sam')
  })

  it('goes when the form takes the answer away', async () => {
    serve(iamaState({ '1.1.1': answer('Hallo') }))
    const tab = await openTab(IAMA)
    const { editor } = tab.edit('1.1.1')
    tab.answerStore.removeAnswer('1.1.1')
    await pass(10)
    expect(editor.value).toBe('')
    expect(stored()['1.1.1']).toBeUndefined()
  })

  it('is of the form again when the last editor lets go of it', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    const [first, second] = [tab.edit('1.1.1'), tab.edit('1.1.1')]
    first.release()
    tab.set('1.1.1', 'Via de stores')
    expect(tab.valueOf('1.1.1')).toBeUndefined()
    second.release()
    tab.set('1.1.1', 'Via de stores')
    expect(tab.valueOf('1.1.1')).toBe('Via de stores')
  })

  it('takes nothing that cannot be saved, and the editor shows that', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    const { editor } = tab.edit('1.1.1')
    editor.type('nul\0nul')
    expect(editor.value).toBe('nulnul')
    expect(tab.valueOf('1.1.1')).toBe('nulnul')
  })

  it('gets nothing more once the form is gone', async () => {
    serve(iamaState())
    const tab = await openTab(IAMA)
    const { editor, release } = tab.edit('1.1.1')
    tab.persistence.close()
    editor.type('Te laat')
    expect(rawText(tab.doc(), '1.1.1')).toBe('')
    release()
  })
})

describe('a document from an old state', () => {
  it('does not fit when it cannot be read', async () => {
    serve(iamaState())
    const { doc } = server
    doc.getMap('instances').set('geen rij', true)
    Object.assign(server, { stored: { ...(server as any).stored, state: encodeStateAsUpdate(doc) } })
    await expect(openTab(IAMA)).rejects.toThrow('unreadable')
  })

  it('has one place for an answer after somebody changed it, and shows the nearest until then', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }, { _index: 1, '3.1.1': answer('In de rij') }], '3.1.1[1]': answer('Los') }))
    const tab = await openTab(DPIA)
    expect(tab.valueOf('3.1.1[1]')).toBe('In de rij')
    tab.set('3.1.1[1]', 'Nieuw')
    await pass(10)
    expect(stored()).toMatchObject({ '3.1': [{ _index: 0 }, { _index: 1, '3.1.1': { value: 'Nieuw' } }] })
    expect(stored()['3.1.1[1]']).toBeUndefined()
    expect(tab.valueOf('3.1.1[1]')).toBe('Nieuw')
  })

  it.each([
    ['in two groups', { '3.1': [{ _index: 0 }, { _index: 1, '3.1.1': answer('A') }], '3.3': [{ _index: 0 }, { _index: 1, '3.1.1': answer('B') }] }],
    ['in a row and in the one around it', { '5.1': [{ _index: 0 }, { _index: 1, '5.1.1': answer('A') }], '5.1.1': [{ _index: 0 }, { _index: 1, '5.1.1': answer('B') }] }],
    ['under a value that has another name now', { '1.3.1': answer('<span class="aiv-definition">true</span>') }],
  ])('shows what a load of it shows, with an answer %s', async (_where, answers) => {
    serve(dpiaState(answers))
    const tab = await openTab(DPIA)
    expect(tab.shown()).toEqual(tab.loaded())
  })

  it('shows the answer in the row when that comes next to a loose one', async () => {
    serve(dpiaState({ '3.1.1[0]': answer('Los') }))
    const tab = await openTab(DPIA)
    expect(tab.valueOf('3.1.1[0]')).toBe('Los')
    server.connect(tab.id)
    server.answer('3.1[0]/3.1.1', 'In de rij', false)
    await pass(1_000)
    expect(tab.valueOf('3.1.1[0]')).toBe('In de rij')
    expect(tab.shown()).toEqual(tab.loaded())
  })

  /** An export brings the document to what a save of the form would store. */
  async function bringUpToDate(form: FormType) {
    const tab = await openTab(form)
    void tab.persistence.sync.versionForExport(new AbortController().signal, () => {})
    await pass(5_000)
    expect(server.refusals).toEqual([])
    expect(tab.contentOfStores()).toEqual(tab.contentOfDocument())
    return tab
  }

  it('gets the rows that follow others', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] }))
    const tab = await bringUpToDate(DPIA)
    const followers = Object.values(tab.taskStore.flatTasks[DPIA]).filter((task) => task.repeatable && hasInstanceMapping(task) && tab.rowsOf(task.id).includes(`${task.id}[1]`))
    expect(followers.length).toBeGreaterThan(0)
    expect(markers()).toEqual(expect.arrayContaining(followers.map(({ id }) => `${id}[1]`)))
  })

  it('gets the row that each one is in', async () => {
    serve(dpiaState({
      '3.1': [{ _index: 0 }],
      '6.1.1': [{ _index: 0, '6.1.1.1': answer('x'), '6.1': 9 }, { _index: 4, '6.1.1.1': answer('y'), '6.1': 9 }],
    }))
    await bringUpToDate(DPIA)
    expect(readAnswer(server.doc, '6.1.1[0]/6.1')).toBeUndefined()
    expect(readAnswer(server.doc, '6.1.1[4]/6.1')).toEqual({ kind: 'raw', raw: 0 })
  })

  it('keeps an answer in a row that no form shows', async () => {
    serve(dpiaState({ '3.1': [{ _index: 0 }], '5.1': [{ _index: 8, '5.1.1': answer('Een doel') }], '5.1.1': [{ _index: 8, '5.1': 0 }] }))
    await bringUpToDate(DPIA)
    expect(markers()).toContain('5.1[8]')
    expect(readAnswer(server.doc, '5.1[8]/5.1.1')).toEqual({ kind: 'text', value: 'Een doel' })
  })

  it('loses the rows that somebody else left behind', async () => {
    vi.spyOn(assessments, 'closeVersion').mockImplementation(async (_id, state) => {
      const stateMatches = versionHash(state) === server.hash
      return { version: stateMatches ? 3 : null, contentHash: server.hash, currentVersion: server.revision, stateMatches }
    })
    serve(dpiaState({ '3.1': [{ _index: 0 }] }))
    const tab = await openTab(DPIA)
    // Of a row that went before the ones that follow it came.
    server.write((doc) => {
      addInstance(doc, '6.1', 7)
      addInstance(doc, '6.1.1', 8)
      setValue(doc, '6.1.1[8]/6.1.1.1', [])
    })
    const exported = tab.persistence.sync.versionForExport(new AbortController().signal, () => {})
    await pass(5_000)
    expect(await exported).toEqual({ stamp: { version: 3, versionHash: server.hash } })
    expect(markers()).toEqual(['3.1[0]'])
    expect(stored()['6.1.1']).toBeUndefined()
  })

  it('gets the value of an option as it is now', async () => {
    serve(iamaState({ '2.1.1.1': answer('<span class="aiv-definition">zelflerend</span>') }))
    const tab = await bringUpToDate(IAMA)
    expect(tab.valueOf('2.1.1.1')).toBe('zelflerend')
    expect(stored()['2.1.1.1'].value).toBe('zelflerend')
  })
})

describe('emptying the form', () => {
  it('empties the document, and leaves what nobody can fill in there', async () => {
    serve({
      ...dpiaState({ '0': answer('Tekst'), '3.1': [{ _index: 0, '3.1.1': answer('A') }] }),
      _prescanAnswers: { '0.1': answer('Uit de pre-scan') },
    })
    const tab = await openTab(DPIA)
    tab.taskStore.toggleCompleteForTaskId('2')
    tab.persistence.clearSavedState()
    await pass(10)
    expect(stored()).toEqual({})
    expect(markers()).toEqual([])
    expect(server.state.metadata.completedTasks).toBeUndefined()
    expect(server.state._prescanAnswers).toMatchObject({ '0.1': { value: 'Uit de pre-scan' } })
    expect(tab.answers()).toEqual({})
  })
})
