import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { checkDoc, orphansOf } from '../../src/check.js'
import { answerText, rootsOf } from '../../src/layout.js'
import { docFromState } from '../../src/translate.js'
import { addInstance, setCompleted, setValue } from '../../src/write.js'
import { reloaded } from '../helpers/replicas.js'
import { URN, answer, isText, stateOf } from '../helpers/states.js'

const valid = (): Y.Doc =>
  docFromState(
    stateOf(
      {
        '0.1': answer('a'),
        '9.1': answer('tekst'),
        '2.1': [{ _index: 0, '2.1.1': answer('rij'), '2.1.9': 3 }, { _index: 1 }],
      },
      { _prescanAnswers: { '1.1': answer('ja') } },
    ),
    { isText },
  )

/** What a replica holds that only ever received the document as an update. */
const received = (write: (doc: Y.Doc) => void): Y.Doc => {
  const source = valid()
  write(source)
  return reloaded(source)
}

describe('checkDoc', () => {
  it('finds nothing in a document this package wrote', () => {
    const doc = valid()
    rootsOf(doc).completed.set('1', true)
    setValue(doc, '2.1[7]/2.1.1', 'een rij die bij het schrijven ontstaat')
    expect(checkDoc(doc)).toEqual([])
    expect(checkDoc(reloaded(doc))).toEqual([])
  })

  it('reports an empty document: it has no urn and no layout', () => {
    expect(checkDoc(new Y.Doc())).toEqual([
      { kind: 'meta', where: 'meta#layout' },
      { kind: 'meta', where: 'meta#urn' },
    ])
  })

  it('reports meta it does not know', () => {
    const doc = valid()
    const { meta } = rootsOf(doc)
    meta.set('urn', 3)
    meta.set('layout', 2)
    meta.set('owner', 'sam')
    expect(checkDoc(doc)).toEqual([
      { kind: 'meta', where: 'meta#layout' },
      { kind: 'meta', where: 'meta#owner' },
      { kind: 'meta', where: 'meta#urn' },
    ])
  })

  it('with a urn, reports a document for another questionnaire', () => {
    const doc = valid()
    expect(checkDoc(doc, URN)).toEqual([])
    expect(checkDoc(reloaded(doc), 'urn:nl:dpia:4.0')).toEqual([{ kind: 'meta', where: 'meta#urn' }])

    rootsOf(doc).meta.set('urn', 'urn:nl:iama:1.0')
    expect(checkDoc(doc)).toEqual([])
    expect(checkDoc(doc, URN)).toEqual([{ kind: 'meta', where: 'meta#urn' }])
    rootsOf(doc).meta.set('urn', 3)
    expect(checkDoc(doc, URN)).toEqual([{ kind: 'meta', where: 'meta#urn' }])
  })

  it('reports a root it does not know, but only when it holds something', () => {
    const doc = valid()
    doc.getMap('other')
    doc.getArray('list')
    doc.getMap('emptied').set('k', 1)
    doc.getMap('emptied').delete('k')
    doc.getArray('cleared').push([1])
    doc.getArray('cleared').delete(0, 1)
    expect(checkDoc(doc)).toEqual([])
    expect(checkDoc(reloaded(doc))).toEqual([])

    doc.getMap('other').set('k', 1)
    doc.getArray('list').push([1])
    doc.getXmlFragment('xml').insert(0, [new Y.XmlText('x')])
    const expected = [
      { kind: 'foreign-root', where: 'list' },
      { kind: 'foreign-root', where: 'other' },
      { kind: 'foreign-root', where: 'xml' },
    ]
    expect(checkDoc(doc)).toEqual(expected)
    expect(checkDoc(reloaded(doc))).toEqual(expected)
  })

  it('leaves the type of a root it does not know open', () => {
    const doc = received((source) => source.getText('notes').insert(0, 'x'))
    expect(checkDoc(doc)).toEqual([{ kind: 'foreign-root', where: 'notes' }])
    expect(doc.getText('notes').toString()).toBe('x')
  })

  it('reports list content in a map root', () => {
    const source = new Y.Doc()
    source.getArray('answers').push(['los'])
    source.getMap('meta').set('urn', 'urn:nl:dpia:3.0')
    source.getMap('meta').set('layout', 1)
    expect(checkDoc(reloaded(source))).toEqual([{ kind: 'list-content', where: 'answers' }])
  })

  it('reports a Yjs type stored as a value, once', () => {
    const doc = received((source) => {
      const { answers, instances, completed, prescan } = rootsOf(source)
      answers.set('0.5', new Y.Text('genest'))
      instances.set('2.1[4]', new Y.Map())
      completed.set('3', new Y.Array())
      prescan.set('1.2', new Y.Map())
    })
    expect(checkDoc(doc)).toEqual([
      { kind: 'nested-type', where: 'answers#0.5' },
      { kind: 'nested-type', where: 'completed#3' },
      { kind: 'nested-type', where: 'instances#2.1[4]' },
      { kind: 'nested-type', where: 'prescan#1.2' },
    ])
  })

  it('reports keys outside the grammar and entries it cannot read', () => {
    const doc = received((source) => {
      const { answers, instances, completed, prescan } = rootsOf(source)
      answers.set('x y', { v: 1 })
      answers.set('0.6', 'kaal')
      answers.set('2.1[01]/2.1.1', { w: 1 })
      instances.set('2.1', true)
      instances.set('2.1[8]', 'client-a')
      instances.set('2.1[9]', 1)
      completed.set('1[0]', true)
      completed.set('4', false)
      prescan.set('niet', { value: 'x' })
      prescan.set('1.3', new Uint8Array([1]))
    })
    expect(checkDoc(doc)).toEqual([
      { kind: 'entry', where: 'answers#0.6' },
      { kind: 'address', where: 'answers#2.1[01]/2.1.1' },
      { kind: 'entry', where: 'answers#2.1[01]/2.1.1' },
      { kind: 'address', where: 'answers#x y' },
      { kind: 'address', where: 'completed#1[0]' },
      { kind: 'value', where: 'completed#4' },
      { kind: 'address', where: 'instances#2.1' },
      { kind: 'value', where: 'instances#2.1[8]' },
      { kind: 'value', where: 'instances#2.1[9]' },
      { kind: 'value', where: 'prescan#1.3' },
      { kind: 'address', where: 'prescan#niet' },
    ])
  })

  it('reports a row marker that is anything but true: it shows up nowhere in the state', () => {
    for (const marker of ['', 'x'.repeat(2_000_000), false, null, 0, {}, [true]]) {
      const doc = valid()
      rootsOf(doc).instances.set('2.1[1]', marker)
      expect(checkDoc(doc)).toEqual([{ kind: 'value', where: 'instances#2.1[1]' }])
    }
  })

  it('reports a key longer than 128 characters and a row index of more than 6 digits', () => {
    const longest = `1.${'a'.repeat(126)}`
    const tooLong = `${longest}a`
    const fits = valid()
    setValue(fits, `${longest}[999999]/${longest}`, 'past')
    setCompleted(fits, longest, true)
    rootsOf(fits).prescan.set(longest, { value: 'past' })
    expect(checkDoc(reloaded(fits))).toEqual([])

    const doc = received((source) => {
      const { answers, instances, completed, prescan } = rootsOf(source)
      answers.set(tooLong, { v: 1 })
      answers.set(`2.1[0]/${tooLong}`, { v: 1 })
      answers.set('2.1[1000000]/2.1.1', { v: 1 })
      instances.set(`${tooLong}[0]`, true)
      instances.set('2.1[1000000]', true)
      completed.set(tooLong, true)
      prescan.set(tooLong, { value: 'x' })
      source.getText(`t:${tooLong}`).insert(0, 'x')
    })
    expect(checkDoc(doc).map((problem) => `${problem.kind} ${problem.where.replace(tooLong, 'LANG')}`)).toEqual([
      'address answers#LANG',
      'address answers#2.1[0]/LANG',
      'address answers#2.1[1000000]/2.1.1',
      'address completed#LANG',
      'address instances#LANG[0]',
      'address instances#2.1[1000000]',
      'address prescan#LANG',
      'address t:LANG',
    ])
  })

  it('reports a value nested deeper than 16 levels, however deep', () => {
    const nested = (depth: number): unknown => {
      let value: unknown = 'bodem'
      for (let level = 0; level < depth; level++) value = [value]
      return value
    }
    const fits = valid()
    rootsOf(fits).answers.set('0.8', { v: nested(16) })
    rootsOf(fits).prescan.set('1.4', nested(16))
    expect(checkDoc(reloaded(fits))).toEqual([])

    const problems = [
      { kind: 'entry', where: 'answers#0.8' },
      { kind: 'entry', where: 'answers#2.1[0]/2.1.8' },
      { kind: 'value', where: 'prescan#1.4' },
    ]
    const write = (doc: Y.Doc, depth: number): void => {
      rootsOf(doc).answers.set('0.8', { v: nested(depth) })
      rootsOf(doc).answers.set('2.1[0]/2.1.8', { r: nested(depth) })
      rootsOf(doc).prescan.set('1.4', nested(depth))
    }
    expect(checkDoc(received((source) => write(source, 17)))).toEqual(problems)
    // Not sent through an update: encoding a value this deep is what runs out of stack.
    for (const depth of [3000, 100_000]) {
      const doc = valid()
      write(doc, depth)
      expect(checkDoc(doc)).toEqual(problems)
    }
  })

  it('reports an entry whose prototype a "__proto__" key replaced on the way in', () => {
    const doc = received((source) => {
      rootsOf(source).answers.set('0.9', JSON.parse('{"v": "ja", "__proto__": {"t": 1}}'))
    })
    const stored = rootsOf(doc).answers.get('0.9') as object
    expect(Object.keys(stored)).toEqual(['v'])
    expect(Object.getPrototypeOf(stored)).toEqual({ t: 1 })
    expect(checkDoc(doc)).toEqual([{ kind: 'entry', where: 'answers#0.9' }])
  })

  it('reports a raw entry outside a row, and one that is an answer', () => {
    const forged = { value: 'vervalst', lastEditedAt: '1999-01-01T00:00:00.000Z' }
    const doc = received((source) => {
      const { answers } = rootsOf(source)
      answers.set('0.7', { r: 5 })
      answers.set('7.1[0]', { r: forged })
      answers.set('3.1', { r: [{ _index: 0, '3.1.1': forged }] })
      answers.set('2.1[0]/2.1.2', { r: forged })
      answers.set('2.1[0]/2.1.3', { r: { note: 'geen value' } })
      answers.set('2.1[0]/2.1.4', { r: [forged] })
      // A text hides the entry behind it only until someone empties the text.
      answers.set('2.1[1]/2.1.t', { r: forged })
      answerText(source, '2.1[1]/2.1.t').insert(0, 'ervoor')
    })
    expect(checkDoc(doc)).toEqual([
      { kind: 'entry', where: 'answers#0.7' },
      { kind: 'entry', where: 'answers#2.1[0]/2.1.2' },
      { kind: 'entry', where: 'answers#2.1[1]/2.1.t' },
      { kind: 'entry', where: 'answers#3.1' },
      { kind: 'entry', where: 'answers#7.1[0]' },
    ])
  })

  it('reports a text under a name that is not an answer address, unless it is empty', () => {
    const doc = received((source) => {
      source.getText('t:geen adres').insert(0, 'x')
      source.getText('t:ook niet')
      source.getText('t:leeg gemaakt').insert(0, 'x')
      source.getText('t:leeg gemaakt').delete(0, 1)
    })
    expect(checkDoc(doc)).toEqual([{ kind: 'address', where: 't:geen adres' }])
  })

  it('reports text that is more than characters', () => {
    const doc = received((source) => {
      answerText(source, '9.2').insert(0, 'vet', { bold: true })
      answerText(source, '9.3').insertEmbed(0, { image: 'x' })
      answerText(source, '9.4').setAttribute('lang', 'nl')
      answerText(source, '9.5').insert(0, 'gewoon')
      source.getText('t:fout').setAttribute('lang', 'nl')
    })
    expect(checkDoc(doc)).toEqual([
      { kind: 'text-content', where: 't:9.2' },
      { kind: 'text-content', where: 't:9.3' },
      { kind: 'text-content', where: 't:9.4' },
      { kind: 'address', where: 't:fout' },
      { kind: 'text-content', where: 't:fout' },
    ])
  })

  it('reports a key that is an answer and a group at once', () => {
    const marker = valid()
    rootsOf(marker).instances.set('0.1[0]', true)
    expect(checkDoc(marker)).toEqual([{ kind: 'answer-and-group', where: '0.1' }])

    const child = valid()
    setValue(child, '9.1[2]/9.1.1', 'kind')
    expect(checkDoc(child)).toEqual([{ kind: 'answer-and-group', where: '9.1' }])
  })
})

