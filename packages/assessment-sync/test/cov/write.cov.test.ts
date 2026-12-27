import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { orphansOf } from '../../src/check.js'
import { InvalidAddressError, InvalidStateError } from '../../src/errors.js'
import { answerText, readAnswer, rootsOf } from '../../src/layout.js'
import { applyStateToDoc, docFromState } from '../../src/translate.js'
import {
  addInstance,
  editText,
  putRaw,
  removeAnswer,
  removeInstance,
  setCompleted,
  setText,
  setValue,
  typeInText,
} from '../../src/write.js'
import { reloaded } from '../helpers/replicas.js'
import { answer, isText, stateOf } from '../helpers/states.js'

const transactions = (doc: Y.Doc): { count: number } => {
  const seen = { count: 0 }
  doc.on('afterTransaction', (transaction: Y.Transaction) => {
    if (transaction.changed.size > 0) seen.count++
  })
  return seen
}

describe('setValue', () => {
  it('stores a value and reports whether anything changed', () => {
    const doc = new Y.Doc()
    expect(setValue(doc, '1.2', 'ja')).toBe(true)
    expect(setValue(doc, '1.2', 'ja')).toBe(false)
    expect(setValue(doc, '1.2', 'nee')).toBe(true)
    expect(setValue(doc, '1.3', ['a', 'b'])).toBe(true)
    expect(setValue(doc, '1.3', ['a', 'b'])).toBe(false)
    expect(setValue(doc, '1.4', null)).toBe(true)
    expect(setValue(doc, '1.4', null)).toBe(false)
    expect(readAnswer(reloaded(doc), '1.2')).toEqual({ kind: 'value', value: 'nee' })
    expect(readAnswer(reloaded(doc), '1.3')).toEqual({ kind: 'value', value: ['a', 'b'] })
    expect(readAnswer(reloaded(doc), '1.4')).toEqual({ kind: 'value', value: null })
  })

  it('writes nothing at all when the value is already there', () => {
    const doc = new Y.Doc()
    setValue(doc, '1.2', { data: 'data:image/png;base64,AAAA' })
    const seen = transactions(doc)
    setValue(doc, '1.2', { data: 'data:image/png;base64,AAAA' })
    expect(seen.count).toBe(0)
  })

  it('keeps its own copy of what it was given', () => {
    const doc = new Y.Doc()
    const value = ['a']
    setValue(doc, '1.3', value)
    value.push('b')
    expect(readAnswer(doc, '1.3')).toEqual({ kind: 'value', value: ['a'] })
  })

  it('replaces a text, a raw entry and an entry it cannot read', () => {
    const doc = new Y.Doc()
    setText(doc, '9.1', 'tekst')
    expect(setValue(doc, '9.1', null)).toBe(true)
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'value', value: null })
    expect(answerText(doc, '9.1').toString()).toBe('')

    rootsOf(doc).answers.set('2.1[0]/2.1.9', { r: 1 })
    expect(setValue(doc, '2.1[0]/2.1.9', 1)).toBe(true)
    expect(readAnswer(doc, '2.1[0]/2.1.9')).toEqual({ kind: 'value', value: 1 })

    rootsOf(doc).answers.set('1.5', 'kapot')
    expect(setValue(doc, '1.5', 'heel')).toBe(true)
    expect(readAnswer(doc, '1.5')).toEqual({ kind: 'value', value: 'heel' })
  })

  it('clears a stray text even when the value itself is unchanged', () => {
    const doc = new Y.Doc()
    setValue(doc, '9.1', null)
    answerText(doc, '9.1').insert(0, 'los')
    expect(setValue(doc, '9.1', null)).toBe(true)
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'value', value: null })
  })

  it('refuses a bad address or a value that is not JSON, before it writes', () => {
    const doc = new Y.Doc()
    const seen = transactions(doc)
    expect(() => setValue(doc, 'x', 'ja')).toThrow(InvalidAddressError)
    expect(() => setValue(doc, `1.${'a'.repeat(127)}`, 'ja')).toThrow(InvalidAddressError)
    expect(() => setValue(doc, '2.1[1000000]/2.1.1', 'ja')).toThrow(InvalidAddressError)
    expect(() => setValue(doc, '1.2', new Date(0) as never)).toThrow(InvalidStateError)
    expect(seen.count).toBe(0)
  })

  it('refuses a value nested deeper than 16 levels, however deep, before it writes', () => {
    const doc = new Y.Doc()
    const seen = transactions(doc)
    for (const depth of [17, 100_000]) {
      let value: unknown = 'bodem'
      for (let level = 0; level < depth; level++) value = [value]
      expect(() => setValue(doc, '1.2', value as never)).toThrow(
        new InvalidStateError('the state holds a value nested deeper than 16 levels'),
      )
    }
    expect(seen.count).toBe(0)
  })
})

