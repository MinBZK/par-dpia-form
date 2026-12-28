import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { changesOf } from '../../src/changes.js'
import { isAnswer, touchesOf, touchKey } from '../../src/touches.js'
import type { Touch } from '../../src/touches.js'
import { docFromState } from '../../src/translate.js'
import { addInstance, removeAnswer, removeInstance, setCompleted, setText, setValue } from '../../src/write.js'
import { answer, isText, stateOf } from '../helpers/states.js'

const state = stateOf({
  '0.1': answer('kort'),
  '9.1': answer('lang'),
  '2.1': [{ _index: 1, '2.1.1': answer('naam'), '2.1.t': answer('uitleg') }],
})

/** What a change to the document touches, seen from what was acknowledged. */
function touched(change: (doc: Y.Doc) => void, before: (doc: Y.Doc) => void = () => {}, unsent: Touch[] = []): Touch[] {
  const acked = docFromState(state, { isText })
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(acked))
  before(doc)
  let touches: Touch[] = []
  doc.on('afterTransaction', (transaction) => {
    touches = touchesOf(transaction, changesOf(transaction), acked, 7, unsent)
  })
  doc.transact(() => change(doc))
  return touches
}

const value = (of: string): { kind: 'value'; value: string } => ({ kind: 'value', value: of })

describe('touchesOf', () => {
  it('says of a value what stood there and what stands there now', () => {
    expect(touched((doc) => setValue(doc, '0.1', 'nieuw'))).toEqual([
      { kind: 'answer', address: '0.1', since: 7, base: value('kort'), mine: value('nieuw') },
    ])
    expect(touched((doc) => setValue(doc, '0.2', 'nieuw'))).toEqual([
      { kind: 'answer', address: '0.2', since: 7, base: null, mine: value('nieuw') },
    ])
    expect(touched((doc) => removeAnswer(doc, '0.1'))).toEqual([
      { kind: 'answer', address: '0.1', since: 7, base: value('kort'), mine: null },
    ])
  })

  it('takes what the person saw, not what was acknowledged', () => {
    const touches = touched(
      (doc) => setValue(doc, '0.1', 'tweede'),
      (doc) => setValue(doc, '0.1', 'eerste'),
    )
    expect(touches).toEqual([
      { kind: 'answer', address: '0.1', since: 7, base: value('eerste'), mine: value('tweede') },
    ])
  })

  it('says of a text only that it changed', () => {
    expect(touched((doc) => setText(doc, '9.1', 'lang en meer'))).toEqual([{ kind: 'text', address: '9.1', since: 7 }])
    expect(touched((doc) => setText(doc, '9.2', 'nieuw'))).toEqual([{ kind: 'text', address: '9.2', since: 7 }])
  })

  it('takes a text that is gone from what was acknowledged', () => {
    const base = { kind: 'text', value: 'lang' }
    expect(touched((doc) => removeAnswer(doc, '9.1'))).toEqual([
      { kind: 'answer', address: '9.1', since: 7, base, mine: null },
    ])
    // Only the text itself, the way a deletion of someone else leaves the entry.
    const emptied = touched((doc) => {
      doc.getMap('answers').delete('9.1')
      doc.getText('t:9.1').delete(0, 4)
    })
    expect(emptied).toEqual([{ kind: 'answer', address: '9.1', since: 7, base, mine: null }])
    const withoutEntry = touched(
      (doc) => doc.getText('t:9.1').delete(0, 4),
      (doc) => doc.getMap('answers').delete('9.1'),
    )
    expect(withoutEntry).toEqual([{ kind: 'answer', address: '9.1', since: 7, base, mine: null }])
  })

  it('names an added row, and a removed one with all it held', () => {
    expect(touched((doc) => addInstance(doc, '2.1', 2))).toEqual([
      { kind: 'row', address: '2.1[2]', since: 7, base: null, mine: true },
    ])
    expect(touched((doc) => removeInstance(doc, '2.1', 1))).toEqual([
      {
        kind: 'row',
        address: '2.1[1]',
        since: 7,
        base: { '2.1[1]/2.1.1': value('naam'), '2.1[1]/2.1.t': { kind: 'text', value: 'uitleg' } },
        mine: false,
      },
    ])
  })

  it('names what a removed row held and was not stored, without what was gone before', () => {
    const [first, second, third] = ['2.1[1]/2.1.t', '2.1[1]/2.1.1', '2.1[1]/2.1.2'] as const
    const unsent: Touch[] = [
      { kind: 'text', address: first, since: 1 },
      { kind: 'answer', address: second, since: 1, mine: null },
      { kind: 'answer', address: third, since: 1, mine: value('nieuw') },
      { kind: 'text', address: '9.1', since: 1 },
      { kind: 'completed', address: '2', since: 1, mine: true },
    ]
    const before = (doc: Y.Doc): void => {
      doc.getText(`t:${first}`).delete(0, 2)
      doc.getText(`t:${first}`).insert(4, ' erbij')
    }
    expect(touched((doc) => removeInstance(doc, '2.1', 1), before, unsent)).toMatchObject([
      { kind: 'row', mine: false, lost: { [first]: { kind: 'text', value: 'tleg erbij' }, [third]: value('nieuw') } },
    ])
    expect(touched((doc) => addInstance(doc, '2.1', 2), before, unsent)[0]).not.toHaveProperty('lost')
  })

  it('puts the row before the first answer in it', () => {
    expect(touched((doc) => setValue(doc, '3.1[0]/3.1.1', 'x')).map(touchKey)).toEqual([
      'row#3.1[0]',
      'answer#3.1[0]/3.1.1',
    ])
  })

  it('names a completed task and one that is open again', () => {
    expect(touched((doc) => setCompleted(doc, '2', true))).toEqual([
      { kind: 'completed', address: '2', since: 7, mine: true },
    ])
    expect(
      touched(
        (doc) => setCompleted(doc, '2', false),
        (doc) => setCompleted(doc, '2', true),
      ),
    ).toEqual([{ kind: 'completed', address: '2', since: 7, mine: false }])
  })
})

describe('the name of a touch', () => {
  it('is the same for a text and a value at one address', () => {
    expect(touchKey({ kind: 'text', address: '9.1' })).toBe(touchKey({ kind: 'answer', address: '9.1' }))
    expect(touchKey({ kind: 'row', address: '7.1[1]' })).not.toBe(touchKey({ kind: 'answer', address: '7.1[1]' }))
  })

  it('tells an answer from the rest', () => {
    expect(['answer', 'text', 'row', 'completed'].map((kind) => isAnswer({ kind }))).toEqual([true, true, false, false])
  })
})
