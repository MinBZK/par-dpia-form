import { describe, it, expect } from 'vitest'
import { unwrapLegacyState } from '../../src/utils/legacyState.js'

const answers = { '0.1': { value: 'Inleiding' } }

describe('unwrapLegacyState', () => {
  it('gives back what is not an object', () => {
    const list = [answers]
    for (const value of [null, undefined, 'text', 7, list]) {
      expect(unwrapLegacyState(value)).toBe(value)
    }
  })

  it('leaves a state in the shape of today as it is', () => {
    const state = { $schema: 'x', metadata: { urn: 'urn:nl:dpia:3.0', completedTasks: ['0'] }, answers }

    expect(unwrapLegacyState(state)).toEqual(state)
  })

  it('leaves a state without answers, sections or metadata as it is', () => {
    expect(unwrapLegacyState({ something: 'else' })).toEqual({ something: 'else' })
    expect(unwrapLegacyState({ answers: null, metadata: 'x' })).toEqual({ answers: null, metadata: 'x' })
  })

  it('takes the answers from under the name of the form', () => {
    expect(unwrapLegacyState({ answers: { dpia: answers } })).toEqual({ answers })
    expect(unwrapLegacyState({ answers: { prescan: answers } })).toEqual({ answers })
  })

  it('takes the answers of the DPIA when a state holds both forms', () => {
    const prescan = { '1.1': { value: 'Ja' } }

    expect(unwrapLegacyState({ answers: { prescan, dpia: answers } })).toEqual({ answers })
  })

  it('moves the completed sections of the first form in taskState to the metadata', () => {
    const state = {
      metadata: { urn: 'urn:nl:dpia:3.0', completedTasks: ['9'] },
      taskState: { dpia: { completedRootTaskIds: ['0', '1'] }, prescan: { completedRootTaskIds: ['4'] } },
    }

    expect(unwrapLegacyState(state)).toEqual({ metadata: { urn: 'urn:nl:dpia:3.0', completedTasks: ['0', '1'] } })
  })

  it('makes the metadata when a state with taskState has none', () => {
    expect(unwrapLegacyState({ taskState: { dpia: { completedRootTaskIds: ['0'] } } }))
      .toEqual({ metadata: { completedTasks: ['0'] } })
  })

  it('has no completed sections when the form in taskState names none', () => {
    expect(unwrapLegacyState({ taskState: { dpia: {} } })).toEqual({ metadata: { completedTasks: [] } })
    expect(unwrapLegacyState({ taskState: { dpia: null } })).toEqual({ metadata: { completedTasks: [] } })
  })

  it('drops a taskState without a form and adds nothing for it', () => {
    expect(unwrapLegacyState({ taskState: {} })).toEqual({})
    expect(unwrapLegacyState({ metadata: { urn: 'urn:nl:dpia:3.0' }, taskState: {} }))
      .toEqual({ metadata: { urn: 'urn:nl:dpia:3.0' } })
  })

  it('drops the open form from the metadata', () => {
    expect(unwrapLegacyState({ metadata: { urn: 'urn:nl:dpia:3.0', activeNamespace: 'dpia' } }))
      .toEqual({ metadata: { urn: 'urn:nl:dpia:3.0' } })
  })

  it('leaves the state it was given as it is', () => {
    const state = {
      metadata: { urn: 'urn:nl:dpia:3.0', activeNamespace: 'dpia' },
      answers: { dpia: answers },
      taskState: { dpia: { completedRootTaskIds: ['0'] } },
    }
    const before = structuredClone(state)

    const current = unwrapLegacyState(state)

    expect(state).toEqual(before)
    expect(current).toEqual({ metadata: { urn: 'urn:nl:dpia:3.0', completedTasks: ['0'] }, answers })
  })
})