describe('a write under a row', () => {
  it('adds the marker of the row when the document has none, in the same transaction', () => {
    for (const write of [setValue, setText]) {
      const doc = new Y.Doc()
      const seen = transactions(doc)
      expect(write(doc, '2.1[0]/2.1.1', 'eerste rij')).toBe(true)
      expect(seen.count).toBe(1)
      expect(rootsOf(reloaded(doc)).instances.get('2.1[0]')).toBe(true)
      expect(orphansOf(doc)).toEqual([])

      expect(write(doc, '2.1[0]/2.1.1', 'eerste rij')).toBe(false)
      expect(write(doc, '2.1[0]/2.1.2', 'tweede veld')).toBe(true)
      expect(seen.count).toBe(2)
      expect([...rootsOf(doc).instances.keys()]).toEqual(['2.1[0]'])
    }
  })

  it('leaves the marker alone when the row has one', () => {
    const doc = new Y.Doc()
    addInstance(doc, '2.1', 3)
    const markers: unknown[] = []
    rootsOf(doc).instances.observe((event) => markers.push(...event.keysChanged))
    setValue(doc, '2.1[3]/2.1.1', 'kort')
    setText(doc, '2.1[3]/2.1.t', 'lang')
    expect(markers).toEqual([])
  })

  it('adopts an answer that was left without a row: the marker is the only write', () => {
    for (const write of [setValue, setText]) {
      const doc = new Y.Doc()
      write(doc, '2.1[4]/2.1.1', 'wees')
      rootsOf(doc).instances.delete('2.1[4]')
      expect(orphansOf(doc)).toEqual(['2.1[4]/2.1.1'])

      const changed: unknown[] = []
      doc.on('afterTransaction', (transaction: Y.Transaction) => changed.push(...transaction.changed.keys()))
      expect(write(doc, '2.1[4]/2.1.1', 'wees')).toBe(true)
      expect(changed).toEqual([rootsOf(doc).instances])
      expect(orphansOf(doc)).toEqual([])
    }
  })

  it('names the row by the group as it is written, an index of its own included', () => {
    const doc = new Y.Doc()
    setValue(doc, '2.1[1][0]/2.1.5[2]', 'diep')
    expect([...rootsOf(doc).instances.keys()]).toEqual(['2.1[1][0]'])
  })

  it('adds no marker for the answer of a row itself, which can also be a loose answer', () => {
    const doc = new Y.Doc()
    setValue(doc, '7.1[0]', 'een herhaalbare vraag zonder deelvragen')
    setText(doc, '2.1.t[3]', 'een los antwoord uit een herbouwde versie')
    setValue(doc, '0.1', 'buiten elke rij')
    expect(rootsOf(doc).instances.size).toBe(0)
  })

  it('adds no marker when it refuses the write', () => {
    const doc = new Y.Doc()
    expect(() => setValue(doc, '2.1[0]/2.1.1', new Date(0) as never)).toThrow(InvalidStateError)
    expect(() => setText(doc, '2.1[0]/', 'x')).toThrow(InvalidAddressError)
    expect(rootsOf(doc).instances.size).toBe(0)
  })
})

