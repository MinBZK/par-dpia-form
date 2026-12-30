import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { InvalidAddressError, InvalidStateError, MalformedDocError } from '../../src/errors.js'
import { answerText, readAnswer, rootsOf } from '../../src/layout.js'
import { OUTPUT_SCHEMA_URL, applyStateToDoc, docFromState, stateFromDoc } from '../../src/translate.js'
import type { AssessmentState } from '../../src/types.js'
import { reloaded } from '../helpers/replicas.js'
import { schemaErrors } from '../helpers/schema.js'
import { AT, LATER, URN, answer, isText, never, stamp, stateOf } from '../helpers/states.js'

const IMAGE = { data: 'data:image/png;base64,iVBORw0KGgo=', title: 'Gegevensstromen', source: 'eigen tekening' }

const problemsOf = (read: () => unknown): unknown => {
  try {
    read()
  } catch (error) {
    if (error instanceof MalformedDocError) return error.problems
    throw error
  }
  return 'no error'
}

/** A string inside `depth` arrays. */
function nested(depth: number): unknown {
  let value: unknown = 'bodem'
  for (let level = 0; level < depth; level++) value = [value]
  return value
}

const full = (): AssessmentState => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { createdAt: AT, urn: URN, completedTasks: ['0', '2'] },
  answers: {
    '0.1': answer('Inleiding'),
    '0.2': answer(['a', 'b']),
    '0.3': answer(null),
    '0.4': answer(IMAGE),
    '9.1': answer('Een **lang** antwoord.\n\nMet twee alinea’s.'),
    '2.1': [
      { _index: 0, '2.1.1': answer('E-mailadres'), '2.1.t': answer('Voor de nieuwsbrief.') },
      { _index: 2, '2.1.1': answer('Telefoon') },
      { _index: 5 },
    ],
  },
  _prescanAnswers: {
    '1.1': answer('ja'),
    '3.1': [{ _index: 0, '3.1.1': answer('x') }],
  },
})

describe('docFromState', () => {
  it('lays a state out flat', () => {
    const doc = docFromState(full(), { isText })
    const { meta, answers, instances, completed, prescan } = rootsOf(doc)
    expect(meta.toJSON()).toEqual({ urn: URN, layout: 1 })
    expect(answers.toJSON()).toEqual({
      '0.1': { v: 'Inleiding' },
      '0.2': { v: ['a', 'b'] },
      '0.3': { v: null },
      '0.4': { v: IMAGE },
      '9.1': { t: 1 },
      '2.1[0]/2.1.1': { v: 'E-mailadres' },
      '2.1[0]/2.1.t': { t: 1 },
      '2.1[2]/2.1.1': { v: 'Telefoon' },
    })
    expect(answerText(doc, '9.1').toString()).toBe('Een **lang** antwoord.\n\nMet twee alinea’s.')
    expect(answerText(doc, '2.1[0]/2.1.t').toString()).toBe('Voor de nieuwsbrief.')
    expect(instances.toJSON()).toEqual({ '2.1[0]': true, '2.1[2]': true, '2.1[5]': true })
    expect(completed.toJSON()).toEqual({ '0': true, '2': true })
    expect(prescan.toJSON()).toEqual({
      '1.1': { value: 'ja', lastEditedAt: AT },
      '3.1': [{ _index: 0, '3.1.1': { value: 'x', lastEditedAt: AT } }],
    })
    expect([...doc.share.keys()].sort()).toEqual([
      'answers',
      'completed',
      'instances',
      'meta',
      'prescan',
      't:2.1[0]/2.1.t',
      't:9.1',
    ])
  })

  it('keeps timestamps and other answer properties out of the document', () => {
    const doc = docFromState(stateOf({ '0.1': answer('a', { lastEditedBy: 'sam', lastEditedAt: LATER }) }), { isText })
    expect(JSON.stringify(rootsOf(doc).answers.toJSON())).toBe('{"0.1":{"v":"a"}}')
  })

  it('gives the same bytes for the same state on every run', () => {
    const encode = (): Uint8Array => {
      const doc = new Y.Doc()
      doc.clientID = 1
      applyStateToDoc(doc, full(), { isText })
      return Y.encodeStateAsUpdate(doc)
    }
    expect(encode()).toEqual(encode())
  })

  it('does not depend on the key order of the state', () => {
    const state = full()
    const shuffled: AssessmentState = { ...state, answers: Object.fromEntries(Object.entries(state.answers).reverse()) }
    const encode = (from: AssessmentState): Uint8Array => {
      const doc = new Y.Doc()
      doc.clientID = 1
      applyStateToDoc(doc, from, { isText })
      return Y.encodeStateAsUpdate(doc)
    }
    expect(encode(shuffled)).toEqual(encode(state))
  })

  it('makes the urn well formed, so the replica that wrote it holds what every other replica receives', () => {
    const state: AssessmentState = { metadata: { urn: 'urn:nl:dpia:3.0\uD83D' }, answers: {} }
    const doc = docFromState(state, { isText })
    expect(rootsOf(doc).meta.get('urn')).toBe('urn:nl:dpia:3.0\uFFFD')
    expect(stateFromDoc(doc).metadata.urn).toBe('urn:nl:dpia:3.0\uFFFD')
    for (const replica of [doc, reloaded(doc)]) expect(applyStateToDoc(replica, state, { isText })).toBe(0)
  })

  it('stores an entry it does not understand as it is', () => {
    const state = stateOf({ '2.1': [{ _index: 0, '2.1.1': 7, '2.1.2': { note: 'geen value' }, '2.1.3': 'los' }] })
    const doc = docFromState(state, { isText })
    expect(rootsOf(doc).answers.toJSON()).toEqual({
      '2.1[0]/2.1.1': { r: 7 },
      '2.1[0]/2.1.2': { r: { note: 'geen value' } },
      '2.1[0]/2.1.3': { r: 'los' },
    })
    expect(stateFromDoc(reloaded(doc)).answers).toEqual(state.answers)
  })
})

