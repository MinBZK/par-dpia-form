import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { changesOf } from '../../src/changes.js'
import { checkDoc } from '../../src/check.js'
import { answerText, rootsOf } from '../../src/layout.js'
import { applyStateToDoc, docFromState } from '../../src/translate.js'
import type { DocChanges } from '../../src/types.js'
import { addInstance, removeInstance, setCompleted, setText, setValue } from '../../src/write.js'
import { answer, isText, stateOf } from '../helpers/states.js'

const plain = (changes: DocChanges): Record<string, string[]> =>
  Object.fromEntries(Object.entries(changes).map(([name, keys]) => [name, [...(keys as Iterable<string>)].sort()]))

const none = { answers: [], instances: [], completed: [], meta: [], prescan: [], foreign: [] }

/** The changes of every transaction that `act` causes. */
const watch = (doc: Y.Doc, act: () => void, between: () => void = () => {}): Record<string, string[]>[] => {
  const seen: Record<string, string[]>[] = []
  const listener = (transaction: Y.Transaction): void => {
    between()
    seen.push(plain(changesOf(transaction)))
  }
  doc.on('afterTransaction', listener)
  act()
  doc.off('afterTransaction', listener)
  return seen
}

const base = (): Y.Doc =>
  docFromState(
    stateOf({ '0.1': answer('a'), '9.1': answer('tekst'), '2.1': [{ _index: 0, '2.1.t': answer('rij') }] }),
    { isText },
  )