describe('setText', () => {
  it('creates a text answer and edits it with small changes', () => {
    const doc = new Y.Doc()
    expect(setText(doc, '9.1', 'De verwerking is noodzakelijk.')).toBe(true)
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'De verwerking is noodzakelijk.' })

    const sizes: number[] = []
    doc.on('update', (update: Uint8Array) => sizes.push(update.length))
    expect(setText(doc, '9.1', 'De verwerking is strikt noodzakelijk.')).toBe(true)
    expect(setText(doc, '9.1', 'De verwerking is **strikt** noodzakelijk.')).toBe(true)
    expect(setText(doc, '9.1', 'De verwerking is **strikt** noodzakelijk.')).toBe(false)
    expect(setText(doc, '9.1', 'De verwerking is noodzakelijk.')).toBe(true)
    expect(sizes).toHaveLength(3)
    for (const size of sizes) expect(size).toBeLessThan(60)
    expect(readAnswer(reloaded(doc), '9.1')).toEqual({ kind: 'text', value: 'De verwerking is noodzakelijk.' })
  })

  it('keeps an empty text answer apart from no answer', () => {
    const doc = new Y.Doc()
    expect(setText(doc, '9.1', '')).toBe(true)
    expect(setText(doc, '9.1', '')).toBe(false)
    expect(readAnswer(reloaded(doc), '9.1')).toEqual({ kind: 'text', value: '' })
    expect(readAnswer(doc, '9.2')).toBeUndefined()
  })

  it('turns an empty value into text', () => {
    for (const empty of [null, '']) {
      const doc = new Y.Doc()
      setValue(doc, '9.1', empty)
      expect(setText(doc, '9.1', 'nu tekst')).toBe(true)
      expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'nu tekst' })
      expect(answerText(doc, '9.1').toString()).toBe('nu tekst')
    }
  })

  it('leaves a value with content a value, overwritten as a whole', () => {
    const doc = new Y.Doc()
    setValue(doc, '9.1', 'bestaand')
    expect(setText(doc, '9.1', 'bestaand en meer')).toBe(true)
    expect(setText(doc, '9.1', 'bestaand en meer')).toBe(false)
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'value', value: 'bestaand en meer' })
    expect(answerText(doc, '9.1').toString()).toBe('')

    setValue(doc, '9.2', ['a'])
    expect(setText(doc, '9.2', 'tekst')).toBe(true)
    expect(readAnswer(doc, '9.2')).toEqual({ kind: 'value', value: 'tekst' })

    rootsOf(doc).answers.set('2.1[0]/2.1.9', { r: 1 })
    expect(setText(doc, '2.1[0]/2.1.9', 'tekst')).toBe(true)
    expect(readAnswer(doc, '2.1[0]/2.1.9')).toEqual({ kind: 'value', value: 'tekst' })

    rootsOf(doc).answers.set('1.5', 'kapot')
    expect(setText(doc, '1.5', 'heel')).toBe(true)
    expect(readAnswer(doc, '1.5')).toEqual({ kind: 'value', value: 'heel' })
  })

  it('turns a value with content into text when the new text is empty: nothing is copied', () => {
    const doc = new Y.Doc()
    setValue(doc, '9.1', ['a'])
    expect(setText(doc, '9.1', '')).toBe(true)
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: '' })
    expect(setText(doc, '9.1', '')).toBe(false)
    expect(setText(doc, '9.1', 'verder als tekst')).toBe(true)
    expect(answerText(doc, '9.1').toString()).toBe('verder als tekst')
  })

  it('takes over a text that has no entry, and one that sits behind a value', () => {
    const doc = new Y.Doc()
    answerText(doc, '9.1').insert(0, 'los')
    expect(setText(doc, '9.1', 'los en vast')).toBe(true)
    expect(rootsOf(doc).answers.get('9.1')).toEqual({ t: 1 })
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'los en vast' })

    rootsOf(doc).answers.set('9.2', { v: 'verborgen' })
    answerText(doc, '9.2').insert(0, 'zichtbaar')
    expect(setText(doc, '9.2', 'zichtbaar')).toBe(true)
    expect(rootsOf(doc).answers.get('9.2')).toEqual({ t: 1 })
    expect(setText(doc, '9.2', 'zichtbaar')).toBe(false)
  })

  it('replaces a lone surrogate before it reaches the document', () => {
    const doc = new Y.Doc()
    setText(doc, '9.1', 'a\uD83Db')
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'a\uFFFDb' })
    expect(readAnswer(reloaded(doc), '9.1')).toEqual({ kind: 'text', value: 'a\uFFFDb' })
  })

  it('keeps emoji whole through edits and encoding', () => {
    const doc = new Y.Doc()
    setText(doc, '9.1', 'a😀b')
    setText(doc, '9.1', 'a😁b')
    setText(doc, '9.1', 'a😁😀b')
    setText(doc, '9.1', '**a😁**😀b')
    expect(readAnswer(reloaded(doc), '9.1')).toEqual({ kind: 'text', value: '**a😁**😀b' })
  })

  it('refuses a bad address', () => {
    expect(() => setText(new Y.Doc(), '2.1[0]', 'x')).not.toThrow()
    expect(() => setText(new Y.Doc(), '2.1[0]/', 'x')).toThrow(InvalidAddressError)
  })
})

