import { describe, expect, it } from 'vitest'
import { InvalidStateError } from '../../src/errors.js'
import {
  MAX_JSON_DEPTH,
  compare,
  docJson,
  isAnswerObject,
  isJson,
  isPlainObject,
  jsonEqual,
  toWellFormed,
} from '../../src/json.js'

/** A string inside `depth` arrays and objects, in turn. */
function nested(depth: number): unknown {
  let value: unknown = 'bodem'
  for (let level = 0; level < depth; level++) value = level % 2 === 0 ? [value] : { a: value }
  return value
}

describe('isPlainObject', () => {
  it('accepts object literals and objects without a prototype', () => {
    expect(isPlainObject({})).toBe(true)
    expect(isPlainObject({ a: 1 })).toBe(true)
    expect(isPlainObject(Object.create(null))).toBe(true)
    expect(isPlainObject(JSON.parse('{"__proto__": {"a": 1}}'))).toBe(true)
  })

  it.each([null, undefined, 1, 'x', true, [], [1], new Date(0), new Map(), new (class Thing {})(), () => 1])(
    'refuses %j',
    (value) => {
      expect(isPlainObject(value)).toBe(false)
    },
  )

  it('refuses an object whose prototype was replaced', () => {
    expect(isPlainObject(Object.create({ inherited: true }))).toBe(false)
  })
})

describe('isAnswerObject', () => {
  it('accepts an object with a value of its own, whatever the value is', () => {
    expect(isAnswerObject({ value: 'ja' })).toBe(true)
    expect(isAnswerObject({ value: null, lastEditedAt: '2026-01-01T00:00:00.000Z' })).toBe(true)
    expect(isAnswerObject({ value: undefined })).toBe(true)
  })

  it.each([
    null,
    3,
    'value',
    ['value'],
    {},
    { note: 'x' },
    Object.create({ value: 'geerfd' }),
    new Map([['value', 1]]),
  ])('refuses %j', (item) => {
    expect(isAnswerObject(item)).toBe(false)
  })
})

describe('toWellFormed', () => {
  it('leaves well-formed text alone, emoji included', () => {
    for (const text of ['', 'gewoon', 'a😀b', '👨‍👩‍👧', 'e\u0301', '\uFFFD']) expect(toWellFormed(text)).toBe(text)
  })

  it('replaces each lone surrogate and keeps the length', () => {
    expect(toWellFormed('a\uD83Db')).toBe('a\uFFFDb')
    expect(toWellFormed('\uDE00')).toBe('\uFFFD')
    expect(toWellFormed('\uDE00\uD83D')).toBe('\uFFFD\uFFFD')
    expect(toWellFormed('😀\uD83D😀')).toBe('😀\uFFFD😀')
  })
})