describe('applyStateToDoc: what it refuses', () => {
  const refuses = (state: unknown, error: Error): void => {
    const doc = docFromState(stateOf({ '0.1': answer('blijft') }), { isText })
    const before = Y.encodeStateAsUpdate(doc)
    expect(() => applyStateToDoc(doc, state as AssessmentState, { isText })).toThrow(error)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  }

  it.each([
    ['null', null],
    ['a list', []],
    ['no metadata', { answers: {} }],
    ['metadata that is a list', { metadata: [], answers: {} }],
    ['no answers', { metadata: { urn: URN } }],
    ['answers that are a list', { metadata: { urn: URN }, answers: [] }],
  ])('a state that is %s', (_name, state) => {
    refuses(state, new InvalidStateError('the state needs a metadata object and an answers object'))
  })

  it('a state without urn', () => {
    refuses({ metadata: {}, answers: {} }, new InvalidStateError('metadata.urn is missing'))
    refuses({ metadata: { urn: 3 }, answers: {} }, new InvalidStateError('metadata.urn is missing'))
  })

  it('completedTasks that are not task ids', () => {
    const error = new InvalidStateError('metadata.completedTasks is not a list of task ids')
    refuses({ metadata: { urn: URN, completedTasks: '1' }, answers: {} }, error)
    refuses({ metadata: { urn: URN, completedTasks: ['1', 2] }, answers: {} }, error)
    refuses({ metadata: { urn: URN, completedTasks: ['__proto__'] }, answers: {} }, error)
  })

  it('prescan answers that are not an object', () => {
    refuses(stateOf({}, { _prescanAnswers: [] }), new InvalidStateError('_prescanAnswers is not an object'))
    refuses(
      stateOf({}, { _prescanAnswers: { 'niet goed': answer('x') } }),
      new InvalidAddressError('"niet goed" is not an answer key'),
    )
  })

  it('an answer that is neither an answer nor a list of rows', () => {
    const error = new InvalidStateError('"0.1" is neither an answer nor a list of rows')
    refuses(stateOf({ '0.1': 'ja' }), error)
    refuses(stateOf({ '0.1': null }), error)
    refuses(stateOf({ '0.1': { lastEditedAt: AT } }), error)
  })

  it('a state in the older form, with the answers wrapped in a namespace', () => {
    refuses(
      stateOf({ dpia: { '0.1': answer('oud') } }),
      new InvalidStateError('"dpia" is neither an answer nor a list of rows'),
    )
  })

  it('keys and rows outside the grammar', () => {
    refuses(stateOf({ 'a.b': answer('x') }), new InvalidAddressError('"a.b" is not an answer key'))
    refuses(stateOf({ '2.1': ['rij'] }), new InvalidStateError('a row of "2.1" is not an object'))
    refuses(stateOf({ '2.1': [{ '2.1.1': answer('x') }] }), new InvalidAddressError('undefined is not a row index'))
    refuses(stateOf({ '2.1': [{ _index: 1.5 }] }), new InvalidAddressError('1.5 is not a row index'))
    refuses(
      stateOf({ '2.1': [{ _index: 0, 'x y': answer('x') }] }),
      new InvalidAddressError('"x y" is not an answer key'),
    )
    refuses(stateOf({ 'a.b': [{ _index: 0 }] }), new InvalidAddressError('"a.b" is not a group key'))
  })

  it('a key longer than 128 characters or a row index of more than 6 digits, which the schema lets through', () => {
    const longest = `1.${'a'.repeat(126)}`
    const tooLong = `${longest}a`
    const within = (answers: AssessmentState['answers']): AssessmentState => ({
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { urn: URN, createdAt: AT, completedTasks: [longest] },
      answers,
      _prescanAnswers: { [longest]: answer('past') },
    })
    const fits = within({ [longest]: [{ _index: 999_999, [longest]: answer('past') }] })
    expect(schemaErrors(fits)).toBe('')
    expect(stateFromDoc(docFromState(fits, { isText }), { previous: fits })).toEqual(fits)
    expect(schemaErrors(within({ [tooLong]: answer('x'), '2.1': [{ _index: 1_000_000 }] }))).toBe('')

    refuses(stateOf({ [tooLong]: answer('x') }), new InvalidAddressError(`"${tooLong}" is not an answer key`))
    refuses(stateOf({ [tooLong]: [{ _index: 0 }] }), new InvalidAddressError(`"${tooLong}" is not a group key`))
    refuses(
      stateOf({ '2.1': [{ _index: 0, [tooLong]: answer('x') }] }),
      new InvalidAddressError(`"${tooLong}" is not an answer key`),
    )
    refuses(stateOf({ '2.1': [{ _index: 1_000_000 }] }), new InvalidAddressError('1000000 is not a row index'))
    refuses(
      stateOf({}, { _prescanAnswers: { [tooLong]: answer('x') } }),
      new InvalidAddressError(`"${tooLong}" is not an answer key`),
    )
    refuses(
      { metadata: { urn: URN, completedTasks: [tooLong] }, answers: {} },
      new InvalidStateError('metadata.completedTasks is not a list of task ids'),
    )
  })

  it('values that are not JSON', () => {
    refuses(stateOf({ '0.1': answer(new Date(0)) }), new InvalidStateError('the state holds a value that is not JSON'))
    refuses(
      stateOf({ '0.1': answer(Number.NaN) }),
      new InvalidStateError('the state holds a number that is not finite'),
    )
    refuses(
      stateOf({ '0.1': answer(JSON.parse('{"__proto__": 1}')) }),
      new InvalidStateError('"__proto__" cannot be a key in the state'),
    )
  })

  it('a value nested deeper than 16 levels, however deep', () => {
    const error = new InvalidStateError('the state holds a value nested deeper than 16 levels')
    for (const depth of [17, 100_000]) {
      refuses(stateOf({ '0.1': answer(nested(depth)) }), error)
      refuses(stateOf({ '2.1': [{ _index: 0, '2.1.9': nested(depth) }] }), error)
      refuses(stateOf({}, { _prescanAnswers: { '1.1': nested(depth) } }), error)
    }
    const fits = stateOf({ '0.1': answer(nested(16)) }, { _prescanAnswers: { '1.1': nested(16) } })
    expect(stateFromDoc(reloaded(docFromState(fits, { isText })), { previous: fits }).answers).toEqual(fits.answers)
  })

  it('an isText that throws', () => {
    const doc = docFromState(stateOf({ '0.1': answer('blijft'), '0.2': answer('gaat weg') }), { isText })
    const before = Y.encodeStateAsUpdate(doc)
    const failing = (): boolean => {
      throw new Error('geen definitie')
    }
    expect(() =>
      applyStateToDoc(doc, stateOf({ '0.1': answer('blijft'), '0.3': answer('nieuw') }), { isText: failing }),
    ).toThrow('geen definitie')
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })

  it('a state for another questionnaire', () => {
    refuses(
      { metadata: { urn: 'urn:nl:iama:1.0' }, answers: {} },
      new InvalidStateError('the state is for urn:nl:iama:1.0, the document holds urn:nl:dpia:3.0'),
    )
  })

  it('takes a state for another version of the questionnaire', () => {
    const doc = docFromState(stateOf({ '0.1': answer('blijft') }), { isText })
    const renewed = { ...stateOf({ '0.1': answer('blijft') }), metadata: { urn: 'urn:nl:dpia:4.0' } }
    expect(applyStateToDoc(doc, renewed, { isText })).toBe(1)
    expect(rootsOf(doc).meta.get('urn')).toBe('urn:nl:dpia:4.0')
    expect(applyStateToDoc(doc, renewed, { isText })).toBe(0)
  })

  it('a document with a layout it does not know', () => {
    const doc = new Y.Doc()
    rootsOf(doc).meta.set('layout', 2)
    expect(() => applyStateToDoc(doc, stateOf({}), { isText })).toThrow(MalformedDocError)
    expect(rootsOf(doc).meta.has('urn')).toBe(false)
  })
})

