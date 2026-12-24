import { describe, it, expect } from 'vitest'
import { answersById, dropRepeatedAnswers } from '../../src/utils/answersById.js'

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

// The answers in the order the keys are given, to show the order is no factor.
const inOrder = (...entries: Array<[string, unknown]>) => Object.fromEntries(entries)
const read = (answers: Record<string, unknown>) => Object.fromEntries(answersById(answers))

describe('answersById', () => {
  it('names a loose answer by its key and an answer of a row by its key and the number of the row', () => {
    expect(read({
      '0.1': answer('Naam'),
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 2, '2.1.1': answer('Telefoon') }],
    })).toEqual({
      '0.1': { value: answer('Naam'), group: null },
      '2.1.1[0]': { value: answer('E-mailadres'), group: '2.1' },
      '2.1.1[2]': { value: answer('Telefoon'), group: '2.1' },
    })
  })

  it('reads the row before a loose key, whichever comes first', () => {
    const loose: [string, unknown] = ['2.1.1[0]', answer('los')]
    const group: [string, unknown] = ['2.1', [{ _index: 0, '2.1.1': answer('in de rij') }]]
    const expected = { '2.1.1[0]': { value: answer('in de rij'), group: '2.1' } }

    expect(read(inOrder(loose, group))).toEqual(expected)
    expect(read(inOrder(group, loose))).toEqual(expected)
  })

  it('reads the group with the longer key before a shorter one, whichever comes first', () => {
    const outer: [string, unknown] = ['6.1', [{ _index: 0, '6.1.1.3': answer('buiten') }]]
    const inner: [string, unknown] = ['6.1.1', [{ _index: 0, '6.1.1.3': answer('binnen') }]]
    const expected = { '6.1.1.3[0]': { value: answer('binnen'), group: '6.1.1' } }

    expect(read(inOrder(outer, inner))).toEqual(expected)
    expect(read(inOrder(inner, outer))).toEqual(expected)
  })

  it('reads the later key of two groups with keys of the same length, whichever comes first', () => {
    const earlier: [string, unknown] = ['2.1', [{ _index: 0, '2.1.1': answer('eerder') }]]
    const later: [string, unknown] = ['2.2', [{ _index: 0, '2.1.1': answer('later') }]]
    const expected = { '2.1.1[0]': { value: answer('later'), group: '2.2' } }

    expect(read(inOrder(earlier, later))).toEqual(expected)
    expect(read(inOrder(later, earlier))).toEqual(expected)
  })

  it('reads the last of two rows with the same number in one group', () => {
    expect(read({
      '2.1': [{ _index: 0, '2.1.1': answer('eerste') }, { _index: 0, '2.1.1': answer('tweede') }],
    })).toEqual({ '2.1.1[0]': { value: answer('tweede'), group: '2.1' } })
  })

  it('does not read the link to a parent row as an answer', () => {
    expect(read({ '6.1.1': [{ _index: 1, '6.1': 0, '6.1.1.1': answer('Partij') }] })).toEqual({
      '6.1.1.1[1]': { value: answer('Partij'), group: '6.1.1' },
    })
  })

  it('passes over what is not a row', () => {
    expect(read({
      '2.1': [null, 'tekst', ['lijst'], { '2.1.1': answer('zonder nummer') }, { _index: 1.5, '2.1.1': answer('half') }],
    })).toEqual({})
  })
})

describe('dropRepeatedAnswers', () => {
  it('hands back the state it was given when every answer is in it once', () => {
    const state = { metadata: { urn: 'urn:nl:dpia:3.0' }, answers: { '0.1': answer('Naam'), '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] } }

    const result = dropRepeatedAnswers(state)

    expect(result.state).toBe(state)
    expect(result.dropped).toEqual([])
  })

  it('keeps the link to a parent row in the rows of every group inside that parent', () => {
    const state = {
      answers: {
        '6.1.1': [{ _index: 1, '6.1': 0, '6.1.1.1': answer('Partij') }],
        '6.1.5': [{ _index: 1, '6.1': 2 }],
      },
    }

    expect(dropRepeatedAnswers(state)).toEqual({ state, dropped: [] })
  })

  it('leaves the loose copy out and names its key', () => {
    const state = {
      metadata: { urn: 'urn:nl:dpia:3.0' },
      answers: {
        '2.1.1[0]': answer('los'),
        '0.1': answer('Naam'),
        '2.1': [{ _index: 0, '2.1.1': answer('in de rij'), '2.1.2': answer('Medewerkers') }],
      },
    }

    const result = dropRepeatedAnswers(state)

    expect(result.state).toEqual({
      metadata: { urn: 'urn:nl:dpia:3.0' },
      answers: {
        '0.1': answer('Naam'),
        '2.1': [{ _index: 0, '2.1.1': answer('in de rij'), '2.1.2': answer('Medewerkers') }],
      },
    })
    expect(result.dropped).toEqual(['2.1.1[0]'])
    expect(state.answers).toHaveProperty(['2.1.1[0]'])
  })

  it('leaves the copy in the group further from the answer out and names the row', () => {
    const state = {
      answers: {
        '6.1': [{ _index: 0 }, { _index: 1, '6.1.1.3': answer('buiten') }],
        '6.1.1': [{ _index: 1, '6.1.1.3': answer('binnen') }],
      },
    }

    const result = dropRepeatedAnswers(state)

    expect(result.state).toEqual({
      answers: {
        '6.1': [{ _index: 0 }, { _index: 1 }],
        '6.1.1': [{ _index: 1, '6.1.1.3': answer('binnen') }],
      },
    })
    expect(result.dropped).toEqual(['6.1[1] 6.1.1.3'])
    expect(state.answers['6.1'][1]).toHaveProperty(['6.1.1.3'])
  })
})
