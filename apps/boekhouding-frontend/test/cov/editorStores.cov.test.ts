import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import { useEditorStores } from '../../src/editorStores'
import { answer, storesOf } from '../helpers/editorTab'

const { DPIA, PRE_SCAN, IAMA } = FormType

function open(form: FormType, pinned?: FormType) {
  const stores = storesOf(form)
  stores.fill(null)
  return { ...stores, editor: useEditorStores('a1', pinned) }
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('whose the stores are', () => {
  it('are the last one to claim them, and anybody\'s before that', () => {
    const { editor } = open(IAMA)
    const next = useEditorStores('a2')
    expect([editor.ownsStores(), next.ownsStores()]).toEqual([true, true])
    editor.claimStores()
    next.claimStores()
    expect([editor.ownsStores(), next.ownsStores()]).toEqual([false, true])
  })
})

describe('what is saved', () => {
  it('comes from the pinned form, also while another one is active', () => {
    const { editor, taskStore, answerStore } = open(DPIA)
    editor.pinNamespace(DPIA)
    answerStore.setAnswer('0.1', 'Inleiding')
    taskStore.setActiveNamespace(PRE_SCAN)
    expect(editor.editedNamespace()).toBe(DPIA)
    expect(editor.buildApiState()).toMatchObject({
      metadata: { urn: 'urn:nl:dpia:3.0' },
      answers: { '0.1': { value: 'Inleiding' } },
    })
  })

  it('names the completed steps in their order, and only when there are any', () => {
    const { editor, taskStore } = open(IAMA)
    expect(editor.buildMetadata()).not.toHaveProperty('completedTasks')
    taskStore.completedRootTaskIds[IAMA] = new Set(['10', '2'])
    expect(editor.buildMetadata()).toHaveProperty('completedTasks', ['2', '10'])
  })

  it('groups the answers by row, and takes them as they are without questions', () => {
    const { editor, answerStore, taskStore } = open(DPIA, DPIA)
    answerStore.setAnswer('2.1.1[0]', 'Naam')
    expect(editor.buildApiState().answers).toEqual({ '2.1': [{ _index: 0, '2.1.1': answerStore.answers[DPIA]['2.1.1[0]'] }] })
    taskStore.flatTasks[DPIA] = undefined as any
    expect(editor.buildApiState().answers).toEqual({ '2.1.1[0]': answerStore.answers[DPIA]['2.1.1[0]'] })
  })

  it('carries the answers of the pre-scan along with a DPIA only', () => {
    const { editor, answerStore } = open(DPIA)
    expect(editor.buildApiState()).not.toHaveProperty('_prescanAnswers')
    answerStore.answers[PRE_SCAN] = { '1.1': answer('ja') as any }
    expect(editor.buildApiState()._prescanAnswers).toEqual({ '1.1': answer('ja') })
    expect(useEditorStores('a1', IAMA).buildApiState()).not.toHaveProperty('_prescanAnswers')
  })
})

describe('an answer without a row', () => {
  it('is one with a value in a row that the form does not have', () => {
    const { editor, answerStore } = open(DPIA)
    answerStore.setAnswer('2.1.1[0]', 'Naam')
    answerStore.setAnswer('2.1.1[4]', '')
    answerStore.setAnswer('99.1[4]', 'Van een vraag die er niet meer is')
    expect(editor.hasAnswerWithoutRow()).toBe(false)
    answerStore.setAnswer('2.1.1[4]', 'Adres')
    expect(editor.hasAnswerWithoutRow()).toBe(true)
  })

  it('is also one in a row of a question without questions of its own', () => {
    const { editor, answerStore } = open(IAMA)
    answerStore.setAnswer('1.actiepunten.tekst[3]', 'Doen')
    expect(editor.hasAnswerWithoutRow()).toBe(true)
  })
})

describe('the step somebody was at', () => {
  it('is kept per assessment and put back', () => {
    const { editor, taskStore } = open(DPIA)
    taskStore.currentRootTaskId[DPIA] = '2'
    editor.saveUiState()
    expect(localStorage.getItem('ui:a1')).toBe('{"currentRootTaskId":"2"}')
    taskStore.currentRootTaskId[DPIA] = '0'
    useEditorStores('a2').restoreUiState()
    expect(taskStore.currentRootTaskId[DPIA]).toBe('0')
    editor.restoreUiState()
    expect(taskStore.currentRootTaskId[DPIA]).toBe('2')
  })

  it('stays as it is when there is none, or none that can be read', () => {
    const { editor, taskStore } = open(DPIA)
    localStorage.setItem('ui:a1', '{}')
    editor.restoreUiState()
    localStorage.setItem('ui:a1', '{')
    editor.restoreUiState()
    expect(taskStore.currentRootTaskId[DPIA]).toBe('0')
  })

  it('is not kept while the form starts, and a storage that refuses does no harm', () => {
    const { editor, taskStore } = open(DPIA)
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('vol') })
    expect(() => editor.saveUiState()).not.toThrow()
    expect(write).toHaveBeenCalledTimes(1)
    taskStore.isInitialized[DPIA] = false
    editor.saveUiState()
    expect(write).toHaveBeenCalledTimes(1)
  })
})