describe('applyStateToDoc: the writes it makes', () => {
  it('counts them, and makes none the second time', () => {
    const doc = new Y.Doc()
    // urn, layout, 8 answers, 3 rows, 2 completed sections, 2 prescan keys
    expect(applyStateToDoc(doc, full(), { isText })).toBe(17)
    let transactions = 0
    doc.on('update', () => transactions++)
    expect(applyStateToDoc(doc, full(), { isText })).toBe(0)
    expect(applyStateToDoc(reloaded(doc), full(), { isText })).toBe(0)
    expect(transactions).toBe(0)
  })

  it('writes one change for one changed answer, under the given origin', () => {
    const doc = docFromState(full(), { isText })
    const seen: { size: number; origin: unknown }[] = []
    doc.on('update', (update: Uint8Array, origin: unknown) => seen.push({ size: update.length, origin }))

    const next = full()
    next.answers['9.1'] = answer('Een **lang** antwoord!\n\nMet twee alinea’s.')
    expect(applyStateToDoc(doc, next, { isText, origin: 'rest' })).toBe(1)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.origin).toBe('rest')
    expect(seen[0]?.size).toBeLessThan(40)
    expect(answerText(doc, '9.1').toString()).toBe('Een **lang** antwoord!\n\nMet twee alinea’s.')
  })

  it('removes what the state no longer holds', () => {
    const doc = docFromState(full(), { isText })
    const next = stateOf({ '0.1': answer('Inleiding'), '2.1': [{ _index: 2, '2.1.1': answer('Telefoon') }] })
    // 6 answers, 2 rows, 2 completed sections, 2 prescan keys
    expect(applyStateToDoc(doc, next, { isText })).toBe(12)
    const after = reloaded(doc)
    expect(rootsOf(after).answers.toJSON()).toEqual({ '0.1': { v: 'Inleiding' }, '2.1[2]/2.1.1': { v: 'Telefoon' } })
    expect(answerText(after, '9.1').toString()).toBe('')
    expect(rootsOf(after).instances.toJSON()).toEqual({ '2.1[2]': true })
    expect(rootsOf(after).completed.size).toBe(0)
    expect(rootsOf(after).prescan.size).toBe(0)
    expect(stateFromDoc(after, { previous: next }).answers).toEqual(next.answers)
  })

  it('removes a text that has no entry', () => {
    const doc = docFromState(stateOf({}), { isText })
    answerText(doc, '9.1').insert(0, 'los')
    expect(applyStateToDoc(doc, stateOf({}), { isText })).toBe(1)
    expect(readAnswer(doc, '9.1')).toBeUndefined()
  })

  it('changes a value, a raw entry and a prescan key', () => {
    const doc = docFromState(
      stateOf(
        { '0.1': answer('a'), '2.1': [{ _index: 0, '2.1.9': 1 }] },
        { _prescanAnswers: { '1.1': answer('ja'), '1.2': answer('nee') } },
      ),
      { isText },
    )
    const next = stateOf(
      { '0.1': answer('b'), '2.1': [{ _index: 0, '2.1.9': 2 }] },
      { _prescanAnswers: { '1.1': answer('nee'), '1.2': answer('nee') } },
    )
    expect(applyStateToDoc(doc, next, { isText })).toBe(3)
    expect(applyStateToDoc(doc, next, { isText })).toBe(0)
    expect(stateFromDoc(doc, { previous: next })).toEqual({ $schema: OUTPUT_SCHEMA_URL, ...next })
  })

  it('replaces a prescan entry that is not JSON', () => {
    const doc = docFromState(stateOf({}, { _prescanAnswers: { '1.1': answer('ja') } }), { isText })
    rootsOf(doc).prescan.set('1.1', new Y.Map())
    expect(applyStateToDoc(doc, stateOf({}, { _prescanAnswers: { '1.1': answer('ja') } }), { isText })).toBe(1)
    expect(rootsOf(doc).prescan.get('1.1')).toEqual({ value: 'ja', lastEditedAt: AT })
  })

  it('replaces a raw entry the layout does not allow', () => {
    const next = stateOf({ '0.5': answer('echt'), '2.1': [{ _index: 0, '2.1.2': answer('echt'), '2.1.9': 4 }] })
    const doc = docFromState(stateOf({ '2.1': [{ _index: 0 }] }), { isText })
    const { answers } = rootsOf(doc)
    answers.set('0.5', { r: 7 })
    answers.set('0.6', { r: 7 })
    answers.set('2.1[0]/2.1.2', { r: { value: 'vervalst' } })
    answers.set('2.1[0]/2.1.9', { r: { value: 'vervalst' } })
    expect(applyStateToDoc(doc, next, { isText })).toBe(4)
    expect(stateFromDoc(reloaded(doc), { previous: next })).toEqual({ $schema: OUTPUT_SCHEMA_URL, ...next })
  })

  it('makes none the second time when a value with content became an empty text', () => {
    const doc = docFromState(stateOf({ '9.1': answer(['a']) }), { isText })
    expect(applyStateToDoc(doc, stateOf({ '9.1': answer('') }), { isText })).toBe(1)
    expect(applyStateToDoc(doc, stateOf({ '9.1': answer('') }), { isText })).toBe(0)
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: '' })
  })

  it('does not write timestamps: a state that differs only there gives no write', () => {
    const doc = docFromState(stateOf({ '0.1': answer('a') }), { isText })
    expect(applyStateToDoc(doc, stateOf({ '0.1': answer('a', { lastEditedAt: LATER }) }), { isText })).toBe(0)
  })
})

