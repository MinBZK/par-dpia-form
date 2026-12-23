// The examples and number samples come from RFC 8785 itself (sections 3.2.2,
// 3.2.3 and appendix B), so the function is held to the standard and not to
// its own output.
import { describe, it, expect } from 'vitest'
import { canonicalJson } from '../src/utils/canonicalJson.js'

// An IEEE 754 double from its sixteen hex digits, as appendix B lists them.
function double(hex: string): number {
  const bytes = Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16))
  return new DataView(bytes.buffer).getFloat64(0)
}

describe('canonicalJson (RFC 8785)', () => {
  it('serialises the sample of section 3.2.2 to the bytes of section 3.2.4', () => {
    const sample = JSON.parse(String.raw`{
      "numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
      "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/",
      "literals": [null, true, false]
    }`)

    const canonical = canonicalJson(sample)

    expect(canonical).toBe(
      String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`,
    )
    expect(Buffer.from(canonical, 'utf8').toString('hex')).toBe([
      '7b226c69746572616c73223a5b6e756c6c2c7472',
      '75652c66616c73655d2c226e756d62657273223a',
      '5b3333333333333333332e333333333333332c31',
      '652b33302c342e352c302e3030322c31652d3237',
      '5d2c22737472696e67223a22e282ac245c753030',
      '30665c6e4127425c225c5c5c5c5c222f227d',
    ].join(''))
  })

  it('sorts property names by UTF-16 code units, as in section 3.2.3', () => {
    const sample = JSON.parse(String.raw`{
      "\u20ac": "Euro Sign",
      "\r": "Carriage Return",
      "\ufb33": "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      "\ud83d\ude00": "Emoji: Grinning Face",
      "\u0080": "Control",
      "\u00f6": "Latin Small Letter O With Diaeresis"
    }`)

    // Read from the text: a parsed object would list the key "1" first.
    const valuesInOrder = [...canonicalJson(sample).matchAll(/:"([^"]+)"/g)].map(match => match[1])

    expect(valuesInOrder).toEqual([
      'Carriage Return',
      'One',
      'Control',
      'Latin Small Letter O With Diaeresis',
      'Euro Sign',
      'Emoji: Grinning Face',
      'Hebrew Letter Dalet With Dagesh',
    ])
  })

  it('sorts nested objects too and keeps the order of arrays', () => {
    expect(canonicalJson({ b: [{ z: 1, a: 2 }, 'x', 3], a: { d: null, c: true } }))
      .toBe('{"a":{"c":true,"d":null},"b":[{"a":2,"z":1},"x",3]}')
  })

  it.each([
    ['0000000000000000', '0'],
    ['8000000000000000', '0'],
    ['0000000000000001', '5e-324'],
    ['8000000000000001', '-5e-324'],
    ['7fefffffffffffff', '1.7976931348623157e+308'],
    ['ffefffffffffffff', '-1.7976931348623157e+308'],
    ['4340000000000000', '9007199254740992'],
    ['c340000000000000', '-9007199254740992'],
    ['4430000000000000', '295147905179352830000'],
    ['44b52d02c7e14af5', '9.999999999999997e+22'],
    ['44b52d02c7e14af6', '1e+23'],
    ['44b52d02c7e14af7', '1.0000000000000001e+23'],
    ['444b1ae4d6e2ef4e', '999999999999999700000'],
    ['444b1ae4d6e2ef4f', '999999999999999900000'],
    ['444b1ae4d6e2ef50', '1e+21'],
    ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'],
    ['3eb0c6f7a0b5ed8d', '0.000001'],
    ['41b3de4355555553', '333333333.3333332'],
    ['41b3de4355555554', '333333333.33333325'],
    ['41b3de4355555555', '333333333.3333333'],
    ['41b3de4355555556', '333333333.3333334'],
    ['41b3de4355555557', '333333333.33333343'],
    ['becbf647612f3696', '-0.0000033333333333333333'],
    ['43143ff3c1cb0959', '1424953923781206.2'],
  ])('serialises the double %s as %s (appendix B)', (hex, expected) => {
    expect(canonicalJson(double(hex))).toBe(expected)
  })

  it.each([
    ['NaN', double('7fffffffffffffff')],
    ['Infinity', double('7ff0000000000000')],
    ['-Infinity', -Infinity],
  ])('refuses %s, which JSON cannot hold', (_name, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError)
  })

  it('escapes control characters and nothing else', () => {
    expect(canonicalJson('\u0000\u0001\b\t\n\u000b\f\r\u001f')).toBe(String.raw`"\u0000\u0001\b\t\n\u000b\f\r\u001f"`)
    expect(canonicalJson('\u007f\u2028\u2029<é>/日本')).toBe('"\u007f\u2028\u2029<é>/日本"')
  })

  it('refuses a lone surrogate in a value and in a property name', () => {
    expect(() => canonicalJson('half \ud83d')).toThrow(TypeError)
    expect(() => canonicalJson({ ['\ude00']: 1 })).toThrow(TypeError)
    expect(canonicalJson('whole \ud83d\ude00')).toBe('"whole 😀"')
  })

  it.each([
    ['undefined', undefined],
    ['a function', () => 1],
    ['a symbol', Symbol('s')],
    ['a bigint', 1n],
  ])('refuses %s, which is not JSON', (_name, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError)
    expect(() => canonicalJson({ nested: [value] })).toThrow(TypeError)
  })

  it('gives one form for a value however it was built', () => {
    const first = { a: 1, b: { c: [1, 2], d: 'x' } }
    const second = { b: { d: 'x', c: [1, 2] }, a: 1 }
    expect(canonicalJson(first)).toBe(canonicalJson(second))
    expect(canonicalJson({})).toBe('{}')
    expect(canonicalJson([])).toBe('[]')
  })
})