describe('putRaw', () => {
  it('stores what a row holds under a key that is not an answer, once', () => {
    const doc = new Y.Doc()
    expect(putRaw(doc, '2.1[0]/2.1.9', 3)).toBe(true)
    expect(putRaw(doc, '2.1[0]/2.1.9', 3)).toBe(false)
    expect(putRaw(doc, '2.1[0]/2.1.9', 4)).toBe(true)
    expect(readAnswer(reloaded(doc), '2.1[0]/2.1.9')).toEqual({ kind: 'raw', raw: 4 })
  })
})

describe('removeAnswer', () => {
  it('removes a value, a text and a text without an entry', () => {
    const doc = new Y.Doc()
    setValue(doc, '1.2', 'ja')
    setText(doc, '9.1', 'tekst')
    answerText(doc, '9.2').insert(0, 'los')
    expect(removeAnswer(doc, '1.2')).toBe(true)
    expect(removeAnswer(doc, '9.1')).toBe(true)
    expect(removeAnswer(doc, '9.2')).toBe(true)
    for (const address of ['1.2', '9.1', '9.2']) {
      expect(readAnswer(reloaded(doc), address)).toBeUndefined()
      expect(removeAnswer(doc, address)).toBe(false)
    }
  })

  it('removes a text and its entry in one transaction', () => {
    const doc = new Y.Doc()
    setText(doc, '9.1', 'tekst')
    const seen = transactions(doc)
    expect(removeAnswer(doc, '9.1')).toBe(true)
    expect(seen.count).toBe(1)
  })

  it('leaves the marker of the row', () => {
    const doc = new Y.Doc()
    setValue(doc, '2.1[0]/2.1.1', 'kort')
    removeAnswer(doc, '2.1[0]/2.1.1')
    expect([...rootsOf(doc).instances.keys()]).toEqual(['2.1[0]'])
  })

  it('removes an empty text answer', () => {
    const doc = new Y.Doc()
    setText(doc, '9.1', '')
    expect(removeAnswer(doc, '9.1')).toBe(true)
    expect(readAnswer(doc, '9.1')).toBeUndefined()
  })

  it('refuses a bad address', () => {
    expect(() => removeAnswer(new Y.Doc(), '')).toThrow(InvalidAddressError)
  })
})

