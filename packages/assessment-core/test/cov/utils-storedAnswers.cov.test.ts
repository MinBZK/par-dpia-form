import { describe, expect, it } from 'vitest'
import type { GroupedAnswerValue } from '../../src/models/assessmentState'
import { readStoredAnswers } from '../../src/utils/storedAnswers'

describe('readStoredAnswers', () => {
  it('keeps the readable answers and names the others', () => {
    expect(readStoredAnswers({ '1.1': { value: 'a' }, 'x_1': { value: 'b' } })).toEqual({
      answers: { '1.1': { value: 'a' } },
      unreadable: ['x_1'],
    })
  })

  it('names an unreadable answer in a row with the index of that row', () => {
    const { answers, unreadable } = readStoredAnswers({
      '2.1': [{ _index: 3, '2.1.1': { value: 'a' }, 'x_1': { value: 'b' } }],
    })

    expect(answers).toEqual({ '2.1.1[3]': { value: 'a' } })
    expect(unreadable).toEqual(['x_1[3]'])
  })

  it('does not report the link of a row to its parent row', () => {
    const { unreadable } = readStoredAnswers({ '6.1.1': [{ _index: 1, '6.1': 0, '6.1.2': { value: 'a' } }] })
    expect(unreadable).toEqual([])
  })

  it('reports a key that would reach the prototype', () => {
    const answers = JSON.parse('{"__proto__": {"value": "x"}}') as Record<string, GroupedAnswerValue>
    expect(readStoredAnswers(answers)).toEqual({ answers: {}, unreadable: ['__proto__'] })
  })

  it('reports a broken image, which sanitizeAnswers leaves out without naming the key as dropped', () => {
    const broken = { data: 'data:text/html;base64,AAAA' } as unknown as GroupedAnswerValue
    expect(readStoredAnswers({ '1.1': broken })).toEqual({ answers: {}, unreadable: ['1.1'] })
  })
})
