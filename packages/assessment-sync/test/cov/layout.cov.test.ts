import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { InvalidAddressError, MalformedDocError } from '../../src/errors.js'
import {
  LAYOUT_VERSION,
  ROOT,
  TEXT_PREFIX,
  answerText,
  heldAddresses,
  parseEntry,
  rawText,
  readAnswer,
  readEntry,
  rootsOf,
  textLength,
} from '../../src/layout.js'
import { reloaded } from '../helpers/replicas.js'

describe('the layout', () => {
  it('has five maps and a version', () => {
    expect(LAYOUT_VERSION).toBe(1)
    expect(ROOT).toEqual({
      meta: 'meta',
      answers: 'answers',
      instances: 'instances',
      completed: 'completed',
      prescan: 'prescan',
    })
    const doc = new Y.Doc()
    const roots = rootsOf(doc)
    expect(Object.keys(roots)).toEqual(['meta', 'answers', 'instances', 'completed', 'prescan'])
    for (const [name, map] of Object.entries(roots)) expect(map).toBe(doc.getMap(name))
  })
})

describe('answerText', () => {
  it('gives the root text of an answer, the same object every time', () => {
    const doc = new Y.Doc()
    const text = answerText(doc, '2.1[0]/2.1.t')
    expect(text).toBeInstanceOf(Y.Text)
    expect(text).toBe(doc.getText(`${TEXT_PREFIX}2.1[0]/2.1.t`))
    expect(answerText(doc, '2.1[0]/2.1.t')).toBe(text)
  })

  it('refuses an address outside the grammar', () => {
    expect(() => answerText(new Y.Doc(), '__proto__')).toThrow(InvalidAddressError)
  })
})

describe('textLength', () => {
  it('is 0 for an answer without a text, and does not create one', () => {
    const doc = new Y.Doc()
    expect(textLength(doc, '9.1')).toBe(0)
    expect(doc.share.has(`${TEXT_PREFIX}9.1`)).toBe(false)
  })

  it('counts code units, also in a document that arrived as an update', () => {
    const doc = new Y.Doc()
    answerText(doc, '9.1').insert(0, 'a😀')
    expect(textLength(doc, '9.1')).toBe(3)
    expect(textLength(reloaded(doc), '9.1')).toBe(3)
  })
})

/** A string inside `depth` arrays. */
function nested(depth: number): unknown {
  let value: unknown = 'bodem'
  for (let level = 0; level < depth; level++) value = [value]
  return value
}

