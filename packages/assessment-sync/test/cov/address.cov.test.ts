import { describe, expect, it } from 'vitest'
import {
  ANSWER_KEY_PATTERN,
  MAX_INDEX_DIGITS,
  MAX_KEY_LENGTH,
  TASK_ID_PATTERN,
  answerAddress,
  assertAnswerAddress,
  editFieldKey,
  instanceAddress,
  isAnswerKey,
  isTaskId,
  parseAnswerAddress,
  parseInstanceAddress,
  taskIdOf,
} from '../../src/address.js'
import { InvalidAddressError } from '../../src/errors.js'

describe('instanceAddress', () => {
  it('names a row by its group and index', () => {
    expect(instanceAddress('2.1', 0)).toBe('2.1[0]')
    expect(instanceAddress('1.actiepunten.tekst', 12)).toBe('1.actiepunten.tekst[12]')
    expect(instanceAddress('2.1[0]', 3)).toBe('2.1[0][3]')
    expect(instanceAddress('2.1', 999_999)).toBe('2.1[999999]')
  })

  it.each(['', '__proto__', 'constructor', 'a.1', '2.1/2.1.1', '2.1 ', '2..1'])('refuses the group %j', (group) => {
    expect(() => instanceAddress(group, 0)).toThrow(InvalidAddressError)
  })

  it.each([
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    1_000_000,
    2 ** 53,
    '1' as unknown as number,
    undefined as unknown as number,
  ])('refuses the index %j', (index) => {
    expect(() => instanceAddress('2.1', index)).toThrow(/is not a row index/)
  })
})

describe('parseInstanceAddress', () => {
  it('reads back what instanceAddress wrote', () => {
    expect(parseInstanceAddress('2.1[0]')).toEqual({ group: '2.1', index: 0 })
    expect(parseInstanceAddress('2.1[0][3]')).toEqual({ group: '2.1[0]', index: 3 })
    expect(parseInstanceAddress('2.1[999999]')).toEqual({ group: '2.1', index: 999_999 })
  })

  it.each([
    '2.1',
    '2.1[]',
    '2.1[01]',
    '2.1[-1]',
    '2.1[1.5]',
    'x[1]',
    '[1]',
    '2.1[1] ',
    '2.1[1000000]',
    '2.1[9007199254740993]',
    '2.1[0]/2.1.1',
  ])('gives null for %j', (address) => {
    expect(parseInstanceAddress(address)).toBeNull()
  })
})

describe('answerAddress', () => {
  it('is the key itself for an answer outside a row', () => {
    expect(answerAddress('0.1')).toBe('0.1')
    expect(answerAddress('1.actiepunten.tekst[2]')).toBe('1.actiepunten.tekst[2]')
  })

  it('puts the row in front for a child of a row', () => {
    expect(answerAddress('2.1.2', { group: '2.1', index: 3 })).toBe('2.1[3]/2.1.2')
  })

  it.each(['', '__proto__', 'completed.1', '2.1/2.1.1', 'a'])('refuses the key %j', (key) => {
    expect(() => answerAddress(key)).toThrow(InvalidAddressError)
    expect(() => answerAddress(key, { group: '2.1', index: 0 })).toThrow(InvalidAddressError)
  })

  it('refuses a row that instanceAddress refuses', () => {
    expect(() => answerAddress('2.1.2', { group: 'x', index: 0 })).toThrow(/is not a group key/)
    expect(() => answerAddress('2.1.2', { group: '2.1', index: -1 })).toThrow(/is not a row index/)
  })
})

describe('parseAnswerAddress', () => {
  it('reads back both forms', () => {
    expect(parseAnswerAddress('0.1')).toEqual({ key: '0.1' })
    expect(parseAnswerAddress('2.1.3[0]')).toEqual({ key: '2.1.3[0]' })
    expect(parseAnswerAddress('2.1[3]/2.1.2')).toEqual({ key: '2.1.2', group: '2.1', index: 3 })
    expect(parseAnswerAddress('2.1[0][3]/2.1.2[1]')).toEqual({ key: '2.1.2[1]', group: '2.1[0]', index: 3 })
  })

  it.each([
    '',
    'x',
    '__proto__',
    '2.1/2.1.2',
    '2.1[3]/',
    '2.1[3]/x',
    'x[3]/2.1.2',
    '2.1[3]/2.1.2/2.1.3',
    '2.1[03]/2.1.2',
    '/2.1.2',
  ])('gives null for %j', (address) => {
    expect(parseAnswerAddress(address)).toBeNull()
  })

  it('is the inverse of answerAddress', () => {
    for (const key of ['0', '0.1', '5.A.grp-gediend', '2.1.3[7]']) {
      expect(parseAnswerAddress(answerAddress(key))).toEqual({ key })
      for (const row of [
        { group: '2.1', index: 0 },
        { group: '6.1.1[2]', index: 41 },
      ]) {
        expect(parseAnswerAddress(answerAddress(key, row))).toEqual({ key, ...row })
      }
    }
  })
})

