import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { orphansOf } from '../../src/check.js'
import {
  hasRow,
  heldAt,
  isInRow,
  rowContent,
  sameHeld,
  sameRow,
  standingAt,
  textIn,
  writeHeld,
  writerOf,
} from '../../src/entries.js'
import type { Held } from '../../src/entries.js'
import { docFromState } from '../../src/translate.js'
import { addInstance, removeAnswer, setCompleted, setText, setValue } from '../../src/write.js'
import { answer, isText, stateOf } from '../helpers/states.js'

const text = (value: string): Held => ({ kind: 'text', value })
const value = (of: never | string | null | string[]): Held => ({ kind: 'value', value: of })

const doc = (): Y.Doc =>
  docFromState(
    stateOf({
      '0.1': answer('kort'),
      '9.1': answer('lang'),
      '2.1': [{ _index: 1, '2.1.1': answer('naam'), '2.1.t': answer('uitleg'), '2.1.9': 3 }, { _index: 2 }],
      '7.1': [{ _index: 1 }],
      '7.1[1]': answer('punt'),
    }),
    { isText },
  )

describe('heldAt and writeHeld', () => {
  const start = doc()

  it('reads what an answer holds, and null where there is none', () => {
    expect(heldAt(doc(), '0.1')).toEqual(value('kort'))
    expect(heldAt(doc(), '9.1')).toEqual(text('lang'))
    expect(heldAt(doc(), '2.1[1]/2.1.9')).toEqual({ kind: 'raw', raw: 3 })
    expect(heldAt(doc(), '0.2')).toBeNull()
  })

  it.each(['0.1', '9.1', '2.1[1]/2.1.9', '0.2'])('writes at %s what it read there', (address) => {
    const from = doc()
    const to = docFromState(stateOf({}), { isText })
    addInstance(to, '2.1', 1)
    writeHeld(to, address, heldAt(from, address))
    expect(heldAt(to, address)).toEqual(heldAt(from, address))
  })

  it('writes only the characters of a text that differ', () => {
    const [mine, theirs] = [1, 2].map((clientID) => {
      const it = new Y.Doc()
      it.clientID = clientID
      Y.applyUpdate(it, Y.encodeStateAsUpdate(start))
      return it
    }) as [Y.Doc, Y.Doc]
    writeHeld(mine, '9.1', text('(lang)'))
    writeHeld(theirs, '9.1', text('lange!'))
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs))
    expect(['(lang)e!', '(lange!)']).toContain((heldAt(mine, '9.1') as { value: string }).value)
  })

  it('writes an empty text over a list of choices', () => {
    const it = doc()
    setValue(it, '0.1', ['a'])
    writeHeld(it, '0.1', text(''))
    expect(heldAt(it, '0.1')).toEqual(text(''))
  })

  it('removes an answer that holds nothing', () => {
    const it = doc()
    writeHeld(it, '0.1', null)
    expect(heldAt(it, '0.1')).toBeNull()
  })
})

describe('writerOf', () => {
  it('says who wrote a value that is there', () => {
    const it = new Y.Doc()
    setValue(it, '0.1', 'a')
    expect(writerOf(it, '0.1')).toBe(it.clientID)
    expect(writerOf(it, '0.2')).toBeNull()
    removeAnswer(it, '0.1')
    expect(writerOf(it, '0.1')).toBeNull()
  })
})

describe('sameHeld', () => {
  it('takes an empty text, an empty value and no answer for the same', () => {
    const nothing = [null, text(''), value(''), value(null)]
    for (const a of nothing) for (const b of nothing) expect(sameHeld(a, b)).toBe(true)
  })

  it('compares what is there, whatever its kind', () => {
    expect(sameHeld(text('a'), value('a'))).toBe(true)
    expect(sameHeld(value(['a', 'b']), value(['a', 'b']))).toBe(true)
    expect(sameHeld(text('a'), text('b'))).toBe(false)
    expect(sameHeld({ kind: 'raw', raw: 3 }, { kind: 'raw', raw: 3 })).toBe(true)
    expect(sameHeld({ kind: 'raw', raw: null }, null)).toBe(false)
  })
})