describe('docJson', () => {
  it('copies JSON deeply', () => {
    const source = { a: [1, 'two', null, true, { b: -0.5 }], c: { d: '' } }
    const copy = docJson(source)
    expect(copy).toEqual(source)
    expect(copy).not.toBe(source)
    expect((copy as { a: unknown[] }).a).not.toBe(source.a)
    expect((copy as { c: unknown }).c).not.toBe(source.c)
  })

  it('turns an object without a prototype into a plain one', () => {
    const bare = Object.assign(Object.create(null), { a: Object.assign(Object.create(null), { b: 1 }) })
    const copy = docJson(bare) as { a: object }
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(copy.a)).toBe(Object.prototype)
    expect(copy).toEqual({ a: { b: 1 } })
  })

  it('makes strings and keys well formed', () => {
    expect(docJson({ 'k\uD83D': ['v\uDE00', '😀'] })).toEqual({ 'k\uFFFD': ['v\uFFFD', '😀'] })
  })

  it('drops a key that has no value, as JSON.stringify does', () => {
    expect(docJson({ a: 1, b: undefined })).toEqual({ a: 1 })
    expect(Object.keys(docJson({ a: 1, b: undefined }) as object)).toEqual(['a'])
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('refuses the number %j', (value) => {
    expect(() => docJson({ a: [value] })).toThrow(new InvalidStateError('the state holds a number that is not finite'))
  })

  it.each([undefined, 1n, () => 1, Symbol('x'), new Date(0), new Map(), new Uint8Array(2)])('refuses %o', (value) => {
    expect(() => docJson(value)).toThrow(new InvalidStateError('the state holds a value that is not JSON'))
    expect(() => docJson([value])).toThrow(InvalidStateError)
    expect(() => docJson({ nested: { value: [value] } })).toThrow(InvalidStateError)
  })

  it('refuses a "__proto__" key, which a replica would decode as a prototype', () => {
    const parsed = JSON.parse('{"value": {"__proto__": {"polluted": true}}}')
    expect(() => docJson(parsed)).toThrow(new InvalidStateError('"__proto__" cannot be a key in the state'))
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('copies a value nested 16 levels deep and refuses one level more', () => {
    expect(MAX_JSON_DEPTH).toBe(16)
    expect(docJson(nested(16))).toEqual(nested(16))
    for (const depth of [17, 18, 3000, 100_000]) {
      expect(() => docJson(nested(depth))).toThrow(
        new InvalidStateError('the state holds a value nested deeper than 16 levels'),
      )
    }
  })

  it('names what is not JSON as that, also at the deepest level', () => {
    let value: unknown = new Date(0)
    for (let level = 0; level < 16; level++) value = [value]
    expect(() => docJson(value)).toThrow(new InvalidStateError('the state holds a value that is not JSON'))
  })
})

describe('isJson', () => {
  it.each([null, '', 'x', true, false, 0, -1.5, [], [1, ['a', null]], {}, { a: { b: [1] } }, Object.create(null)])(
    'accepts %j',
    (value) => {
      expect(isJson(value)).toBe(true)
    },
  )

  it.each([
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    1n,
    () => 1,
    new Date(0),
    new Uint8Array(1),
    [undefined],
    { a: undefined },
    { a: [new Map()] },
  ])('refuses %o', (value) => {
    expect(isJson(value)).toBe(false)
  })

  it('refuses an object with a "__proto__" key of its own', () => {
    expect(isJson(JSON.parse('{"__proto__": 1}'))).toBe(false)
    expect(isJson(JSON.parse('{"a": {"__proto__": {}}}'))).toBe(false)
  })

  it('accepts a value nested 16 levels deep and refuses one level more, without running out of stack', () => {
    expect(isJson(nested(16))).toBe(true)
    for (const depth of [17, 18, 3000, 100_000]) expect(isJson(nested(depth))).toBe(false)
  })

  it('agrees with docJson on where the limit is, for arrays and for objects', () => {
    for (const wrap of [(inner: unknown) => [inner], (inner: unknown) => ({ a: inner })]) {
      let value: unknown = null
      for (let level = 0; level < 16; level++) value = wrap(value)
      expect(isJson(value)).toBe(true)
      expect(() => docJson(value)).not.toThrow()
      expect(isJson(wrap(value))).toBe(false)
      expect(() => docJson(wrap(value))).toThrow(InvalidStateError)
    }
  })

  it('does not count the items of a list as depth', () => {
    expect(isJson(Array.from({ length: 1000 }, (_item, at) => [at, { a: [at] }]))).toBe(true)
  })
})

describe('jsonEqual', () => {
  it('compares by content', () => {
    expect(jsonEqual('a', 'a')).toBe(true)
    expect(jsonEqual(null, null)).toBe(true)
    expect(jsonEqual([1, [2, { a: null }]], [1, [2, { a: null }]])).toBe(true)
    expect(jsonEqual({ a: 1, b: [true] }, { b: [true], a: 1 })).toBe(true)
  })

  it.each([
    ['a', 'b'],
    [1, '1'],
    [null, {}],
    [{}, null],
    [0, null],
    [[], {}],
    [{}, []],
    [[1], [1, 2]],
    [
      [1, 2],
      [1, 3],
    ],
    [{ a: 1 }, { a: 1, b: 2 }],
    [{ a: 1 }, { b: 1 }],
    [{ a: 1 }, { a: 2 }],
    [{ a: undefined as unknown as null }, { b: undefined as unknown as null }],
  ])('tells %j and %j apart', (a, b) => {
    expect(jsonEqual(a, b)).toBe(false)
  })
})

describe('compare', () => {
  it('orders by code unit', () => {
    expect(compare('a', 'a')).toBe(0)
    expect(compare('a', 'b')).toBe(-1)
    expect(compare('b', 'a')).toBe(1)
    expect(['2.1', '10.1', '2.1[0]', '2.10', '2.1.a'].sort(compare)).toEqual(['10.1', '2.1', '2.1.a', '2.10', '2.1[0]'])
  })
})