describe('assertAnswerAddress', () => {
  it('returns the parsed address or throws', () => {
    expect(assertAnswerAddress('2.1[3]/2.1.2')).toEqual({ key: '2.1.2', group: '2.1', index: 3 })
    expect(() => assertAnswerAddress('2.1[3]')).not.toThrow()
    expect(() => assertAnswerAddress('nope')).toThrow(new InvalidAddressError('"nope" is not an answer address'))
  })
})

describe('editFieldKey', () => {
  it('gives the key that assessment_edits uses for the answer', () => {
    expect(editFieldKey('0.1')).toBe('0.1')
    expect(editFieldKey('1.actiepunten.tekst[2]')).toBe('1.actiepunten.tekst[2]')
    expect(editFieldKey('2.1[3]/2.1.2')).toBe('2.1.2[3]')
    expect(editFieldKey('2.1[0]/2.1.2')).toBe('2.1.2[0]')
  })

  it('refuses what is not an answer address', () => {
    expect(() => editFieldKey('completed.1')).toThrow(InvalidAddressError)
  })
})

describe('taskIdOf', () => {
  it('gives the task an answer belongs to', () => {
    expect(taskIdOf('0.1')).toBe('0.1')
    expect(taskIdOf('1.actiepunten.tekst[2]')).toBe('1.actiepunten.tekst')
    expect(taskIdOf('2.1[3]/2.1.2')).toBe('2.1.2')
    expect(taskIdOf('2.1[3]/2.1.2[4]')).toBe('2.1.2')
  })

  it('refuses what is not an answer address', () => {
    expect(() => taskIdOf('')).toThrow(InvalidAddressError)
  })
})

describe('the limits on an address', () => {
  const longest = `1.${'a'.repeat(MAX_KEY_LENGTH - 2)}`
  const tooLong = `${longest}a`

  it('are 128 characters for a key and 6 digits for a row index', () => {
    expect(MAX_KEY_LENGTH).toBe(128)
    expect(MAX_INDEX_DIGITS).toBe(6)
    expect(longest).toHaveLength(128)
  })

  it('hold for a task id and for an answer key, its own index included', () => {
    expect(isTaskId(longest)).toBe(true)
    expect(isTaskId(tooLong)).toBe(false)
    expect(isTaskId('0.1[2]')).toBe(false)
    expect(isAnswerKey(longest)).toBe(true)
    expect(isAnswerKey(tooLong)).toBe(false)
    expect(isAnswerKey(`${longest.slice(0, -3)}[7]`)).toBe(true)
    expect(isAnswerKey(`${longest}[7]`)).toBe(false)
    expect(isAnswerKey('__proto__')).toBe(false)
  })

  it('hold for every part of an address, so the longest has 265 characters', () => {
    const address = answerAddress(longest, { group: longest, index: 999_999 })
    expect(address).toHaveLength(2 * MAX_KEY_LENGTH + MAX_INDEX_DIGITS + 3)
    expect(parseAnswerAddress(address)).toEqual({ key: longest, group: longest, index: 999_999 })

    expect(parseAnswerAddress(tooLong)).toBeNull()
    expect(parseAnswerAddress(`2.1[0]/${tooLong}`)).toBeNull()
    expect(parseAnswerAddress(`${tooLong}[0]/2.1.1`)).toBeNull()
    expect(parseAnswerAddress('2.1[1000000]/2.1.1')).toBeNull()
    expect(parseInstanceAddress(`${tooLong}[0]`)).toBeNull()
    expect(() => answerAddress(tooLong)).toThrow(InvalidAddressError)
    expect(() => instanceAddress(tooLong, 0)).toThrow(/is not a group key/)
    expect(() => assertAnswerAddress(`2.1[0]/${tooLong}`)).toThrow(InvalidAddressError)
  })

  it('refuse an address of a megabyte without reading it as one', () => {
    const huge = `1.${'a'.repeat(1_000_000)}`
    expect(parseAnswerAddress(huge)).toBeNull()
    expect(parseAnswerAddress(`${huge}[0]/2.1.1`)).toBeNull()
    expect(parseInstanceAddress(`${huge}[0]`)).toBeNull()
  })
})

describe('the key patterns', () => {
  it('accept task ids and answer keys, and nothing that could reach a prototype', () => {
    for (const id of ['0', '0.1', '2.2A.1', '5.A.grp-gediend']) {
      expect(TASK_ID_PATTERN.test(id)).toBe(true)
      expect(ANSWER_KEY_PATTERN.test(id)).toBe(true)
      expect(ANSWER_KEY_PATTERN.test(`${id}[4]`)).toBe(true)
      expect(TASK_ID_PATTERN.test(`${id}[4]`)).toBe(false)
    }
    for (const key of ['__proto__', 'constructor', 'prototype', 'toString', '', '.1', '1.', '1[a]']) {
      expect(ANSWER_KEY_PATTERN.test(key)).toBe(false)
    }
  })
})