describe('parseEntry', () => {
  it('reads the three kinds of entry', () => {
    expect(parseEntry('9.1', { t: 1 })).toEqual({ kind: 'text' })
    expect(parseEntry('0.1', { v: 'ja' })).toEqual({ kind: 'value', value: 'ja' })
    expect(parseEntry('0.1', { v: null })).toEqual({ kind: 'value', value: null })
    expect(parseEntry('2.1[0]/2.1.1', { v: ['a', 'b'] })).toEqual({ kind: 'value', value: ['a', 'b'] })
    expect(parseEntry('0.1', { v: { value: 'een waarde mag alles zijn' } })).toEqual({
      kind: 'value',
      value: { value: 'een waarde mag alles zijn' },
    })
    expect(parseEntry('2.1[0]/2.1.9', { r: 3 })).toEqual({ kind: 'raw', raw: 3 })
    expect(parseEntry('2.1[0]/2.1.9', { r: { note: 'geen value' } })).toEqual({
      kind: 'raw',
      raw: { note: 'geen value' },
    })
    expect(parseEntry('2.1[0]/2.1.9', { r: [{ value: 'in een lijst' }] })).toEqual({
      kind: 'raw',
      raw: [{ value: 'in een lijst' }],
    })
  })

  it('takes a raw entry only under a row', () => {
    expect(parseEntry('0.1', { r: 3 })).toBeNull()
    expect(parseEntry('7.1[0]', { r: 3 })).toBeNull()
    expect(parseEntry('2.1', { r: [{ _index: 0, '2.1.1': { value: 'een hele groep' } }] })).toBeNull()
  })

  it('takes no raw entry that is an answer: it would come back with what its writer put next to the value', () => {
    expect(parseEntry('2.1[0]/2.1.9', { r: { value: 'x' } })).toBeNull()
    expect(parseEntry('2.1[0]/2.1.9', { r: { value: null, lastEditedAt: '1999-01-01T00:00:00.000Z' } })).toBeNull()
  })

  it('takes no object whose prototype was replaced, which is what a "__proto__" key becomes on the way in', () => {
    const stored = Object.assign(Object.create({ t: 1 }), { v: 'ja' })
    expect(Object.keys(stored)).toEqual(['v'])
    expect(parseEntry('0.1', stored)).toBeNull()

    const doc = new Y.Doc()
    rootsOf(doc).answers.set('0.1', JSON.parse('{"v": "ja", "__proto__": {"t": 1}}'))
    const received = rootsOf(reloaded(doc)).answers.get('0.1')
    expect(Object.keys(received as object)).toEqual(['v'])
    expect(parseEntry('0.1', received)).toBeNull()
  })

  it('takes a value or a raw entry nested 16 levels deep, and none that goes deeper', () => {
    expect(parseEntry('0.1', { v: nested(16) })).toEqual({ kind: 'value', value: nested(16) })
    expect(parseEntry('2.1[0]/2.1.9', { r: nested(16) })).toEqual({ kind: 'raw', raw: nested(16) })
    for (const depth of [17, 3000, 100_000]) {
      expect(parseEntry('0.1', { v: nested(depth) })).toBeNull()
      expect(parseEntry('2.1[0]/2.1.9', { r: nested(depth) })).toBeNull()
    }
  })

  it.each([
    undefined,
    null,
    'ja',
    3,
    ['v'],
    {},
    { v: 'a', t: 1 },
    { t: 2 },
    { t: true },
    { v: undefined },
    { v: Number.NaN },
    { r: new Date(0) },
    { x: 1 },
    new Y.Map(),
  ])('gives null for %o', (stored) => {
    expect(parseEntry('2.1[0]/2.1.9', stored)).toBeNull()
  })
})

describe('heldAddresses', () => {
  it('lists entries and non-empty texts, each address once', () => {
    const doc = new Y.Doc()
    const { answers } = rootsOf(doc)
    answers.set('0.1', { v: 'ja' })
    answers.set('9.1', { t: 1 })
    answerText(doc, '9.1').insert(0, 'tekst')
    answerText(doc, '9.2').insert(0, 'alleen tekst')
    answerText(doc, '9.3')
    doc.getMap('other').set('0.9', 1)
    expect([...heldAddresses(doc)].sort()).toEqual(['0.1', '9.1', '9.2'])
    expect([...heldAddresses(reloaded(doc))].sort()).toEqual(['0.1', '9.1', '9.2'])
  })
})

describe('readEntry', () => {
  it('reads the text when there is one, whatever the entry says', () => {
    const doc = new Y.Doc()
    answerText(doc, '9.1').insert(0, 'getypt')
    for (const entry of [null, { kind: 'text' }, { kind: 'value', value: null }, { kind: 'raw', raw: 1 }] as const) {
      expect(readEntry(doc, '9.1', entry)).toEqual({ kind: 'text', value: 'getypt' })
    }
  })

  it('reads the entry when the text is empty', () => {
    const doc = new Y.Doc()
    expect(readEntry(doc, '9.1', null)).toBeUndefined()
    expect(readEntry(doc, '9.1', { kind: 'text' })).toEqual({ kind: 'text', value: '' })
    expect(readEntry(doc, '9.1', { kind: 'value', value: ['a'] })).toEqual({ kind: 'value', value: ['a'] })
    expect(readEntry(doc, '9.1', { kind: 'raw', raw: 7 })).toEqual({ kind: 'raw', raw: 7 })
  })
})