describe('textIn', () => {
  it('gives the text of an answer that has one', () => {
    expect(textIn(text('lang'))).toBe('lang')
    expect(textIn(value('kort'))).toBe('kort')
    expect(textIn(null)).toBe('')
  })

  it('gives null for anything else', () => {
    expect(textIn(value(['a']))).toBeNull()
    expect(textIn({ kind: 'raw', raw: 3 })).toBeNull()
  })
})

describe('a row', () => {
  it('holds the answers under it and its own', () => {
    expect(isInRow('2.1[1]/2.1.1', '2.1[1]')).toBe(true)
    expect(isInRow('7.1[1]', '7.1[1]')).toBe(true)
    expect(isInRow('2.1[10]/2.1.1', '2.1[1]')).toBe(false)
    expect(rowContent(doc(), '2.1[1]')).toEqual({
      '2.1[1]/2.1.1': value('naam'),
      '2.1[1]/2.1.9': { kind: 'raw', raw: 3 },
      '2.1[1]/2.1.t': text('uitleg'),
    })
    expect(rowContent(doc(), '7.1[1]')).toEqual({ '7.1[1]': value('punt') })
  })

  it('without answers is something else than no row', () => {
    expect(rowContent(doc(), '2.1[2]')).toEqual({})
    expect(rowContent(doc(), '2.1[3]')).toBeNull()
    expect(sameRow({}, null)).toBe(false)
    expect(sameRow(null, null)).toBe(true)
  })

  it('is compared by its answers, and an empty one does not count', () => {
    const row = { '2.1[1]/2.1.1': value('naam') as never }
    expect(sameRow(row, { ...row })).toBe(true)
    expect(sameRow(row, { ...row, '2.1[1]/2.1.2': value('') as never })).toBe(true)
    expect(sameRow({ ...row, '2.1[1]/2.1.2': value('x') as never }, row)).toBe(false)
  })
})

describe('standingAt', () => {
  it('gives what stands at the place of any entry', () => {
    const it = doc()
    setCompleted(it, '2', true)
    expect(standingAt(it, { kind: 'answer', address: '0.1' })).toEqual(value('kort'))
    expect(standingAt(it, { kind: 'left', address: '0.2' })).toBeNull()
    expect(standingAt(it, { kind: 'row', address: '2.1[2]' })).toEqual({})
    expect(standingAt(it, { kind: 'row', address: '2.1[3]' })).toBeNull()
    expect(standingAt(it, { kind: 'completed', address: '2' })).toBe(true)
    expect(standingAt(it, { kind: 'completed', address: '3' })).toBe(false)
  })
})

describe('hasRow', () => {
  it('is true for an answer outside a row', () => {
    expect(hasRow(doc(), '0.1')).toBe(true)
    expect(hasRow(doc(), 'geen adres')).toBe(true)
  })

  it('says of every answer what orphansOf says', () => {
    const it = doc()
    // Straight into the document, because the writers add the marker of a row.
    for (const address of ['2.1[3]/2.1.1', '3.1[0]/3.1.1', '7.1[0]', '7.1[2]', '8.1[0]', '8.1[4]']) {
      it.getMap('answers').set(address, { v: 'x' })
    }
    const orphans = orphansOf(it)
    expect(orphans).toEqual(['2.1[3]/2.1.1', '3.1[0]/3.1.1', '7.1[0]', '7.1[2]', '8.1[4]'])
    for (const address of it.getMap('answers').keys()) {
      expect([address, hasRow(it, address)]).toEqual([address, !orphans.includes(address)])
    }
  })

  it('is true once a writer put an answer in the row', () => {
    const it = doc()
    setValue(it, '2.1[5]/2.1.1', 'x')
    setText(it, '2.1[6]/2.1.t', 'x')
    expect(hasRow(it, '2.1[5]/2.1.1')).toBe(true)
    expect(hasRow(it, '2.1[6]/2.1.t')).toBe(true)
  })
})
