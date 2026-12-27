import { getActivePinia } from 'pinia'
import { describe, expect, it } from 'vitest'
import { FormType, type AssessmentState } from '@overheid-assessment/core'
import { createRowReader, groupAround, groupFollowed } from '../../src/documents/formRows'
import { answer, dpiaState, iamaState, storesOf } from '../helpers/editorTab'

const read = (form: FormType, state: object) => {
  storesOf(form)
  return createRowReader(form)(state as AssessmentState)
}
const rowsOf = (state: object, group: string) => [...read(FormType.DPIA, state).groups.get(group)!]

describe('the rows of a form', () => {
  it('are those that a load of the state shows, each with the row that it is in', () => {
    const state = dpiaState({
      '3.1': [{ _index: 0 }, { _index: 4, '3.1.1': answer('B') }],
      '6.1.1': [{ _index: 0 }, { _index: 7, '6.1.1.1': answer('x'), '6.1': 4 }],
    })
    expect(rowsOf(state, '3.1')).toEqual([['3.1[0]', '3'], ['3.1[4]', '3']])
    // This one follows another group.
    expect(rowsOf(state, '6.1')).toEqual([['6.1[0]', '6'], ['6.1[4]', '6']])
    expect(rowsOf(state, '6.1.1')).toEqual([['6.1.1[0]', '6.1[0]'], ['6.1.1[7]', '6.1[4]']])
  })

  it('leave the stores of the form alone', () => {
    const { pinia, taskStore, answerStore } = storesOf(FormType.DPIA)
    const [rows, answers] = [taskStore.taskInstances[FormType.DPIA], answerStore.answers[FormType.DPIA]]
    createRowReader(FormType.DPIA)(dpiaState({ '3.1': [{ _index: 4, '3.1.1': answer('B') }] }) as unknown as AssessmentState)
    expect(getActivePinia()).toBe(pinia)
    expect(taskStore.taskInstances[FormType.DPIA]).toBe(rows)
    expect(answerStore.answers[FormType.DPIA]).toBe(answers)
  })

  it('miss the first row in a row of which the number is taken', () => {
    const state = dpiaState({
      '3.1': [{ _index: 0 }, { _index: 4 }],
      '6.1.1': [{ _index: 0 }, { _index: 4, '6.1.1.1': answer('x'), '6.1': 0 }],
    })
    const { groups, missing } = read(FormType.DPIA, state)
    expect(missing).toContainEqual({ group: '6.1.1', parent: 4 })
    expect([...groups.get('6.1.1')!]).toEqual([['6.1.1[0]', '6.1[0]'], ['6.1.1[4]', '6.1[0]']])
  })

  it.each([
    ['its own', { '5.1': [{ _index: 8, '5.1.1': answer('y') }] }, '5.1.1[8]'],
    ['one in it', { '6.1.1.1[8]': answer('y') }, '6.1.1[8]'],
  ])('do not miss one that is only there for an answer, %s', (_whose, answers, row) => {
    const { groups, missing } = read(FormType.DPIA, dpiaState({ '3.1': [{ _index: 0 }], ...answers }))
    expect(groups.get(row.slice(0, -3))!.has(row)).toBe(true)
    expect(missing).toEqual([])
  })

  it.each([
    [{ '3.1': [{ _index: 0 }], '3.1.1[3]': answer('A') }, true],
    [{ '3.1': [{ _index: 0 }, { _index: 3 }], '3.1.1[3]': answer('A') }, false],
    [{ '3.1.1[0]': answer('A') }, false],
    [{ '99.1[3]': answer('A') }, false],
  ])('says whether an answer stands outside its row: %j', (answers, hasLooseAnswers) => {
    expect(read(FormType.DPIA, dpiaState(answers)).hasLooseAnswers).toBe(hasLooseAnswers)
  })

  it('does not call the row of a question that is a row itself loose', () => {
    expect(read(FormType.IAMA, iamaState({ '1.actiepunten.tekst[2]': answer('Een actie') })).hasLooseAnswers).toBe(false)
  })

  it('know the repeatable question around them', () => {
    const { taskStore, fill } = storesOf(FormType.DPIA)
    fill(null)
    const tasks = taskStore.flatTasks[FormType.DPIA]
    expect(groupAround(tasks, tasks['6.1.1'])?.id).toBe('6.1')
    expect(groupAround(tasks, tasks['6.1'])).toBeUndefined()
    expect(groupAround(tasks, tasks['6'])).toBeUndefined()
  })

  it('know the repeatable question that they follow', () => {
    const { taskStore, fill } = storesOf(FormType.DPIA)
    fill(null)
    const tasks = taskStore.flatTasks[FormType.DPIA]
    expect(groupFollowed(tasks, tasks['7.1'])?.id).toBe('6.1.1')
    expect(groupFollowed(tasks, tasks['10.1.1.1'])?.id).toBe('5.1.1')
    expect(groupFollowed(tasks, tasks['6.1.1'])).toBeUndefined()
  })
})