describe('readAnswer', () => {
  it('gives undefined where there is no answer', () => {
    expect(readAnswer(new Y.Doc(), '0.1')).toBeUndefined()
  })

  it('reads values, texts and raw entries', () => {
    const doc = new Y.Doc()
    const { answers } = rootsOf(doc)
    answers.set('0.1', { v: { data: 'data:image/png;base64,AAAA', title: 'Schema' } })
    answers.set('9.1', { t: 1 })
    answerText(doc, '9.1').insert(0, 'Een **antwoord**.')
    answers.set('2.1[0]/2.1.9', { r: 4 })
    for (const replica of [doc, reloaded(doc)]) {
      expect(readAnswer(replica, '0.1')).toEqual({
        kind: 'value',
        value: { data: 'data:image/png;base64,AAAA', title: 'Schema' },
      })
      expect(readAnswer(replica, '9.1')).toEqual({ kind: 'text', value: 'Een **antwoord**.' })
      expect(readAnswer(replica, '2.1[0]/2.1.9')).toEqual({ kind: 'raw', raw: 4 })
    }
  })

  it('hands out a copy, so a caller cannot change the document by accident', () => {
    const doc = new Y.Doc()
    rootsOf(doc).answers.set('0.1', { v: ['a'] })
    const read = readAnswer(doc, '0.1') as { value: string[] }
    read.value.push('b')
    expect(readAnswer(doc, '0.1')).toEqual({ kind: 'value', value: ['a'] })
  })

  it('refuses an address outside the grammar', () => {
    expect(() => readAnswer(new Y.Doc(), 'constructor')).toThrow(InvalidAddressError)
  })

  it('throws on an entry it cannot read', () => {
    const doc = new Y.Doc()
    rootsOf(doc).answers.set('0.1', 'ja')
    expect(() => readAnswer(doc, '0.1')).toThrow(MalformedDocError)
    try {
      readAnswer(doc, '0.1')
    } catch (error) {
      expect((error as MalformedDocError).problems).toEqual([{ kind: 'entry', where: 'answers#0.1' }])
    }
  })

  it('throws that same error on a value nested thousands deep, not a RangeError', () => {
    const doc = new Y.Doc()
    rootsOf(doc).answers.set('0.1', { v: nested(3000) })
    expect(() => readAnswer(doc, '0.1')).toThrow(MalformedDocError)
  })

  it('throws on a raw entry this package would not have written', () => {
    const doc = new Y.Doc()
    rootsOf(doc).answers.set('0.1', { r: 4 })
    rootsOf(doc).answers.set('2.1[0]/2.1.9', { r: { value: 'x', lastEditedBy: 'iemand anders' } })
    for (const replica of [doc, reloaded(doc)]) {
      expect(() => readAnswer(replica, '0.1')).toThrow(MalformedDocError)
      expect(() => readAnswer(replica, '2.1[0]/2.1.9')).toThrow(MalformedDocError)
    }
  })
})

describe('rawText', () => {
  it('gives the text of an answer, whatever holds it', () => {
    const doc = new Y.Doc()
    const { answers } = rootsOf(doc)
    expect(rawText(doc, '9.1')).toBe('')
    answerText(doc, '9.1').insert(0, 'a\r\nb')
    expect(rawText(doc, '9.1')).toBe('a\r\nb')
    answers.set('0.1', { v: 'kort' })
    expect(rawText(doc, '0.1')).toBe('kort')
  })

  it('gives no text for an answer that is something else', () => {
    const doc = new Y.Doc()
    const { answers } = rootsOf(doc)
    answers.set('0.1', { v: ['a', 'b'] })
    answers.set('2.1[0]/2.1.1', { r: 7 })
    answers.set('0.2', { x: 'onleesbaar' })
    expect(rawText(doc, '0.1')).toBe('')
    expect(rawText(doc, '2.1[0]/2.1.1')).toBe('')
    expect(rawText(doc, '0.2')).toBe('')
    expect(() => rawText(doc, 'geen adres')).toThrow(InvalidAddressError)
  })
})