describe('addInstance and removeInstance', () => {
  it('add a row once', () => {
    const doc = new Y.Doc()
    expect(addInstance(doc, '2.1', 0)).toBe(true)
    expect(addInstance(doc, '2.1', 0)).toBe(false)
    expect(rootsOf(reloaded(doc)).instances.get('2.1[0]')).toBe(true)
  })

  it('remove a row with everything under it, and nothing else', () => {
    const doc = new Y.Doc()
    for (const index of [0, 1, 10]) {
      addInstance(doc, '2.1', index)
      setValue(doc, `2.1[${index}]/2.1.1`, `rij ${index}`)
      setText(doc, `2.1[${index}]/2.1.t`, `toelichting ${index}`)
    }
    answerText(doc, '2.1[1]/2.1.los').insert(0, 'tekst zonder entry')
    setValue(doc, '2.1.1[1]', 'geen kind van de rij')
    setValue(doc, '2.1[10]', 'het antwoord van een andere rij')
    // A group whose key is the address of the row, with a row of its own.
    setValue(doc, '2.1[1][0]/2.1.5', 'onder een andere groep')

    const seen = transactions(doc)
    expect(removeInstance(doc, '2.1', 1)).toBe(true)
    expect(seen.count).toBe(1)
    expect(removeInstance(doc, '2.1', 1)).toBe(false)

    const after = reloaded(doc)
    expect([...rootsOf(after).instances.keys()].sort()).toEqual(['2.1[0]', '2.1[10]', '2.1[1][0]'])
    for (const address of ['2.1[1]/2.1.1', '2.1[1]/2.1.t', '2.1[1]/2.1.los'])
      expect(readAnswer(after, address)).toBeUndefined()
    expect(readAnswer(after, '2.1[0]/2.1.1')).toEqual({ kind: 'value', value: 'rij 0' })
    expect(readAnswer(after, '2.1[10]/2.1.t')).toEqual({ kind: 'text', value: 'toelichting 10' })
    expect(readAnswer(after, '2.1.1[1]')).toEqual({ kind: 'value', value: 'geen kind van de rij' })
    expect(readAnswer(after, '2.1[10]')).toEqual({ kind: 'value', value: 'het antwoord van een andere rij' })
    expect(readAnswer(after, '2.1[1][0]/2.1.5')).toEqual({ kind: 'value', value: 'onder een andere groep' })
  })

  it('remove the answer at the address of the row itself: a repeatable question without sub-questions', () => {
    const doc = new Y.Doc()
    for (const index of [0, 1]) {
      addInstance(doc, '1.actiepunten.tekst', index)
      setText(doc, `1.actiepunten.tekst[${index}]`, `Actiepunt ${index}`)
    }
    expect(removeInstance(doc, '1.actiepunten.tekst', 1)).toBe(true)
    expect(readAnswer(doc, '1.actiepunten.tekst[1]')).toBeUndefined()
    expect(readAnswer(doc, '1.actiepunten.tekst[0]')).toEqual({ kind: 'text', value: 'Actiepunt 0' })
    expect([...rootsOf(doc).instances.keys()]).toEqual(['1.actiepunten.tekst[0]'])

    rootsOf(doc).instances.delete('1.actiepunten.tekst[0]')
    expect(removeInstance(doc, '1.actiepunten.tekst', 0)).toBe(true)
    expect(readAnswer(doc, '1.actiepunten.tekst[0]')).toBeUndefined()
  })

  it('remove what is left of a row that has no marker', () => {
    const doc = new Y.Doc()
    setValue(doc, '2.1[3]/2.1.1', 'wees')
    rootsOf(doc).instances.delete('2.1[3]')
    expect(removeInstance(doc, '2.1', 3)).toBe(true)
    expect(readAnswer(doc, '2.1[3]/2.1.1')).toBeUndefined()
  })

  it('remove a row that has only a marker', () => {
    const doc = new Y.Doc()
    addInstance(doc, '2.1', 2)
    expect(removeInstance(doc, '2.1', 2)).toBe(true)
    expect(rootsOf(doc).instances.size).toBe(0)
  })

  it('refuse a bad group or index', () => {
    expect(() => addInstance(new Y.Doc(), 'x', 0)).toThrow(InvalidAddressError)
    expect(() => removeInstance(new Y.Doc(), '2.1', -1)).toThrow(InvalidAddressError)
  })
})

