import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { heldAt, rowContent } from '../../src/entries.js'
import type { Held, KeptEntry } from '../../src/entries.js'
import { rootsOf } from '../../src/layout.js'
import { putBack } from '../../src/putBack.js'
import { docFromState } from '../../src/translate.js'
import { answer, isText, stateOf } from '../helpers/states.js'

const text = (value: string): Held => ({ kind: 'text', value })
const value = (of: string | string[]): Held => ({ kind: 'value', value: of })
const entry = (address: string, base: Held | undefined, mine: Held): KeptEntry => ({
  kind: 'answer',
  address,
  since: 1,
  ...(base !== undefined && { base }),
  mine,
})
const fresh = (): Y.Doc =>
  docFromState(
    stateOf({
      '0.1': answer('hun keuze'),
      '9.1': answer('Een tekst. Van hen.'),
      '2.1': [{ _index: 1, '2.1.1': answer('naam') }],
    }),
    { isText },
  )

describe('putBack', () => {
  it('writes an answer nobody else changed, and names it', () => {
    const doc = fresh()
    const entries = [entry('0.1', value('hun keuze'), value('mijn keuze')), entry('0.2', null, value('nieuw'))]
    expect(putBack(doc, entries)).toEqual({ check: ['0.1', '0.2'], unplaced: [], mixed: [] })
    expect([heldAt(doc, '0.1'), heldAt(doc, '0.2')]).toEqual([value('mijn keuze'), value('nieuw')])
  })

  it('leaves alone what is already there', () => {
    const doc = fresh()
    const entries = [entry('0.1', value('oud'), value('hun keuze')), entry('0.2', null, value(''))]
    expect(putBack(doc, entries)).toEqual({ check: [], unplaced: [], mixed: [] })
    expect(heldAt(doc, '0.1')).toEqual(value('hun keuze'))
  })

  it('names an answer the person took back while something else stands there', () => {
    const doc = fresh()
    const entries = [entry('9.1', text('Een tekst.'), text('Een tekst.')), entry('0.2', value('oud'), value('oud'))]
    expect(putBack(doc, entries)).toEqual({ check: ['9.1'], unplaced: [], mixed: [] })
    expect(heldAt(doc, '9.1')).toEqual(text('Een tekst. Van hen.'))
  })

  it('says what it wrote in the place of words that stood there', () => {
    const put = (entries: KeptEntry[], isMixed = false): string[] => {
      const doc = fresh()
      const from = Y.getState(doc.store, doc.clientID)
      const { mixed } = putBack(doc, entries, new Map(), () => isMixed)
      for (const stretch of mixed) {
        expect(stretch).toEqual({ address: '9.1', client: doc.clientID, from, to: Y.getState(doc.store, doc.clientID) })
      }
      return mixed.map(() => (heldAt(doc, '9.1') as { value: string }).value)
    }
    const theirs = text('Een tekst. Van hen.')
    const added = entry('9.1', text('Een tekst.'), text('Een lange tekst.'))
    const replaced = entry('9.1', text('Een tekst.'), text('Geen boek.'))
    expect(put([added])).toEqual([])
    expect(put([added], true)).toEqual(['Een lange tekst. Van hen.'])
    expect(put([replaced])).toHaveLength(1)
    expect(put([entry('9.1', theirs, text('Een lange tekst. Van hen.'))])).toEqual([])
    expect(put([entry('9.1', theirs, text('Een tekst. Met hen.'))])).toEqual(['Een tekst. Met hen.'])
    expect(put([entry('9.1', theirs, text('Een tekst.'))])).toEqual([])
    // A word that was changed in two places and is gone by now comes back whole.
    expect(put([entry('9.1', text('Een tekst. Boek'), text('Een tekst. Kookboeken'))])).toHaveLength(1)
  })

  it('puts two texts together and names the answer', () => {
    const doc = fresh()
    const entries = [entry('9.1', text('Een tekst.'), text('Een lange tekst.'))]
    expect(putBack(doc, entries)).toEqual({ check: ['9.1'], unplaced: [], mixed: [] })
    expect(heldAt(doc, '9.1')).toEqual(text('Een lange tekst. Van hen.'))
  })

  it('changes in a text what was changed in it, where that is known', () => {
    const mine = fresh()
    const theirs = new Y.Doc()
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine))
    const put = entry('9.1', text('Een tekst. Van hen.'), text('zEeen tekst. Van hen.\n'))
    const delta = [{ insert: 'z' }, { retain: 1 }, { insert: 'e' }, { retain: 18 }, { insert: '\n' }]
    expect(putBack(mine, [put], new Map([[put, delta]]))).toEqual({ check: ['9.1'], unplaced: [], mixed: [] })
    expect(heldAt(mine, '9.1')).toEqual(text('zEeen tekst. Van hen.\n'))
    const other = entry('9.1', text('Een tekst. Van hen.'), text('Eeen tekst. Van hen.'))
    putBack(theirs, [other], new Map([[other, [{ retain: 2 }, { insert: 'e' }]]]))
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(mine))
    expect(heldAt(theirs, '9.1')).toEqual(text('zEeeen tekst. Van hen.\n'))
  })

  it('names an answer also when the texts together are what is there', () => {
    const doc = fresh()
    const entries = [entry('9.1', text('Een oude tekst.'), text('Een tekst.'))]
    expect(putBack(doc, entries)).toEqual({ check: ['9.1'], unplaced: [], mixed: [] })
  })

  it.each([
    ['a value that both changed', entry('0.1', value('oud'), value('mijn keuze')), []],
    ['a text without what stood there before', entry('9.1', undefined, text('mijn tekst')), []],
    ['a text over an answer that was no text', entry('9.1', value(['a']), text('mijn tekst')), []],
    ['a removed answer that someone else changed', entry('9.1', text('Een tekst.'), null), ['9.1']],
  ])('leaves what is stored, and gives back %s', (_name, kept, check) => {
    const doc = fresh()
    const before = Y.encodeStateAsUpdate(doc)
    const stored = heldAt(doc, kept.address)
    expect(stored).not.toBeNull()
    expect(putBack(doc, [kept])).toEqual({ check, unplaced: [{ entry: kept, reason: 'changed', stored }], mixed: [] })
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })

  it('gives back a text over a list of choices', () => {
    const doc = fresh()
    doc.getMap('answers').set('0.3', { v: ['a'] })
    const kept = entry('0.3', text('oud'), text('mijn tekst'))
    expect(putBack(doc, [kept]).unplaced).toEqual([{ entry: kept, reason: 'changed', stored: value(['a']) }])
  })

  it('has no place for an answer that is gone, or whose row is', () => {
    const doc = fresh()
    const entries = [
      entry('9.2', text('stond er'), text('stond er. Met meer.')),
      entry('9.3', undefined, text('groot')),
      entry('2.1[4]/2.1.1', null, value('x')),
    ]
    expect(putBack(doc, entries)).toEqual({
      check: [],
      unplaced: entries.map((kept) => ({ entry: kept, reason: 'gone', stored: null })),
      mixed: [],
    })
  })

  it('names what was too large to keep', () => {
    const left: KeptEntry = { kind: 'left', address: '9.1', since: 1 }
    const stored = text('Een tekst. Van hen.')
    expect(putBack(fresh(), [left]).unplaced).toEqual([{ entry: left, reason: 'not-kept', stored }])
  })

  it('puts back a completed task and one that is open again', () => {
    const doc = fresh()
    const completed = (mine: boolean): KeptEntry => ({ kind: 'completed', address: '2', since: 1, mine })
    putBack(doc, [completed(true)])
    expect(rootsOf(doc).completed.has('2')).toBe(true)
    putBack(doc, [completed(false)])
    expect(rootsOf(doc).completed.has('2')).toBe(false)
  })

  describe('of a row', () => {
    const row = (mine: boolean, more: Partial<KeptEntry> = {}): KeptEntry =>
      ({ kind: 'row', address: '2.1[1]', since: 1, mine, ...more }) as KeptEntry

    it('adds it before the answers in it', () => {
      const doc = fresh()
      const entries = [row(true, { address: '3.1[0]' }), entry('3.1[0]/3.1.1', null, value('x'))]
      expect(putBack(doc, entries)).toEqual({ check: ['3.1[0]/3.1.1'], unplaced: [], mixed: [] })
      expect(rowContent(doc, '3.1[0]')).toEqual({ '3.1[0]/3.1.1': value('x') })
    })

    it('removes it when nobody changed anything in it', () => {
      const doc = fresh()
      const base = { '2.1[1]/2.1.1': value('naam') as never }
      expect(putBack(doc, [row(false, { base })])).toEqual({ check: [], unplaced: [], mixed: [] })
      expect(rowContent(doc, '2.1[1]')).toBeNull()
      expect(putBack(doc, [row(false, { base })])).toEqual({ check: [], unplaced: [], mixed: [] })
    })

    it.each([
      ['someone changed something in it', row(false, { base: {} } as never)],
      ['nobody knows what was in it', row(false)],
    ])('leaves it when %s', (_name, kept) => {
      const doc = fresh()
      const stored = { '2.1[1]/2.1.1': value('naam') }
      expect(putBack(doc, [kept]).unplaced).toEqual([{ entry: kept, reason: 'changed', stored }])
      expect(rowContent(doc, '2.1[1]')).not.toBeNull()
    })

    it('names one by one what someone had filled in there before they removed it', () => {
      const [first, second, third] = ['2.1[1]/2.1.t', '2.1[1]/2.1.2', '2.1[1]/2.1.1'] as const
      const lost = { [first]: text('uitleg'), [second]: null, [third]: value('naam') }
      const reasons = (kept: KeptEntry): unknown[] =>
        putBack(fresh(), [kept]).unplaced.map(({ entry: part, reason }) => [part, reason])
      const left = [{ kind: 'left', address: second, since: 1 }, 'not-kept']
      expect(reasons(row(false, { base: { [first]: text('uit') }, lost } as never))).toEqual([
        [row(false, { base: { [first]: text('uit') } } as never), 'changed'],
        [entry(first, text('uit'), text('uitleg')), 'changed'],
        left,
      ])
      expect(reasons(row(false, { lost } as never))).toEqual([
        [row(false), 'changed'],
        [entry(first, undefined, text('uitleg')), 'changed'],
        left,
      ])
      expect(reasons(row(false, { base: null, lost: { [first]: text('uitleg') } } as never))[1]).toEqual([
        entry(first, null, text('uitleg')),
        'changed',
      ])
    })
  })

  it('gives back the last of two choices for one answer, and every text', () => {
    const entriesOf = (...entries: KeptEntry[]): KeptEntry[] =>
      putBack(fresh(), entries).unplaced.map((item) => item.entry)
    const first = entry('0.1', value('oud'), value('eerste'))
    const second = entry('0.1', value('oud'), value('tweede'))
    expect(entriesOf(first, second)).toEqual([second])
    const texts = [entry('9.1', undefined, text('eerste')), entry('9.1', undefined, text('tweede'))]
    expect(entriesOf(...texts, first)).toEqual([...texts, first])
    const gone = entry('0.4', value('stond er'), value('meer'))
    expect(entriesOf(gone, gone)).toEqual([gone, gone])
  })
})