describe('applyStateToDoc: the kind of an answer', () => {
  it('asks isText with the task id, only for a string', () => {
    const asked: string[] = []
    const ask = (taskId: string): boolean => {
      asked.push(taskId)
      return false
    }
    docFromState(
      stateOf({
        '0.1': answer('a'),
        '0.2': answer(['a']),
        '0.3': answer(null),
        '1.a[2]': answer('b'),
        '2.1': [{ _index: 4, '2.1.1': answer('c'), '2.1.2[1]': answer('d') }],
      }),
      { isText: ask },
    )
    expect(asked.sort()).toEqual(['0.1', '1.a', '2.1.1', '2.1.2'])
  })

  it('keeps an existing answer the kind it has', () => {
    const doc = docFromState(stateOf({ '0.1': answer('kort'), '9.1': answer('lang') }), { isText })
    const next = stateOf({ '0.1': answer('kort en bondig'), '9.1': answer('lang en breed') })
    applyStateToDoc(doc, next, { isText: (taskId) => taskId === '0.1' })
    expect(readAnswer(doc, '0.1')).toEqual({ kind: 'value', value: 'kort en bondig' })
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'lang en breed' })
  })

  it('keeps an empty text answer text', () => {
    const doc = docFromState(stateOf({ '9.1': answer('') }), { isText })
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: '' })
    applyStateToDoc(doc, stateOf({ '9.1': answer('gevuld') }), { isText: never })
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'gevuld' })
  })

  it('turns an empty value into text when the caller says it is text', () => {
    const doc = docFromState(stateOf({ '9.1': answer(null), '9.2': answer('') }), { isText: never })
    applyStateToDoc(doc, stateOf({ '9.1': answer('nu tekst'), '9.2': answer('ook') }), { isText: () => true })
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'text', value: 'nu tekst' })
    expect(readAnswer(doc, '9.2')).toEqual({ kind: 'text', value: 'ook' })
  })

  it('turns a text into a value when the state holds something that is not a string', () => {
    const doc = docFromState(stateOf({ '9.1': answer('tekst') }), { isText })
    applyStateToDoc(doc, stateOf({ '9.1': answer(['a']) }), { isText })
    expect(readAnswer(doc, '9.1')).toEqual({ kind: 'value', value: ['a'] })
    expect(answerText(doc, '9.1').toString()).toBe('')
  })

  it('takes over a text that sits behind a value entry', () => {
    const doc = docFromState(stateOf({ '0.1': answer('waarde') }), { isText: never })
    answerText(doc, '0.1').insert(0, 'getypt')
    expect(stateFromDoc(doc).answers).toEqual({ '0.1': { value: 'getypt' } })
    expect(applyStateToDoc(doc, stateOf({ '0.1': answer('getypt!') }), { isText: never })).toBe(1)
    expect(rootsOf(doc).answers.get('0.1')).toEqual({ t: 1 })
    expect(answerText(doc, '0.1').toString()).toBe('getypt!')
  })
})