describe('a row in another row', () => {
  const LINK = '6.1.1[3]/6.1'
  const linkOf = (doc: Y.Doc): unknown => readAnswer(reloaded(doc), LINK)

  it('names the number of the row around it, in one go with its marker', () => {
    const doc = new Y.Doc()
    const seen = transactions(doc)
    expect(addInstance(doc, '6.1.1', 3, { group: '6.1', index: 1 })).toBe(true)
    expect(addInstance(doc, '6.1.1', 3, { group: '6.1', index: 1 })).toBe(false)
    expect(seen.count).toBe(1)
    expect(linkOf(doc)).toEqual({ kind: 'raw', raw: 1 })
  })

  it('goes to another one when it is there already, and stays where it is when none is named', () => {
    const doc = new Y.Doc()
    addInstance(doc, '6.1.1', 3, { group: '6.1', index: 1 })
    expect(addInstance(doc, '6.1.1', 3)).toBe(false)
    expect(linkOf(doc)).toEqual({ kind: 'raw', raw: 1 })
    expect(addInstance(doc, '6.1.1', 3, { group: '6.1', index: 0 })).toBe(true)
    expect(linkOf(doc)).toEqual({ kind: 'raw', raw: 0 })
  })

  it('names nothing when the two have the same number', () => {
    const doc = new Y.Doc()
    addInstance(doc, '6.1.1', 3, { group: '6.1', index: 1 })
    expect(addInstance(doc, '6.1.1', 3, { group: '6.1', index: 3 })).toBe(true)
    expect(addInstance(doc, '6.1.1', 3, { group: '6.1', index: 3 })).toBe(false)
    expect(linkOf(doc)).toBeUndefined()
    setValue(doc, LINK, 'een antwoord')
    expect(addInstance(doc, '6.1.1', 3, { group: '6.1', index: 3 })).toBe(false)
    expect(linkOf(doc)).toEqual({ kind: 'value', value: 'een antwoord' })
  })

  it('is what a document made of a state with that row holds', () => {
    const state = stateOf({
      '6.1': [{ _index: 0 }, { _index: 1 }],
      '6.1.1': [
        { _index: 0, '6.1.1.1': answer('a') },
        { _index: 3, '6.1': 1, '6.1.1.1': answer('b') },
      ],
    })
    const doc = docFromState(stateOf({}), { isText })
    addInstance(doc, '6.1', 0)
    addInstance(doc, '6.1', 1)
    addInstance(doc, '6.1.1', 0, { group: '6.1', index: 0 })
    addInstance(doc, '6.1.1', 3, { group: '6.1', index: 1 })
    setValue(doc, '6.1.1[0]/6.1.1.1', 'a')
    setValue(doc, '6.1.1[3]/6.1.1.1', 'b')
    expect(applyStateToDoc(doc, state, { isText })).toBe(0)
  })

  it('is not added when the row around it cannot be there', () => {
    const doc = new Y.Doc()
    for (const around of [
      { group: 'x', index: 0 },
      { group: '6.1', index: -1 },
    ]) {
      expect(() => addInstance(doc, '6.1.1', 3, around)).toThrow(InvalidAddressError)
    }
    expect(rootsOf(doc).instances.size).toBe(0)
  })
})

describe('setCompleted', () => {
  it('marks a section complete and incomplete', () => {
    const doc = new Y.Doc()
    expect(setCompleted(doc, '1', true)).toBe(true)
    expect(setCompleted(doc, '1', true)).toBe(false)
    expect(setCompleted(doc, '2', false)).toBe(false)
    expect([...rootsOf(reloaded(doc)).completed.keys()]).toEqual(['1'])
    expect(setCompleted(doc, '1', false)).toBe(true)
    expect(rootsOf(reloaded(doc)).completed.size).toBe(0)
  })

  it('refuses what is not a task id', () => {
    expect(() => setCompleted(new Y.Doc(), '1[0]', true)).toThrow(new InvalidAddressError('"1[0]" is not a task id'))
    expect(() => setCompleted(new Y.Doc(), `1.${'a'.repeat(127)}`, true)).toThrow(InvalidAddressError)
  })
})