describe('changesOf', () => {
  it('names every address a local transaction touched', () => {
    const doc = base()
    const seen = watch(doc, () => {
      doc.transact(() => {
        setValue(doc, '0.1', 'b')
        setText(doc, '9.1', 'tekst!')
        setText(doc, '9.2', 'nieuw')
        addInstance(doc, '2.1', 1)
        setValue(doc, '2.1[1]/2.1.1', 'rij 1')
        setCompleted(doc, '2', true)
        rootsOf(doc).prescan.set('1.1', { value: 'ja' })
      })
    })
    expect(seen).toEqual([
      {
        ...none,
        answers: ['0.1', '2.1[1]/2.1.1', '9.1', '9.2'],
        instances: ['2.1[1]'],
        completed: ['2'],
        prescan: ['1.1'],
      },
    ])
  })

  it('names the marker that a write under a row without one adds', () => {
    const doc = base()
    expect(watch(doc, () => setValue(doc, '2.1[4]/2.1.1', 'nieuwe rij'))).toEqual([
      { ...none, answers: ['2.1[4]/2.1.1'], instances: ['2.1[4]'] },
    ])
    expect(watch(doc, () => setText(doc, '2.1[4]/2.1.t', 'zelfde rij'))).toEqual([
      { ...none, answers: ['2.1[4]/2.1.t'] },
    ])
  })

  it('names the urn and the layout of a new document', () => {
    const doc = new Y.Doc()
    const seen = watch(doc, () => applyStateToDoc(doc, stateOf({ '0.1': answer('a') }), { isText }))
    expect(seen).toEqual([{ ...none, answers: ['0.1'], meta: ['layout', 'urn'] }])
  })

  it('names a row and each answer that went with it', () => {
    const doc = base()
    expect(watch(doc, () => removeInstance(doc, '2.1', 0))).toEqual([
      { ...none, answers: ['2.1[0]/2.1.t'], instances: ['2.1[0]'] },
    ])
  })

  it('reports nothing for a transaction that changed nothing', () => {
    const doc = base()
    expect(watch(doc, () => setValue(doc, '0.1', 'a'))).toEqual([none])
  })

  it('names the addresses of a remote change, on a replica that never read its roots', () => {
    const source = base()
    const replica = new Y.Doc()
    const seen = watch(replica, () => Y.applyUpdate(replica, Y.encodeStateAsUpdate(source), 'remote'))
    expect(seen).toEqual([
      {
        ...none,
        answers: ['0.1', '2.1[0]/2.1.t', '9.1'],
        instances: ['2.1[0]'],
        meta: ['layout', 'urn'],
      },
    ])
  })

  it('still names the roots after something read them in between', () => {
    const source = base()
    const replica = new Y.Doc()
    const seen = watch(
      replica,
      () => Y.applyUpdate(replica, Y.encodeStateAsUpdate(source)),
      () => checkDoc(replica),
    )
    expect(seen[0]).toEqual({
      ...none,
      answers: ['0.1', '2.1[0]/2.1.t', '9.1'],
      instances: ['2.1[0]'],
      meta: ['layout', 'urn'],
    })
  })

  it('names an answer whose text changed remotely, by one address', () => {
    const source = base()
    const replica = new Y.Doc()
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(source))
    answerText(source, '2.1[0]/2.1.t').insert(3, ' 0')
    const seen = watch(replica, () =>
      Y.applyUpdate(replica, Y.encodeStateAsUpdate(source, Y.encodeStateVector(replica))),
    )
    expect(seen).toEqual([{ ...none, answers: ['2.1[0]/2.1.t'] }])
  })

  it('lists writes outside the layout as foreign', () => {
    const doc = base()
    const nested = new Y.Map()
    rootsOf(doc).answers.set('0.7', nested)
    const seen = watch(doc, () => {
      doc.transact(() => {
        nested.set('k', 1)
        const { answers, instances, completed, prescan, meta } = rootsOf(doc)
        answers.set('x y', { v: 1 })
        instances.set('2.1', true)
        completed.set('1[0]', true)
        prescan.set('niet', 1)
        meta.set('owner', 'sam')
        doc.getMap('other').set('k', 1)
        doc.getMap('constructor').set('k', 1)
        doc.getArray('list').push([1])
        doc.getText('t:geen adres').insert(0, 'x')
        answerText(doc, '9.1').setAttribute('lang', 'nl')
      })
    })
    expect(seen).toEqual([
      {
        ...none,
        meta: ['owner'],
        foreign: [
          'answers#x y',
          'completed#1[0]',
          'constructor#k',
          'instances#2.1',
          'list',
          'nested type',
          'other#k',
          'prescan#niet',
          't:9.1#lang',
          't:geen adres',
        ],
      },
    ])
  })

  it('gives the foreign writes in one order, whatever the order they were made in', () => {
    const doc = base()
    let foreign: string[] = []
    doc.once('afterTransaction', (transaction: Y.Transaction) => {
      foreign = changesOf(transaction).foreign
    })
    doc.transact(() => {
      doc.getMap('zolder').set('b', 1)
      doc.getMap('zolder').set('a', 1)
      doc.getMap('kelder').set('c', 1)
    })
    expect(foreign).toEqual(['kelder#c', 'zolder#a', 'zolder#b'])
  })

  it('lists an address beyond the limits as foreign, also when it is gone again within the transaction', () => {
    const tooLong = `1.${'a'.repeat(127)}`
    const source = base()
    const replica = new Y.Doc()
    Y.applyUpdate(replica, Y.encodeStateAsUpdate(source))
    source.transact(() => {
      const { answers, instances, completed, prescan } = rootsOf(source)
      answers.set(tooLong, { v: 'x' })
      answers.delete(tooLong)
      answers.set('2.1[1000000]/2.1.1', { v: 'x' })
      instances.set(`${tooLong}[0]`, true)
      instances.delete(`${tooLong}[0]`)
      completed.set(tooLong, true)
      prescan.set(tooLong, { value: 'x' })
      source.getText(`t:${tooLong}`).insert(0, 'x')
      source.getText(`t:${tooLong}`).delete(0, 1)
    })
    const seen = watch(replica, () =>
      Y.applyUpdate(replica, Y.encodeStateAsUpdate(source, Y.encodeStateVector(replica))),
    )
    expect(seen).toEqual([
      {
        ...none,
        foreign: [
          'answers#2.1[1000000]/2.1.1',
          `answers#${tooLong}`,
          `completed#${tooLong}`,
          `instances#${tooLong}[0]`,
          `prescan#${tooLong}`,
          `t:${tooLong}`,
        ].sort(),
      },
    ])
  })

  it('takes the longest address there is', () => {
    const longest = `1.${'a'.repeat(126)}`
    const doc = base()
    const seen = watch(doc, () => {
      doc.transact(() => {
        setValue(doc, `${longest}[999999]/${longest}`, 'past')
        setText(doc, longest, 'past')
        setCompleted(doc, longest, true)
        rootsOf(doc).prescan.set(longest, { value: 'past' })
      })
    })
    expect(seen).toEqual([
      {
        ...none,
        answers: [`${longest}[999999]/${longest}`, longest].sort(),
        instances: [`${longest}[999999]`],
        completed: [longest],
        prescan: [longest],
      },
    ])
  })

  it('lists list content in a map root as foreign', () => {
    const source = new Y.Doc()
    source.getArray('answers').push(['los'])
    const replica = new Y.Doc()
    expect(watch(replica, () => Y.applyUpdate(replica, Y.encodeStateAsUpdate(source)))).toEqual([
      { ...none, foreign: ['answers'] },
    ])
  })

  it('can be read after the transaction, from a stored transaction', () => {
    const doc = base()
    let stored: Y.Transaction | undefined
    doc.once('afterTransaction', (transaction: Y.Transaction) => {
      stored = transaction
    })
    setValue(doc, '0.1', 'later')
    expect(plain(changesOf(stored as Y.Transaction))).toEqual({ ...none, answers: ['0.1'] })
  })
})