describe('stateFromDoc', () => {
  it('gives back the state it was made from', () => {
    const state = full()
    const doc = docFromState(state, { isText })
    expect(stateFromDoc(doc, { previous: state })).toEqual(state)
    expect(stateFromDoc(reloaded(doc), { previous: state })).toEqual(state)
    expect(JSON.stringify(stateFromDoc(reloaded(doc), { previous: state }))).toBe(
      JSON.stringify(stateFromDoc(doc, { previous: state })),
    )
  })

  it('without a previous state gives values only', () => {
    const doc = docFromState(full(), { isText })
    expect(stateFromDoc(doc)).toEqual({
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { urn: URN, completedTasks: ['0', '2'] },
      answers: {
        '0.1': { value: 'Inleiding' },
        '0.2': { value: ['a', 'b'] },
        '0.3': { value: null },
        '0.4': { value: IMAGE },
        '9.1': { value: 'Een **lang** antwoord.\n\nMet twee alinea’s.' },
        '2.1': [
          { _index: 0, '2.1.1': { value: 'E-mailadres' }, '2.1.t': { value: 'Voor de nieuwsbrief.' } },
          { _index: 2, '2.1.1': { value: 'Telefoon' } },
          { _index: 5 },
        ],
      },
      _prescanAnswers: full()._prescanAnswers,
    })
  })

  it('gives a state the schema accepts when every answer is stamped', () => {
    const doc = docFromState(full(), { isText })
    const state = stateFromDoc(doc, { previous: { metadata: { urn: URN, createdAt: AT }, answers: {} }, stamp })
    expect(schemaErrors(state)).toBe('')
    expect(schemaErrors(stateFromDoc(doc))).not.toBe('')
  })

  it('stamps only what changed, and gives the stamp the address', () => {
    const previous = stateOf({
      '0.1': answer('zelfde', { lastEditedBy: 'sam' }),
      '0.2': answer('anders'),
      '2.1': [{ _index: 0, '2.1.1': answer('rij'), '2.1.9': 4 }],
    })
    const doc = docFromState(previous, { isText })
    applyStateToDoc(
      doc,
      stateOf({
        '0.1': answer('zelfde'),
        '0.2': answer('veranderd'),
        '0.3': answer('nieuw'),
        '2.1': [{ _index: 0, '2.1.1': answer('rij'), '2.1.9': answer('nu een antwoord') }],
      }),
      { isText },
    )
    const stamped: string[] = []
    const state = stateFromDoc(doc, {
      previous,
      stamp: (address) => {
        stamped.push(address)
        return { lastEditedAt: LATER, value: 'een stempel kan de waarde niet vervangen' }
      },
    })
    expect(stamped.sort()).toEqual(['0.2', '0.3', '2.1[0]/2.1.9'])
    expect(state.answers).toEqual({
      '0.1': { value: 'zelfde', lastEditedAt: AT, lastEditedBy: 'sam' },
      '0.2': { value: 'veranderd', lastEditedAt: LATER },
      '0.3': { value: 'nieuw', lastEditedAt: LATER },
      '2.1': [
        {
          _index: 0,
          '2.1.1': { value: 'rij', lastEditedAt: AT },
          '2.1.9': { value: 'nu een antwoord', lastEditedAt: LATER },
        },
      ],
    })
  })

  it('writes value first, then the other properties', () => {
    const previous = stateOf({ '0.1': answer('a') })
    const doc = docFromState(previous, { isText })
    expect(JSON.stringify(stateFromDoc(doc, { previous }).answers)).toBe(`{"0.1":{"value":"a","lastEditedAt":"${AT}"}}`)
  })

  it('carries over what it does not know from the previous state', () => {
    const previous: AssessmentState = {
      $schema: 'een oudere url',
      metadata: { urn: URN, createdAt: AT, completedTasks: ['9'], exportedBy: 'sam' },
      answers: {},
      _prescanAnswers: { '1.1': answer('oud') },
      extra: { keep: true },
    }
    const doc = docFromState(stateOf({ '0.1': answer('a') }), { isText })
    expect(stateFromDoc(doc, { previous })).toEqual({
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { urn: URN, createdAt: AT, exportedBy: 'sam' },
      answers: { '0.1': { value: 'a' } },
      extra: { keep: true },
    })
  })

  it('sorts keys by code unit, rows by index and completed sections by number', () => {
    const doc = docFromState(
      {
        metadata: { urn: URN, completedTasks: ['10', '2', '2.b', '2.a', '1'] },
        answers: {
          '10.1': answer('a'),
          '2.1': [{ _index: 10 }, { _index: 2, '2.1.2': answer('b'), '2.1.10': answer('c') }, { _index: 0 }],
          '1.1': answer('d'),
        },
        _prescanAnswers: { '2.1': answer('e'), '1.1': answer('f') },
      },
      { isText },
    )
    const state = stateFromDoc(reloaded(doc))
    expect(Object.keys(state.answers)).toEqual(['1.1', '10.1', '2.1'])
    expect((state.answers['2.1'] as { _index: number }[]).map((row) => row._index)).toEqual([0, 2, 10])
    expect(Object.keys((state.answers['2.1'] as object[])[1] as object)).toEqual(['_index', '2.1.10', '2.1.2'])
    expect(state.metadata.completedTasks).toEqual(['1', '2', '2.a', '2.b', '10'])
    expect(Object.keys(state._prescanAnswers as object)).toEqual(['1.1', '2.1'])
    expect(Object.keys(state)).toEqual(['$schema', 'metadata', 'answers', '_prescanAnswers'])
  })

  it('shows a row that has an answer but no marker', () => {
    const doc = docFromState(stateOf({ '2.1': [{ _index: 0 }] }), { isText })
    rootsOf(doc).answers.set('2.1[3]/2.1.1', { v: 'wees' })
    answerText(doc, '4.2[1]/4.2.t').insert(0, 'alleen tekst')
    expect(stateFromDoc(doc).answers).toEqual({
      '2.1': [{ _index: 0 }, { _index: 3, '2.1.1': { value: 'wees' } }],
      '4.2': [{ _index: 1, '4.2.t': { value: 'alleen tekst' } }],
    })
  })

  it('hands out copies', () => {
    const doc = docFromState(stateOf({ '0.2': answer(['a']) }, { _prescanAnswers: { '1.1': answer(['p']) } }), {
      isText,
    })
    const state = stateFromDoc(doc)
    ;(state.answers['0.2'] as { value: string[] }).value.push('b')
    ;((state._prescanAnswers as Record<string, { value: string[] }>)['1.1'] as { value: string[] }).value.push('q')
    expect(stateFromDoc(doc).answers).toEqual({ '0.2': { value: ['a'] } })
    expect(stateFromDoc(doc)._prescanAnswers).toEqual({ '1.1': { value: ['p'], lastEditedAt: AT } })
  })

  it('throws on a document that does not follow the layout', () => {
    expect(() => stateFromDoc(new Y.Doc())).toThrow(MalformedDocError)
    const doc = docFromState(stateOf({}), { isText })
    rootsOf(doc).answers.set('0.1', new Y.Text('genest'))
    try {
      stateFromDoc(doc)
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(MalformedDocError)
      expect((error as MalformedDocError).problems).toEqual([{ kind: 'nested-type', where: 'answers#0.1' }])
    }
  })

  it('throws that same error, not a RangeError, on a value nested thousands deep', () => {
    for (const write of [
      (doc: Y.Doc) => rootsOf(doc).answers.set('0.1', { v: nested(3000) }),
      (doc: Y.Doc) => rootsOf(doc).answers.set('2.1[0]/2.1.9', { r: nested(3000) }),
      (doc: Y.Doc) => rootsOf(doc).prescan.set('1.1', nested(3000)),
    ]) {
      const doc = docFromState(stateOf({ '0.1': answer('a') }), { isText })
      write(doc)
      expect(problemsOf(() => stateFromDoc(doc))).toHaveLength(1)
    }
  })

  it('refuses a row marker that is not true, which a state would not show', () => {
    const doc = docFromState(stateOf({ '2.1': [{ _index: 0 }] }), { isText })
    rootsOf(doc).instances.set('2.1[0]', 'x'.repeat(2_000_000))
    expect(problemsOf(() => stateFromDoc(doc))).toEqual([{ kind: 'value', where: 'instances#2.1[0]' }])
  })

  it('refuses a raw entry that would read back as an answer nobody stamped', () => {
    const forged = { value: 'vervalst', lastEditedAt: '1999-01-01T00:00:00.000Z', lastEditedBy: 'iemand anders' }
    const holding = (address: string, raw: unknown): Y.Doc => {
      const source = docFromState(stateOf({ '2.1': [{ _index: 0, '2.1.1': answer('rij') }] }), { isText })
      rootsOf(source).answers.set(address, { r: raw })
      return reloaded(source)
    }
    const refused = (address: string, raw: unknown): void => {
      expect(problemsOf(() => stateFromDoc(holding(address, raw), { stamp }))).toEqual([
        { kind: 'entry', where: `answers#${address}` },
      ])
    }
    refused('2.1[0]/2.1.2', forged)
    refused('0.5', forged)
    // Outside a row the state has no place for anything but an answer.
    refused('0.5', 7)
    refused('3.1', [{ _index: 0, '3.1.1': forged }])

    expect(stateFromDoc(holding('2.1[0]/2.1.2', { note: 'geen value' }), { stamp }).answers).toEqual({
      '2.1': [{ _index: 0, '2.1.1': { value: 'rij', lastEditedAt: LATER }, '2.1.2': { note: 'geen value' } }],
    })
  })

  it('refuses a document for another questionnaire than the previous state or the urn asked for', () => {
    const state = stateOf({ '0.1': answer('a') })
    const doc = docFromState(state, { isText })
    expect(stateFromDoc(doc, { urn: URN }).metadata.urn).toBe(URN)
    expect(stateFromDoc(doc, { previous: state, urn: URN })).toEqual({ $schema: OUTPUT_SCHEMA_URL, ...state })

    rootsOf(doc).meta.set('urn', 'urn:nl:iama:1.0')
    expect(stateFromDoc(doc).metadata.urn).toBe('urn:nl:iama:1.0')
    const expected = [{ kind: 'meta', where: 'meta#urn' }]
    expect(problemsOf(() => stateFromDoc(reloaded(doc), { previous: state }))).toEqual(expected)
    expect(problemsOf(() => stateFromDoc(reloaded(doc), { urn: URN }))).toEqual(expected)
  })

  it('refuses a previous state and a urn that contradict each other', () => {
    const state = stateOf({})
    const doc = docFromState(state, { isText })
    expect(() => stateFromDoc(doc, { previous: state, urn: 'urn:nl:iama:1.0' })).toThrow(
      new InvalidStateError('the previous state is for urn:nl:dpia:3.0, not for urn:nl:iama:1.0'),
    )
  })

  it('refuses a previous state that is not a state', () => {
    const doc = docFromState(stateOf({}), { isText })
    expect(() => stateFromDoc(doc, { previous: { answers: {} } as never })).toThrow(InvalidStateError)
  })
})
