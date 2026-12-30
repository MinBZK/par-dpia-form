/**
 * @vitest-environment jsdom
 *
 * An export names the version it was made from. That is only true when the tab
 * holds what that version holds, so the real ApiPersistence runs here against
 * an in-memory server that reads, compares and hashes with the functions of
 * the backend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, watch } from 'vue'
import { FormType } from '@overheid-assessment/core'
import { versionHash } from '../../boekhouding-backend/src/utils/versionHash'

vi.mock('../src/api', () => import('./helpers/assessmentServer'))

import { ApiError, save, server, serverHolds, SessionExpiredError, type State } from './helpers/assessmentServer'
import { answer, closeEditors, colleagueIn, colleagueSaves, dpiaState, iamaState, openEditor, type EditorTab } from './helpers/editorTab'

// The rows a Markdown export shows, by the first answer of each: of the
// personal data of a DPIA, and of the action points of part 1 of an IAMA.
const rowsShown = (file: string) => [...file.matchAll(/^\| Persoonsgegeven \| (.*) \|$/gm)].map((row) => row[1])
const actionPointsShown = (file: string) => [...file.split('### Actiepunten Deel 1')[1].split('\n## ')[0]
  .matchAll(/^\| Actiepunt \| (.*) \|$/gm)].map((row) => row[1])

const ACTION_POINT = '1.actiepunten.tekst'
const oneProcessing = () => dpiaState({ '1.1': answer('Voorstel'), '3.1': [{ _index: 0, '3.1.1': answer('Verwerking een') }] })

// The stamp is that of the newest version, which was closed with what the
// server has now, and that is what this tab writes.
async function expectStamp(tab: EditorTab, exporting = tab.exportVersion()) {
  const result = await exporting
  expect(result).toEqual({ stamp: { version: server.version, versionHash: versionHash(tab.json()) } })
  expect(versionHash(server.closed.get(server.version))).toBe(versionHash(tab.json()))
  expect(versionHash(server.state)).toBe(versionHash(tab.json()))
}

async function reopened(tab: EditorTab) {
  tab.close()
  return openEditor(tab.form)
}

beforeEach(() => {
  serverHolds(iamaState({ '1.1.1': answer('begin') }))
  for (const method of ['error', 'warn', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => {})
})

afterEach(() => {
  closeEditors()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the version an export names', () => {
  it('is the newest version when nothing changed since', async () => {
    const tab = await openEditor()

    await expectStamp(tab)

    expect(server.version).toBe(1)
    expect(server.puts).toBe(0)
    expect(server.closes).toEqual(['with content'])
    expect(tab.tookOver).not.toHaveBeenCalled()
  })

  it('holds an edit that was still waiting to be saved', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'net getypt')

    await expectStamp(tab)

    expect(server.version).toBe(2)
    expect(server.state.answers['1.1.2'].value).toBe('net getypt')
    expect(server.puts).toBe(1)
  })

  it('is the same for a second export', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'net getypt')

    await expectStamp(tab)
    await expectStamp(tab)

    expect(server.version).toBe(2)
    expect(server.puts).toBe(1)
  })

  it('waits for a save that is on its way, however long its answer takes', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'onderweg')
    server.afterPut = () => new Promise((resolve) => setTimeout(resolve, 30))
    const saving = tab.persistence.saveAppState()

    await expectStamp(tab)
    await saving

    expect(server.puts).toBe(1)
  })

  it('holds an edit that was typed while the version was being closed', async () => {
    const tab = await openEditor()
    server.duringClose = () => tab.type('1.1.2', 'tijdens het afsluiten')

    await expectStamp(tab)

    expect(server.state.answers['1.1.2'].value).toBe('tijdens het afsluiten')
    expect(server.closes).toHaveLength(2)
  })

  it('holds an edit whose own save was stored while the version was being closed', async () => {
    const tab = await openEditor()
    server.duringClose = async () => {
      await tab.type('1.1.2', 'intussen al opgeslagen')
      await tab.persistence.saveAppState()
    }

    await expectStamp(tab)

    expect(server.closes).toEqual(['with content', 'without content'])
  })

  it('waits for a save that started while the version was being closed', async () => {
    const tab = await openEditor()
    let answerArrives!: () => void
    server.duringClose = async () => {
      await tab.addRow(ACTION_POINT)
      server.afterPut = () => new Promise<void>((resolve) => { answerArrives = resolve })
      void tab.persistence.saveAppState()
      await vi.waitFor(() => expect(answerArrives).toBeTypeOf('function'))
      setTimeout(answerArrives, 5)
    }

    await expectStamp(tab)

    expect(actionPointsShown(await tab.markdown())).toHaveLength(2)
  })

  it.each([
    ['in another step', '2.1.1'],
    ['in the step that is open', '1.1.2'],
  ])('holds what a colleague saved %s, which the tab takes over first, and says so', async (_where, field) => {
    const tab = await openEditor()
    colleagueSaves({ [field]: 'van de collega' })

    await expectStamp(tab)

    expect(tab.answers()[field].value).toBe('van de collega')
    expect(server.version).toBe(2)
    expect(tab.tookOver).toHaveBeenCalledTimes(1)
  })

  it('holds a change of a colleague that was already waiting for [Bijwerken], and says so', async () => {
    const tab = await openEditor()
    colleagueSaves({ '1.1.2': 'collega hier' })
    await tab.sync.handleRemoteChange(tab.sectionOf('1.1.1'))
    expect(tab.sync.hasDeferredChanges()).toBe(true)

    await expectStamp(tab)

    expect(tab.answers()['1.1.2'].value).toBe('collega hier')
    expect(tab.sync.hasDeferredChanges()).toBe(false)
    expect(tab.tookOver).toHaveBeenCalledTimes(1)
  })

  it('holds a change of a colleague that came in for [Bijwerken] while the version was being closed', async () => {
    const tab = await openEditor()
    colleagueSaves({ '1.1.2': 'collega hier' })
    server.duringClose = async () => { await tab.sync.handleRemoteChange(tab.sectionOf('1.1.1')) }

    await expectStamp(tab)

    expect(tab.answers()['1.1.2'].value).toBe('collega hier')
    expect(server.closes).toHaveLength(2)
  })

  it('holds what a colleague saved in another step while the version was being closed, which a poll took over', async () => {
    const tab = await openEditor()
    server.duringClose = async () => {
      colleagueSaves({ '2.1.1': 'collega elders' })
      await tab.sync.handleRemoteChange(tab.sectionOf('1.1.1'))
    }

    await expectStamp(tab)

    expect(tab.answers()['2.1.1'].value).toBe('collega elders')
    expect(server.closes).toHaveLength(2)
  })

  it('holds an own edit next to a change of a colleague that was waiting for [Bijwerken]', async () => {
    const tab = await openEditor()
    colleagueSaves({ '1.1.2': 'collega hier' })
    await tab.sync.handleRemoteChange(tab.sectionOf('1.1.1'))
    await tab.type('1.1.3', 'van mij')

    await expectStamp(tab)

    expect(server.state.answers['1.1.2'].value).toBe('collega hier')
    expect(server.state.answers['1.1.3'].value).toBe('van mij')
  })

  it('holds both an own edit and a colleague\'s when they are in different questions', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'van mij')
    colleagueSaves({ '2.1.1': 'collega elders' })

    await expectStamp(tab)

    expect(server.state.answers['1.1.2'].value).toBe('van mij')
    expect(server.state.answers['2.1.1'].value).toBe('collega elders')
  })
})

// The content at a revision never changes. So at the revision of a save of
// its own the server holds what this tab sent, and there is nothing to compare.
describe('what goes along with the call that closes the version', () => {
  it('is nothing right after a save of this tab', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'net getypt')

    await expectStamp(tab)

    expect(server.closes).toEqual(['without content'])
  })

  it('is the content of this tab once a change of a colleague came over', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'net getypt')
    await tab.persistence.saveAppState()
    colleagueSaves({ '2.1.1': 'collega elders' })

    await expectStamp(tab)

    expect(server.closes).toEqual(['without content', 'with content'])
  })

  // The colleague's row is in the version and not in the file, and the tab
  // finds nothing to take over.
  it('is the content of this tab when a colleague changed something that does not show here', async () => {
    serverHolds(oneProcessing())
    const tab = await openEditor(FormType.DPIA)
    await tab.type('1.1', 'Voorstel, aangevuld')
    await tab.persistence.saveAppState()
    await colleagueIn(FormType.DPIA, (theirs) => theirs.addRow('6.1.1', '6.1[0]'), tab)
    expect(await tab.sync.handleRemoteChange(tab.sectionOf('1.1'))).toMatchObject({ backgroundMerged: 0, activeSectionChanges: [] })

    expect(await tab.exportVersion()).toEqual({ reason: 'reload' })
    expect(server.closes).toEqual(['with content'])
  })

  it('is asked again when a poll found such a change while the call without content was out', async () => {
    serverHolds(oneProcessing())
    const tab = await openEditor(FormType.DPIA)
    await tab.type('1.1', 'Voorstel, aangevuld')
    await tab.persistence.saveAppState()
    server.delay = async () => {
      server.delay = null
      await colleagueIn(FormType.DPIA, (theirs) => theirs.addRow('6.1.1', '6.1[0]'), tab)
    }
    server.duringClose = async () => { await tab.sync.handleRemoteChange(tab.sectionOf('1.1')) }

    expect(await tab.exportVersion()).toEqual({ reason: 'reload' })
    expect(server.closes).toEqual(['without content', 'with content'])
  })
})

describe('an export that gets no version', () => {
  it('says the server gave no answer when none came', async () => {
    const tab = await openEditor()
    server.failClose = () => new TypeError('Failed to fetch')

    expect(await tab.exportVersion()).toEqual({ reason: 'unanswered' })
  })

  it.each([
    ['the session has run out', () => new SessionExpiredError()],
    ['the reader may no longer see the assessment', () => new ApiError(403)],
    ['too many requests were made', () => new ApiError(429)],
    ['the server fails', () => new ApiError(500)],
    ['the answer cannot be read', () => new SyntaxError('Unexpected token < in JSON')],
  ])('says the number could not be fetched when %s', async (_why, failure) => {
    const tab = await openEditor()
    server.failClose = failure

    expect(await tab.exportVersion()).toEqual({ reason: 'failed' })
    expect(server.closes).toHaveLength(1)
  })

  it('says the same when the page never got to know what the server holds', async () => {
    server.failGet = () => new ApiError(500)
    const tab = await openEditor()
    server.failGet = null

    expect(await tab.exportVersion()).toEqual({ reason: 'failed' })
  })

  it('says the edits are not saved when saving fails, and closes no version without them', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'komt niet aan')
    const failPut = vi.fn(() => new TypeError('Failed to fetch'))
    server.failPut = failPut

    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    expect(server.closes).toEqual([])
    // The save has its own next try, and the export does not wait for that.
    expect(failPut).toHaveBeenCalledTimes(1)
  })

  it('says the edits are not saved when the session has run out', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'komt niet aan')
    server.failPut = () => new SessionExpiredError()

    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    expect(tab.sync.hasUnsavedChanges.value).toBe(true)
  })

  it('says the edits are not saved while a conflict with a colleague waits for a choice', async () => {
    const tab = await openEditor()
    await tab.type('1.1.1', 'van mij')
    colleagueSaves({ '1.1.1': 'van de collega' })

    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    expect(tab.conflictState.active).toBe(true)
    expect(server.closes).toEqual([])
    // Opening the editor, and the one save that met the colleague's.
    expect(server.gets).toBe(2)

    // The next one neither sends nor asks again under the open dialog.
    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    expect(server.gets).toBe(2)
  })

  it('says the edits are not saved when taking over runs into a conflict with them, and asks once', async () => {
    const tab = await openEditor()
    colleagueSaves({ '1.1.1': 'van de collega' })
    server.afterGet = () => {
      server.afterGet = null
      return tab.type('1.1.1', 'van mij')
    }
    let opened = 0
    watch(() => tab.conflictState.active, (active) => { if (active) opened++ }, { flush: 'sync' })

    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    expect(tab.conflictState.active).toBe(true)
    expect(tab.tookOver).not.toHaveBeenCalled()
    expect(opened).toBe(1)
  })

  // The click on [Bijwerken] says it itself.
  it('says nothing of its own about a change that a click on [Bijwerken] is taking over at that moment', async () => {
    const tab = await openEditor()
    colleagueSaves({ '1.1.1': 'van de collega' })
    const { changeId } = await tab.sync.handleRemoteChange(tab.sectionOf('1.1.1'))
    await tab.type('1.1.1', 'van mij')
    // A conflict keeps the click busy for a moment, with the change still waiting.
    const clicked = tab.sync.applyDeferredChanges(changeId)

    const exporting = tab.exportVersion()
    expect(await clicked).toBe('conflict')

    expect(await exporting).toEqual({ reason: 'unsaved' })
    expect(tab.tookOver).not.toHaveBeenCalled()
  })

  it('says the edits are not saved to someone who keeps typing', async () => {
    const tab = await openEditor()
    let typed = 0
    server.atEveryClose = () => tab.type('1.1.2', `nog een letter ${++typed}`)

    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    expect(server.closes).toHaveLength(3)
  })

  it('says a colleague is ahead when the tab cannot catch up', async () => {
    const tab = await openEditor()
    let n = 0
    server.atEveryClose = () => colleagueSaves({ '2.1.1': `collega ${++n}` })
    colleagueSaves({ '2.1.1': 'collega 0' })
    server.afterGet = () => colleagueSaves({ '2.1.1': `collega ${++n}` })

    expect(await tab.exportVersion()).toEqual({ reason: 'behind' })
    expect(server.closes).toHaveLength(3)
  })

  it('says a colleague is ahead when the newer content cannot be fetched', async () => {
    const tab = await openEditor()
    colleagueSaves({ '2.1.1': 'collega elders' })
    server.failGet = () => new TypeError('Failed to fetch')

    expect(await tab.exportVersion()).toEqual({ reason: 'behind' })
  })

  it('says a colleague is ahead when their change arrives for [Bijwerken] at every try, and leaves the last one to the poll', async () => {
    const tab = await openEditor()
    let n = 0
    server.atEveryClose = async () => {
      colleagueSaves({ '1.1.2': `collega ${++n}` })
      await tab.sync.handleRemoteChange(tab.sectionOf('1.1.1'))
    }

    expect(await tab.exportVersion()).toEqual({ reason: 'behind' })
    expect(server.closes).toHaveLength(3)
    expect(tab.sync.hasDeferredChanges()).toBe(true)
  })

  // A pod of the previous release writes into a version that was closed.
  it('says there is none when the newest version was closed with other content than is stored', async () => {
    const tab = await openEditor()
    await expectStamp(tab)
    server.state.answers['1.1.2'] = answer('door een pod van de vorige release')
    server.revision++

    expect(await tab.exportVersion()).toEqual({ reason: 'none' })

    await tab.type('1.1.3', 'de volgende wijziging')
    await expectStamp(tab)
    expect(server.version).toBe(2)
  })
})

describe('a new assessment', () => {
  it('has a version to name while it is still empty', async () => {
    serverHolds(dpiaState())
    const tab = await openEditor(FormType.DPIA)

    await expectStamp(tab)
    expect(server.version).toBe(1)
  })

  // Made without a state, before one began with the URN of its type.
  it('has one as well when nothing is stored at all', async () => {
    serverHolds({})
    const tab = await openEditor(FormType.DPIA)

    expect(await tab.exportVersion()).toEqual({ stamp: { version: 1, versionHash: versionHash({}) } })

    await tab.type('1.1', 'Voorstel')
    await expectStamp(tab)
  })
})

describe('content that was stored in a shape this form no longer has', () => {
  const markup = '<span class="aiv-definition">gewoon<span class="aiv-definition-text">uitleg</span></span>'
  it.each<[string, () => State]>([
    ['another version of the questions', () => {
      const state = dpiaState({ '1.1': answer('Voorstel') })
      return { ...state, metadata: { ...state.metadata, urn: 'urn:nl:dpia:2.0' } }
    }],
    ['an option saved with the markup of its explanation', () =>
      dpiaState({ '2.1': [{ _index: 0, '2.1.1': answer('Naam'), '2.1.4': answer(markup) }] })],
    // A row did not say yet in which row it is.
    ['a second row inside a row', () => dpiaState({
      '3.1': [{ _index: 0, '3.1.1': answer('Verwerking') }],
      '6.1.1': [{ _index: 0, '6.1.1.1': answer('RISICO-EEN') }, { _index: 1, '6.1.1.1': answer('RISICO-TWEE') }],
    })],
    // Removing a processing left the answers about it behind.
    ['an answer about a processing that was removed', () => dpiaState({
      '3.1': [{ _index: 0, '3.1.1': answer('Verwerking') }],
      '5.1': [{ _index: 0 }, { _index: 1 }],
      '5.1.1': [{ _index: 0 }, { _index: 1, '5.1.1': answer('achtergebleven') }],
    })],
  ])('has no version until the next change: %s', async (_what, state) => {
    serverHolds(state())
    const tab = await openEditor(FormType.DPIA)

    expect(await tab.exportVersion()).toEqual({ reason: 'none' })
    // A reader cannot change anything, and a reload does not help.
    const again = await reopened(tab)
    expect(await again.exportVersion()).toEqual({ reason: 'none' })
    expect(again.sync.hasUnsavedChanges.value).toBe(false)
    expect(server.puts).toBe(0)

    await again.type('1.1', 'de volgende wijziging')
    await expectStamp(again)
    await expectStamp(await reopened(again))
  })
})

it('has no version in a page from before the questionnaire was renewed', async () => {
  serverHolds(dpiaState({ '1.1': answer('Voorstel') }))
  const tab = await openEditor(FormType.DPIA)
  await tab.type('1.1', 'Een beter voorstel')
  await expectStamp(tab)

  server.renewsTo = 'urn:nl:dpia:99.0'
  await tab.type('1.1', 'Het beste voorstel')

  expect(await tab.exportVersion()).toEqual({ reason: 'reload' })
})

// A new name makes every tab fetch, and leaves the revision as it is. Nothing
// in the content was changed by anyone, so a reload is not the advice.
it('has no version until the next change either, for a form that fetched the same content once more', async () => {
  const markup = '<span class="aiv-definition">gewoon<span class="aiv-definition-text">uitleg</span></span>'
  const state = dpiaState({ '2.1': [{ _index: 0, '2.1.4': answer(markup) }] })
  serverHolds({ ...state, metadata: { ...state.metadata, urn: 'urn:nl:dpia:2.0' } })
  const tab = await openEditor(FormType.DPIA)

  expect(await tab.sync.handleRemoteChange('1')).toMatchObject({ backgroundMerged: 1 })

  expect(tab.sync.knownVersion.value).toBe(1)
  expect(await tab.exportVersion()).toEqual({ reason: 'none' })
})

describe('the rows of a group, which a colleague can add and remove', () => {
  beforeEach(() => serverHolds(dpiaState({ '1.1': answer('Voorstel'), '2.1': [{ _index: 0, '2.1.1': answer('RIJ-EEN') }] })))

  it.each([
    ['another step is open', '1.1'],
    ['their step is open', '2.1'],
  ])('are in the file of a tab that did not have them, while %s', async (_where, section) => {
    const tab = await openEditor(FormType.DPIA)
    tab.inSection(section)
    await colleagueIn(FormType.DPIA, async (theirs) => theirs.type((await theirs.addRow('2.1')).replace('2.1', '2.1.1'), 'RIJ-TWEE'), tab)

    await expectStamp(tab)

    expect(rowsShown(await tab.markdown())).toEqual(['RIJ-EEN', 'RIJ-TWEE'])
    await expectStamp(await reopened(tab))
  })

  it('are in the file without an answer in them as well', async () => {
    const tab = await openEditor(FormType.DPIA)
    await colleagueIn(FormType.DPIA, (theirs) => theirs.addRow('2.1'), tab)

    await expectStamp(tab)

    expect(rowsShown(await tab.markdown())).toEqual(['RIJ-EEN', '*Niet ingevuld*'])
  })

  it('are out of the file once the colleague removed them', async () => {
    colleagueSaves((answers) => answers['2.1'].push({ _index: 1, '2.1.1': answer('RIJ-TWEE') }, { _index: 2 }))
    const tab = await openEditor(FormType.DPIA)
    await colleagueIn(FormType.DPIA, async (theirs) => {
      await theirs.removeRow('2.1[1]')
      await theirs.removeRow('2.1[2]')
    }, tab)

    await expectStamp(tab)

    expect(rowsShown(await tab.markdown())).toEqual(['RIJ-EEN'])
  })

  it('stay in the file after a save of the tab that took them over', async () => {
    const tab = await openEditor(FormType.DPIA)
    await colleagueIn(FormType.DPIA, async (theirs) => theirs.type((await theirs.addRow('2.1')).replace('2.1', '2.1.1'), 'RIJ-TWEE'), tab)
    await tab.sync.handleRemoteChange(tab.sectionOf('1.1'))
    await tab.type('1.1', 'Voorstel, aangevuld')

    await expectStamp(tab)

    expect(rowsShown(await tab.markdown())).toEqual(['RIJ-EEN', 'RIJ-TWEE'])
  })

  // A field that repeats has its answers beside the list of its rows.
  it('are in the file when the row is an action point, also after a save of this tab', async () => {
    serverHolds(iamaState({ '1.1.1': answer('begin') }))
    const tab = await openEditor()
    await colleagueIn(FormType.IAMA, async (theirs) => {
      await theirs.type(`${ACTION_POINT}[0]`, 'PUNT-EEN')
      await theirs.type(await theirs.addRow(ACTION_POINT), 'PUNT-TWEE')
    }, tab)

    await expectStamp(tab)
    expect(actionPointsShown(await tab.markdown())).toEqual(['PUNT-EEN', 'PUNT-TWEE'])

    await tab.type('2.1.1', 'iets anders')
    await expectStamp(tab)
    const again = await reopened(tab)
    await expectStamp(again)
    expect(actionPointsShown(await again.markdown())).toEqual(['PUNT-EEN', 'PUNT-TWEE'])
  })

  it('are in the version when this tab added one, before there is an answer in it', async () => {
    const tab = await openEditor(FormType.DPIA)
    await tab.addRow('2.1')

    await expectStamp(tab)

    expect(server.state.answers['2.1']).toEqual([{ _index: 0, '2.1.1': answer('RIJ-EEN') }, { _index: 1 }])
  })

  it('bring the rows of the other steps along when the colleague added a processing', async () => {
    serverHolds(oneProcessing())
    const tab = await openEditor(FormType.DPIA)
    await colleagueIn(FormType.DPIA, async (theirs) => theirs.type((await theirs.addRow('3.1')).replace('3.1', '3.1.1'), 'Verwerking twee'), tab)

    await expectStamp(tab)

    await tab.type('1.1', 'Voorstel, aangevuld')
    await expectStamp(tab)
    await expectStamp(await reopened(tab))
  })

  // A restore writes the answers of a row under a key of their own.
  it('are the same rows when the server has the answers of a row beside the rows', async () => {
    colleagueSaves((answers) => answers['2.1'].push({ _index: 1, '2.1.1': answer('RIJ-TWEE') }))
    const tab = await openEditor(FormType.DPIA)
    colleagueSaves((answers) => {
      delete answers['2.1']
      Object.assign(answers, { '1.1': answer('Hersteld'), '2.1.1[0]': answer('RIJ-EEN'), '2.1.1[1]': answer('RIJ-TWEE') })
    })

    await expectStamp(tab)

    expect(rowsShown(await tab.markdown())).toEqual(['RIJ-EEN', 'RIJ-TWEE'])
  })
})

describe('the rows inside another row', () => {
  beforeEach(() => serverHolds(oneProcessing()))
  const addsRisk = async (tab: EditorTab, processing: string, text?: string) => {
    const row = await tab.addRow('6.1.1', processing)
    if (text) await tab.type(row.replace('6.1.1', '6.1.1.1'), text)
  }

  it('are in the version and in the file of the tab that added them, also when the page is loaded again', async () => {
    const tab = await openEditor(FormType.DPIA)
    await tab.type((await tab.addRow('3.1')).replace('3.1', '3.1.1'), 'Verwerking twee')
    await tab.type('6.1.1.1[0]', 'RISICO-EEN')
    await addsRisk(tab, '6.1[0]', 'RISICO-TWEE')
    await addsRisk(tab, '6.1[1]', 'RISICO-DRIE')
    await expectStamp(tab)
    const file = await tab.markdown()

    const again = await reopened(tab)

    await expectStamp(again)
    const risks = (text: string) => text.split('\n').filter((line) => /RISICO|Verwerking/.test(line))
    expect(risks(await again.markdown())).toEqual(risks(file))
    await again.type('1.1', 'Voorstel, aangevuld')
    await expectStamp(again)
  })

  it.each([
    ['with an answer in it', 'RISICO-TWEE'],
    ['without an answer in it', undefined],
  ])('of a colleague do not come over, so the reader is asked to load the page again: a row %s', async (_what, text) => {
    const tab = await openEditor(FormType.DPIA)
    await colleagueIn(FormType.DPIA, (theirs) => addsRisk(theirs, '6.1[0]', text), tab)

    expect(await tab.exportVersion()).toEqual({ reason: 'reload' })

    const again = await reopened(tab)
    await expectStamp(again)
    expect((await again.markdown()).includes('RISICO-TWEE')).toBe(text !== undefined)
  })

  // The version then holds what this tab sent, with the answer and without the row.
  it('of a colleague are missing from the file after a save of this tab as well', async () => {
    const tab = await openEditor(FormType.DPIA)
    await colleagueIn(FormType.DPIA, (theirs) => addsRisk(theirs, '6.1[0]', 'RISICO-TWEE'), tab)
    await tab.sync.handleRemoteChange(tab.sectionOf('1.1'))
    await tab.type('1.1', 'Voorstel, aangevuld')

    expect(await tab.exportVersion()).toEqual({ reason: 'reload' })
    expect(await tab.markdown()).not.toContain('RISICO-TWEE')

    const again = await reopened(tab)
    expect(await again.markdown()).toContain('RISICO-TWEE')
    await again.type('1.1', 'de volgende wijziging')
    await expectStamp(again)
  })

  it('go with the processing they are about', async () => {
    const tab = await openEditor(FormType.DPIA)
    await tab.type((await tab.addRow('3.1')).replace('3.1', '3.1.1'), 'Verwerking twee')
    await tab.type('5.1.1[1]', 'Noodzaak van twee')
    await tab.type('6.1.1.1[1]', 'Risico van twee')
    await expectStamp(tab)

    await tab.removeRow('3.1[1]')

    await expectStamp(tab)
    expect(JSON.stringify(server.state)).not.toContain('van twee')
    await expectStamp(await reopened(tab))
  })
})

// No load gives these a place in the form, so a reload is not the advice.
it.each([
  ['of a question the form does not have', '99.1', '99.1'],
  ['of a question that does not repeat', '1.1[1]', '1.1[1]'],
  ['of a row without its number', '6.1.1.1', '6.1.1.1'],
])('names a version that also holds an answer %s', async (_what, key) => {
  serverHolds(dpiaState({ '1.1': answer('Voorstel') }))
  const tab = await openEditor(FormType.DPIA)
  tab.answers()[key] = answer('los')
  await tab.settle()

  const result = await tab.exportVersion()

  expect(result).toMatchObject({ stamp: { version: 2, versionHash: versionHash(server.state) } })
})

// The form of the one who removed the row does not show the answer that came
// back into it, and a load does.
it.each([
  ['the only row of a group', '2.1[0]', '2.1.1[0]'],
  ['the only processing', '3.1[0]', '6.1.1.1[0]'],
])('asks for a reload when a colleague answered in %s, which this tab removed', async (_what, row, key) => {
  serverHolds(oneProcessing())
  const tab = await openEditor(FormType.DPIA)
  colleagueSaves({ [key]: 'VAN DE COLLEGA' })
  await tab.removeRow(row)

  expect(await tab.exportVersion()).toEqual({ reason: 'reload' })

  const again = await reopened(tab)
  expect(await again.markdown()).toContain('VAN DE COLLEGA')
  await again.type('1.1', 'Voorstel, aangevuld')
  await expectStamp(again)
})

it('sends nothing for the rows of a colleague that it takes over', async () => {
  serverHolds(oneProcessing())
  const tab = await openEditor(FormType.DPIA)
  await colleagueIn(FormType.DPIA, async (theirs) => {
    await theirs.type((await theirs.addRow('3.1')).replace('3.1', '3.1.1'), 'Verwerking twee')
    await theirs.addRow('8.1.1', '8.1[0]')
  }, tab)
  const { puts } = server

  await tab.exportVersion()

  expect(server.puts).toBe(puts)
  expect(tab.tookOver).toHaveBeenCalled()
})

it('names the version of someone who can only read, and sends nothing', async () => {
  serverHolds(oneProcessing())
  await colleagueIn(FormType.DPIA, async (owner) => {
    await owner.type('6.1.1.1[0]', 'RISICO-EEN')
    await owner.addRow('6.1.1', '6.1[0]')
    await owner.addRow('2.1')
  })
  const puts = server.puts
  server.failPut = () => new ApiError(403)
  const tab = await openEditor(FormType.DPIA)

  await expectStamp(tab)
  colleagueSaves({ '1.1': 'Voorstel van de collega' })
  await expectStamp(tab)

  expect(server.puts).toBe(puts)
  expect(tab.sync.saveFailing.value).toBe(false)
})

describe('something that changes while a save is on its way', () => {
  it('is in the version: typed while a merge with a colleague was being saved', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'van mij')
    colleagueSaves({ '2.1.1': 'collega elders' })
    // The first save meets the colleague's. The second carries the merge.
    server.afterPut = () => tab.type('1.1.3', 'tijdens het samenvoegen')

    await expectStamp(tab)

    expect(server.state.answers['1.1.3'].value).toBe('tijdens het samenvoegen')
  })

  it('is in the version: typed while a choice in the conflict dialog was being saved', async () => {
    const tab = await openEditor()
    await tab.type('1.1.1', 'van mij')
    colleagueSaves({ '1.1.1': 'van de collega' })
    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    server.afterPut = () => tab.type('1.1.3', 'tijdens het opslaan van de keuze')
    tab.conflictState.resolve(new Map([['1.1.1', 'mine']]))

    await expectStamp(tab)

    expect(server.state.answers['1.1.1'].value).toBe('van mij')
    expect(server.state.answers['1.1.3'].value).toBe('tijdens het opslaan van de keuze')
  })

  it('is in the version: a row that was added', async () => {
    serverHolds(dpiaState({ '1.1': answer('Voorstel'), '2.1': [{ _index: 0, '2.1.1': answer('RIJ-EEN') }] }))
    const tab = await openEditor(FormType.DPIA)
    await tab.type('1.1', 'Voorstel, aangevuld')
    server.afterPut = async () => { await tab.addRow('2.1') }

    await expectStamp(tab)

    expect(server.state.answers['2.1']).toHaveLength(2)
    expect(rowsShown(await tab.markdown())).toEqual(['RIJ-EEN', '*Niet ingevuld*'])
  })

  // An empty row inside another row is no field of its own to a save: only the
  // list of rows tells that it is new.
  describe('an empty row inside another row, that was added', () => {
    const addsParty = (tab: EditorTab) => tab.addRow('6.1.1', '6.1[0]')
    beforeEach(() => serverHolds(oneProcessing()))

    it('is in the version when a save was on its way', async () => {
      const tab = await openEditor(FormType.DPIA)
      await tab.type('1.1', 'Voorstel, aangevuld')
      server.afterPut = async () => { await addsParty(tab) }

      await expectStamp(tab)

      expect(server.state.answers['6.1.1']).toHaveLength(2)
    })

    it('is in the version when it was being closed', async () => {
      const tab = await openEditor(FormType.DPIA)
      server.duringClose = async () => { await addsParty(tab) }

      await expectStamp(tab)

      expect(server.state.answers['6.1.1']).toHaveLength(2)
    })

    it('is in the version when it was being closed and the save of the row has already left', async () => {
      const tab = await openEditor(FormType.DPIA)
      server.duringClose = async () => {
        await addsParty(tab)
        server.delay = () => new Promise((resolve) => setTimeout(resolve, 5))
        void tab.persistence.saveAppState()
      }

      await expectStamp(tab)

      expect(server.state.answers['6.1.1']).toHaveLength(2)
    })
  })

  it('is in the version: an empty row that was removed', async () => {
    serverHolds(dpiaState({ '1.1': answer('Voorstel'), '2.1': [{ _index: 0, '2.1.1': answer('RIJ-EEN') }, { _index: 1 }] }))
    const tab = await openEditor(FormType.DPIA)
    await tab.type('1.1', 'Voorstel, aangevuld')
    server.afterPut = () => tab.removeRow('2.1[1]')

    await expectStamp(tab)

    expect(server.state.answers['2.1']).toHaveLength(1)
    expect(rowsShown(await tab.markdown())).toEqual(['RIJ-EEN'])
  })
})

// Whatever way the search ends, what is unsent goes out as it would have
// without an export.
describe('an export that stopped waiting', () => {
  it('takes nothing over once the wait is over', async () => {
    const tab = await openEditor()
    colleagueSaves({ '1.1.2': 'collega hier', '2.1.1': 'collega elders' })
    server.duringClose = () => tab.search.abort()

    await tab.exportVersion()

    expect(server.gets).toBe(1)
    expect(tab.answers()).not.toHaveProperty('2.1.1')
    expect(tab.sync.hasDeferredChanges()).toBe(false)
    expect(tab.tookOver).not.toHaveBeenCalled()
  })

  it('leaves a change it was fetching to the next poll', async () => {
    const tab = await openEditor()
    colleagueSaves({ '1.1.2': 'collega hier', '2.1.1': 'collega elders' })
    server.afterGet = () => {
      server.afterGet = null
      tab.search.abort()
    }

    await tab.exportVersion()

    expect(server.gets).toBe(2)
    expect(tab.answers()).not.toHaveProperty('2.1.1')
    expect(tab.sync.hasDeferredChanges()).toBe(false)
    expect(tab.sync.knownVersion.value).toBe(1)
    expect(tab.tookOver).not.toHaveBeenCalled()
    expect(await tab.sync.handleRemoteChange(tab.sectionOf('1.1.1')))
      .toMatchObject({ backgroundMerged: 1, activeSectionChanges: [{ fieldId: '1.1.2' }] })
  })

  it('does not close a version once the wait ended during the save', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'net getypt')
    server.afterPut = () => tab.search.abort()

    await tab.exportVersion()

    expect(server.puts).toBe(1)
    expect(server.closes).toEqual([])
  })

  // A save that takes long leaves room for a poll, which then holds a
  // colleague's change for [Bijwerken].
  it('leaves a change that waits for [Bijwerken] alone once the wait ended behind a save on its way', async () => {
    vi.useFakeTimers()
    const tab = await openEditor()
    await tab.type('1.1.3', 'van mij')
    let answerArrives!: () => void
    server.afterPut = () => new Promise<void>((resolve) => { answerArrives = resolve })
    const saving = tab.persistence.saveAppState()
    await vi.advanceTimersByTimeAsync(0)
    colleagueSaves({ '1.1.2': 'collega hier' })
    const polling = tab.sync.handleRemoteChange(tab.sectionOf('1.1.1'))
    await vi.advanceTimersByTimeAsync(2000)
    await polling
    expect(tab.sync.hasDeferredChanges()).toBe(true)

    const exporting = tab.exportVersion()
    tab.search.abort()
    answerArrives()
    await saving
    await exporting

    expect(tab.sync.hasDeferredChanges()).toBe(true)
    expect(tab.answers()).not.toHaveProperty('1.1.2')
    expect(server.closes).toEqual([])
  })

  it('still sends an edit that was typed behind a slow save, when the wait ended before that save was back', async () => {
    vi.useFakeTimers()
    const tab = await openEditor()
    await tab.type('1.1.2', 'A')
    let answerArrives!: () => void
    server.afterPut = () => new Promise<void>((resolve) => { answerArrives = resolve })
    await vi.advanceTimersByTimeAsync(500)
    expect(server.puts).toBe(1)
    await tab.type('1.1.3', 'B')

    const exporting = tab.exportVersion()
    await vi.advanceTimersByTimeAsync(5000)
    tab.search.abort()
    answerArrives()
    await exporting

    expect(tab.sync.hasUnsavedChanges.value).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(server.state.answers['1.1.3'].value).toBe('B')
    expect(tab.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('still sends an edit that was typed while the newer content was fetched, when the wait ended there', async () => {
    vi.useFakeTimers()
    const tab = await openEditor()
    colleagueSaves({ '2.1.1': 'collega elders' })
    server.afterGet = async () => {
      server.afterGet = null
      await tab.type('1.1.2', 'tijdens het ophalen')
      tab.search.abort()
    }

    await tab.exportVersion()

    expect(tab.sync.hasUnsavedChanges.value).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(server.state.answers['1.1.2'].value).toBe('tijdens het ophalen')
    expect(server.state.answers['2.1.1'].value).toBe('collega elders')
    expect(tab.sync.hasUnsavedChanges.value).toBe(false)
  })

  it.each([
    ['while the version was being closed, which failed', () => { server.failClose = () => new ApiError(500) }],
    ['while the version was being closed, which got no answer', () => { server.failClose = () => new TypeError('Failed to fetch') }],
  ])('still sends an edit that was typed %s', async (_when, arrange) => {
    vi.useFakeTimers()
    const tab = await openEditor()
    arrange()
    server.delay = async () => {
      server.delay = null
      await tab.type('1.1.2', 'intussen getypt')
    }

    expect(await tab.exportVersion()).toHaveProperty('reason')

    expect(tab.sync.hasUnsavedChanges.value).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    expect(server.state.answers['1.1.2'].value).toBe('intussen getypt')
    expect(tab.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('keeps what a colleague saved when the answer to a poll arrives behind the save of the export', async () => {
    const tab = await openEditor()
    colleagueSaves({ '2.1.1': 'eerst' })
    let answerArrives!: () => void
    server.afterGet = () => {
      server.afterGet = null
      return new Promise<void>((resolve) => { answerArrives = resolve })
    }
    const polling = tab.sync.handleRemoteChange(tab.sectionOf('1.1.1'))
    await vi.waitFor(() => expect(answerArrives).toBeTypeOf('function'))
    colleagueSaves({ '2.1.1': 'daarna' })
    await tab.type('1.1.2', 'eigen werk')

    await expectStamp(tab)
    answerArrives()
    await polling
    await tab.persistence.saveAppState()

    expect(tab.answers()['2.1.1'].value).toBe('daarna')
    expect(server.state.answers['2.1.1'].value).toBe('daarna')
    expect(tab.sync.knownVersion.value).toBe(server.revision)
  })

  it('leaves a save that failed to its own next try', async () => {
    vi.useFakeTimers()
    const tab = await openEditor()
    await tab.type('1.1.2', 'komt later aan')
    server.failPut = () => new TypeError('Failed to fetch')

    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    server.failPut = null
    expect(tab.sync.hasUnsavedChanges.value).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)

    expect(server.state.answers['1.1.2'].value).toBe('komt later aan')
    expect(tab.sync.hasUnsavedChanges.value).toBe(false)
  })

  it('knows its own save again when the answer to it was lost', async () => {
    vi.useFakeTimers()
    const tab = await openEditor()
    await tab.type('1.1.2', 'aangekomen zonder antwoord')
    server.loseAnswer = true

    expect(await tab.exportVersion()).toEqual({ reason: 'unsaved' })
    await vi.advanceTimersByTimeAsync(5000)

    await expectStamp(tab)
    expect(server.version).toBe(2)
  })

  it('leaves the edits of an editor that was closed to the save of that editor', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'net voor het weggaan')
    server.afterPut = () => tab.close()

    await tab.exportVersion()

    expect(server.state.answers['1.1.2'].value).toBe('net voor het weggaan')
    expect(server.closes).toEqual([])
  })

  it('does nothing for an editor that was closed before', async () => {
    const tab = await openEditor()
    await tab.type('1.1.2', 'te laat')
    tab.close()

    await tab.exportVersion()

    expect(server.puts).toBe(0)
    expect(server.closes).toEqual([])
  })
})

it('keeps the number of a version that also holds the answer to a question that is not shown', async () => {
  serverHolds(dpiaState())
  const tab = await openEditor(FormType.DPIA)
  await tab.type('2.1.1[0]', 'Naam')
  await tab.type('2.1.6[0]', 'true')
  await tab.type('2.1.7[0]', 'VERBORGEN')
  await tab.type('2.1.6[0]', 'false')
  await nextTick()

  expect(await tab.exportVersion()).toEqual({ stamp: { version: 2, versionHash: versionHash(server.state) } })

  expect(JSON.stringify(server.state)).toContain('VERBORGEN')
  expect(JSON.stringify(tab.json())).not.toContain('VERBORGEN')
  expect(await tab.markdown()).not.toContain('VERBORGEN')
})

// What this holds everything against, held against the backend once itself.
it('has a server that does not raise the revision for a save that changes nothing', () => {
  save(iamaState({ '1.1.1': answer('begin') }))
  expect(server.revision).toBe(1)
  save(iamaState({ '1.1.1': answer('') }))
  expect(server).toMatchObject({ revision: 2, version: 2 })
})