describe('writers inside a caller transaction', () => {
  it('become one update with the caller origin', () => {
    const doc = new Y.Doc()
    const origins: unknown[] = []
    doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin))
    doc.transact(() => {
      addInstance(doc, '2.1', 0)
      setValue(doc, '2.1[0]/2.1.1', 'E-mailadres')
      setText(doc, '2.1[0]/2.1.t', 'Voor de nieuwsbrief.')
      setCompleted(doc, '2', true)
    }, 'sam')
    expect(origins).toEqual(['sam'])
  })
})

describe('typeInText', () => {
  it('writes what the editor shows against what is stored now', () => {
    const doc = new Y.Doc()
    let shown = ''
    for (const letter of 'abc') {
      shown += letter
      expect(typeInText(doc, '9.1', shown, shown.length)).toBe(true)
    }
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'abc' })
    expect(typeInText(doc, '9.1', shown, 0)).toBe(false)
  })

  it('leaves what the editor does not show as it is stored', () => {
    const doc = new Y.Doc()
    setText(doc, '9.1', 'een\r\ntwee')
    typeInText(doc, '9.1', 'een!\ntwee', 4)
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'een!\r\ntwee' })
  })
})

describe('editText', () => {
  it('writes by position and leaves the rest of the text as it is', () => {
    const doc = new Y.Doc()
    setText(doc, '9.1', 'A B C')
    expect(
      editText(doc, '9.1', [
        { from: 0, to: 1, insert: 'a' },
        { from: 5, to: 5, insert: '!' },
      ]),
    ).toBe(true)
    expect(readAnswer(reloaded(doc), '9.1')).toEqual({ kind: 'text', value: 'a B C!' })
    expect(editText(doc, '9.1', [])).toBe(false)
  })

  it('makes the answer text with its first character, in one update with its row', () => {
    const doc = new Y.Doc()
    const seen = transactions(doc)
    editText(doc, '2.1[0]/2.1.t', [{ from: 0, to: 0, insert: 'E' }])
    expect(seen.count).toBe(1)
    expect(rootsOf(doc).answers.get('2.1[0]/2.1.t')).toEqual({ t: 1 })
    expect(orphansOf(doc)).toEqual([])
  })

  it('makes an empty value text', () => {
    const doc = new Y.Doc()
    setValue(doc, '9.1', null)
    editText(doc, '9.1', [{ from: 0, to: 0, insert: 'E' }])
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'E' })
  })

  it('overwrites a value with content as a whole', () => {
    const doc = new Y.Doc()
    setValue(doc, '9.1', 'kort')
    editText(doc, '9.1', [{ from: 4, to: 4, insert: 'er' }])
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'value', value: 'korter' })
    editText(doc, '9.1', [{ from: 0, to: 6, insert: '' }])
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: '' })
    setValue(doc, '1.3', ['a'])
    editText(doc, '1.3', [{ from: 0, to: 0, insert: 'b' }])
    expect(readAnswer(doc, '1.3')).toEqual({ kind: 'value', value: 'b' })
  })

  it('writes half a surrogate pair as every replica will read it', () => {
    const doc = new Y.Doc()
    editText(doc, '9.1', [{ from: 0, to: 0, insert: 'a\uD83D' }])
    expect(answerText(doc, '9.1').toString()).toBe('a\uFFFD')
  })

  it('refuses an address outside the grammar', () => {
    expect(() => editText(new Y.Doc(), 'geen adres', [])).toThrow(InvalidAddressError)
  })
})