describe('orphansOf', () => {
  it('is empty for a document where every row has its marker', () => {
    expect(orphansOf(valid())).toEqual([])
    expect(orphansOf(new Y.Doc())).toEqual([])
  })

  it('lists the answers under a row without a marker, sorted', () => {
    const doc = valid()
    setValue(doc, '2.1[5]/2.1.2', 'wees')
    setValue(doc, '2.1[5]/2.1.1', 'wees')
    rootsOf(doc).instances.delete('2.1[5]')
    answerText(doc, '4.2[0]/4.2.t').insert(0, 'alleen tekst')
    rootsOf(doc).answers.set('niet/geldig', { v: 1 })
    for (const replica of [doc, reloaded(doc)]) {
      expect(orphansOf(replica)).toEqual(['2.1[5]/2.1.1', '2.1[5]/2.1.2', '4.2[0]/4.2.t'])
    }
    addInstance(doc, '2.1', 5)
    expect(orphansOf(doc)).toEqual(['4.2[0]/4.2.t'])
  })

  it('lists the answer of a repeatable question without sub-questions when its row is gone', () => {
    const doc = valid()
    setValue(doc, '7.1[0]', 'de rij die het formulier altijd toont')
    setValue(doc, '7.1[1]', 'wees')
    setValue(doc, '7.1[1000000]', 'geen rijadres')
    for (const replica of [doc, reloaded(doc)]) expect(orphansOf(replica)).toEqual(['7.1[1]'])

    addInstance(doc, '7.1', 1)
    expect(orphansOf(doc)).toEqual(['7.1[0]'])
    addInstance(doc, '7.1', 0)
    expect(orphansOf(doc)).toEqual([])
  })

  it('skips row markers it cannot read', () => {
    const doc = valid()
    rootsOf(doc).instances.set('geen marker', true)
    setValue(doc, '7.1[0]', 'rij 0')
    expect(orphansOf(doc)).toEqual([])
  })
})
