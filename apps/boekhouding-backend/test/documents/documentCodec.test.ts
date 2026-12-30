import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyStateToDoc, LAYOUT_VERSION, OUTPUT_SCHEMA_URL, stateFromDoc } from '@overheid-assessment/sync'
import {
  catchUp,
  emptied,
  leadState,
  MAX_CLIENT_IDS,
  MAX_GENERATION,
  MAX_OPEN_TEXTS,
  MAX_PIECES,
  MAX_REMOVED,
  syncState,
  type StoredDocument,
  type SyncOutcome,
} from '../../src/documents/documentCodec.js'
import { stateLimitError } from '../../src/utils/stateLimits.js'
import { validateState } from '../../src/utils/validateState.js'
import { versionContent, versionHash } from '../../src/utils/versionHash.js'
import { afterPages } from '../helpers/documentClient.js'

const URN = 'urn:nl:dpia:3.0'
const AT = '2026-01-01T00:00:00.000Z'

const answer = (value: unknown, more: Record<string, unknown> = {}) => ({ value, lastEditedAt: AT, ...more })

const stateOf = (answers: Record<string, unknown>, more: Record<string, unknown> = {}, urn = URN) => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { urn, createdAt: AT },
  answers,
  ...more,
})

type Held = Extract<SyncOutcome, { state: Uint8Array }>

function held(outcome: SyncOutcome): Held {
  if (outcome.kind === 'skipped') throw new Error(`skipped: ${outcome.error}`)
  return outcome
}

const asStored = ({ generation, state }: Held): StoredDocument => ({ generation, layout: LAYOUT_VERSION, state })

const create = (state: unknown): StoredDocument => asStored(held(syncState(undefined, state)))

function open(bytes: Uint8Array): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  return doc
}

const clientsOf = (bytes: Uint8Array): number[] => [...open(bytes).store.clients.keys()]

const start = stateOf({
  '1.1': answer('Een voorstel.'),
  '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres'), '2.3': answer('Toelichting') }],
})

describe('the first save', () => {
  it('makes a document of generation 1 that holds the state', () => {
    const outcome = held(syncState(undefined, start))
    expect(outcome).toMatchObject({ kind: 'created', generation: 1 })
    expect(stateFromDoc(open(outcome.state), { previous: start })).toEqual(start)
    expect(clientsOf(outcome.state)).toEqual([1])
  })

  it('keeps open text per character and any other answer as one value', () => {
    const doc = open(create(start).state)
    expect(doc.getMap('answers').get('1.1')).toEqual({ t: 1 })
    expect(doc.getMap('answers').get('2.1[0]/2.1.1')).toEqual({ v: 'E-mailadres' })
  })
})

describe('a later save', () => {
  it('writes the difference under the client id of the generation', () => {
    const next = stateOf({ ...start.answers, '1.1': answer('Een beter voorstel.') })
    const outcome = held(syncState(create(start), next))
    expect(outcome).toMatchObject({ kind: 'updated', generation: 1 })
    expect(clientsOf(outcome.state)).toEqual([1])
    expect(stateFromDoc(open(outcome.state), { previous: next })).toEqual(next)
  })

  it('that changes nothing the document holds gives the same bytes back', () => {
    const stored = create(start)
    const later = { ...start, metadata: { ...start.metadata, createdAt: '2026-02-02T00:00:00.000Z' } }
    const outcome = held(syncState(stored, later))
    expect(outcome.kind).toBe('unchanged')
    expect(outcome.state).toBe(stored.state)
  })

  it('leaves nothing of a removed text or value in the bytes', () => {
    const secret = stateOf({ '1.1': answer('Naam: Geheimschrift'), '2.1.1': answer('Kluisnummer') })
    const stored = create(secret)
    expect(Buffer.from(stored.state).includes('Geheimschrift')).toBe(true)
    expect(Buffer.from(stored.state).includes('Kluisnummer')).toBe(true)

    const { kind, state } = held(syncState(stored, stateOf({ '1.1': answer('Naam: ') })))
    expect(kind).toBe('updated')
    expect(Buffer.from(state).includes('Geheim')).toBe(false)
    expect(Buffer.from(state).includes('Kluisnummer')).toBe(false)
  })

  // A save that goes on where the last one stopped adds what was typed. One
  // that turns to another field leaves some bytes to say where it was.
  it.each([
    ['in one field', 1, 0.1],
    ['going back and forth between two fields', 2, 16],
  ])('stays small over a thousand saves of someone who types, %s', (_name, fields, bytesPerSave) => {
    const line = 'De verwerking is nodig voor een taak van algemeen belang. '.repeat(50)
    const texts = ['', '']
    let stored = create(start)
    const before = stored.state.length
    for (let n = 0; n < 1000; n++) {
      const field = n % fields
      texts[field] = line.slice(0, texts[field].length + 2)
      stored = asStored(held(syncState(stored, stateOf({
        ...start.answers,
        '1.1': answer(texts[0]),
        '2.3': answer(texts[1]),
      }))))
    }
    expect(stored.generation).toBe(1)
    expect(clientsOf(stored.state)).toEqual([1])
    expect(stored.state.length - before - texts.join('').length).toBeLessThan(1000 * bytesPerSave)
  })
})

describe('what a version is made of survives the document', () => {
  // A nested row holds the number of its parent row under the parent task id.
  const nested = stateOf({
    '6.1': [
      { _index: 0, '6.1.0': answer('Eerste') },
      { _index: 3, '6.1.0': answer('Tweede') },
    ],
    '6.1.1': [
      { _index: 0, '6.1.1.1': answer('Bij de eerste') },
      { _index: 1, '6.1': 0, '6.1.1.1': answer('Ook bij de eerste') },
      { _index: 5, '6.1': 3, '6.1.1.1': answer('Bij de tweede') },
      { _index: 6, '6.1': 3 },
    ],
  }, { metadata: { urn: URN, createdAt: AT, completedTasks: ['0', '6'] } })

  it('a row of a nested group keeps the row it belongs to', () => {
    expect(validateState(nested).valid).toBe(true)
    expect(versionContent(nested).parentRows).toEqual({ '6.1.1[1]': 0, '6.1.1[5]': 3, '6.1.1[6]': 3 })

    const read = stateFromDoc(open(create(nested).state))
    expect(versionContent(read)).toEqual(versionContent(nested))
    expect(versionHash(read)).toBe(versionHash(nested))
  })

  it('a row that moves to another parent row is one write in the same document', () => {
    const rows = nested.answers['6.1.1'] as Record<string, unknown>[]
    const moved = stateOf({
      ...nested.answers,
      '6.1.1': rows.map(row => (row._index === 1 ? { ...row, '6.1': 3 } : row)),
    }, { metadata: nested.metadata })
    const outcome = held(syncState(create(nested), moved))
    expect(outcome).toMatchObject({ kind: 'updated', generation: 1 })
    expect(versionHash(stateFromDoc(open(outcome.state)))).toBe(versionHash(moved))
    expect(versionHash(moved)).not.toBe(versionHash(nested))
  })
})

describe('another version of the questionnaire', () => {
  const RENEWED = 'urn:nl:dpia:4.0'
  const [SAM, NOOR] = [100_001, 100_002]

  /** Every piece of an open text with the client id it was typed under. */
  function piecesOf(bytes: Uint8Array, address: string): [number, string][] {
    const text = open(bytes).getText(`t:${address}`)
    const pieces: [number, string][] = []
    for (let item = text._start; item !== null; item = item.right) {
      if (!item.deleted) pieces.push([item.id.client, (item.content as Y.ContentString).str])
    }
    return pieces
  }

  /** The document after two people typed in it, each on a page of their own. */
  function typed(): StoredDocument {
    const stored = create(start)
    let { state } = stored
    const type = (client: number, change: (doc: Y.Doc) => void) => {
      const doc = open(state)
      doc.clientID = client
      change(doc)
      state = Y.encodeStateAsUpdate(doc)
    }
    type(SAM, doc => doc.getText('t:1.1').insert(0, 'Sam: '))
    type(NOOR, doc => {
      doc.getText('t:1.1').insert(18, ' Noor.')
      doc.getText('t:2.1[0]/2.3').insert(0, 'Noor: ')
    })
    return { ...stored, state }
  }

  const answers = {
    '1.1': answer('Sam: Een voorstel. Noor.'),
    '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres'), '2.3': answer('Noor: Toelichting') }],
  }
  const byWhom: [number, string][] = [[SAM, 'Sam: '], [1, 'Een voorstel.'], [NOOR, ' Noor.']]

  it('goes into the stored document, and every character keeps its writer', () => {
    const stored = typed()
    const renewed = stateOf(answers, {}, RENEWED)

    const outcome = held(syncState(stored, renewed))

    expect(outcome).toMatchObject({ kind: 'updated', generation: stored.generation })
    expect(stateFromDoc(open(outcome.state), { previous: renewed })).toEqual(renewed)
    expect(piecesOf(outcome.state, '1.1')).toEqual(byWhom)
    expect(piecesOf(outcome.state, '2.1[0]/2.3')).toEqual([[NOOR, 'Noor: '], [1, 'Toelichting']])
  })

  it('keeps the writers of the questions that stay when another one goes and one comes', () => {
    const renewed = stateOf({ '1.1': answers['1.1'], '2.9': answer('Nieuwe vraag') }, {}, RENEWED)

    const outcome = held(syncState(typed(), renewed))

    expect(outcome.kind).toBe('updated')
    expect(piecesOf(outcome.state, '1.1')).toEqual(byWhom)
    expect(piecesOf(outcome.state, '2.1[0]/2.3')).toEqual([])
  })

  it('keeps an answer, and its writers, that no question of it asks for', () => {
    const lapsed = create(stateOf({ '99.1': answer('Vervallen'), '1.1': answer('Blijft') }))
    const renewed = stateOf({ '99.1': answer('Vervallen'), '1.1': answer('Blijft') }, {}, RENEWED)
    const outcome = held(syncState(lapsed, renewed))
    expect(outcome.kind).toBe('updated')
    expect(stateFromDoc(open(outcome.state), { previous: renewed })).toEqual(renewed)
  })
})

describe('a stored document that cannot take the state is built anew', () => {
  const next = stateOf({ '1.1': answer('Nieuw') })

  function expectRebuilt(stored: StoredDocument, reason: string, state: ReturnType<typeof stateOf> = next) {
    const outcome = held(syncState(stored, state))
    expect(outcome).toMatchObject({ kind: 'rebuilt', reason, generation: stored.generation + 1 })
    expect(clientsOf(outcome.state)).toEqual([stored.generation + 1])
    expect(stateFromDoc(open(outcome.state), { previous: state })).toEqual(state)
  }

  /** The stored document after another program changed it. */
  function tamper(change: (doc: Y.Doc) => void): StoredDocument {
    const stored = create(start)
    const doc = open(stored.state)
    change(doc)
    return { ...stored, state: Y.encodeStateAsUpdate(doc) }
  }

  it.each([
    ['empty', new Uint8Array()],
    ['cut off', create(start).state.slice(0, 40)],
    ['something else', new Uint8Array(Buffer.from('geen document'))],
  ])('bytes that are %s', (_name, state) => {
    expectRebuilt({ ...create(start), state }, 'undecodable')
  })

  it('an update that waits for an earlier one', () => {
    const doc = open(create(start).state)
    const updates: Uint8Array[] = []
    doc.on('update', (bytes: Uint8Array) => updates.push(bytes))
    applyStateToDoc(doc, stateOf({ ...start.answers, '3.1': answer('een') }) as never, { isText: () => false })
    applyStateToDoc(doc, stateOf({ ...start.answers, '3.1': answer('twee') }) as never, { isText: () => false })
    expectRebuilt({ ...create(start), state: Y.mergeUpdates([create(start).state, updates[1]]) }, 'pending')
  })

  it('a deletion that waits for what it deletes', () => {
    // No items, and one deletion: client 77, from clock 0, ten long.
    const deletion = Uint8Array.from([0, 1, 77, 1, 0, 10])
    expectRebuilt({ ...create(start), state: Y.mergeUpdates([create(start).state, deletion]) }, 'pending')
  })

  it('another layout version', () => {
    expectRebuilt({ ...create(start), layout: LAYOUT_VERSION + 1 }, 'layout')
  })

  it('another questionnaire', () => {
    expectRebuilt(create(start), 'urn', stateOf({ '1.1.1': answer('Nieuw') }, {}, 'urn:nl:iama:2.0'))
  })

  it('a layout version inside the document that the column does not have', () => {
    expectRebuilt(tamper(doc => doc.getMap('meta').set('layout', LAYOUT_VERSION + 1)), 'malformed')
  })

  it('content the layout does not know, also when the state itself did not change', () => {
    expectRebuilt(tamper(doc => doc.getMap('elders').set('sleutel', 1)), 'malformed', start)
  })

  describe('that keeps much of rows and answers that are gone', () => {
    const kept = { '1.2': answer('Blijft') }
    const loose = (task: string, first: number, length: number) =>
      Object.fromEntries(Array.from({ length }, (_, n) => [`${task}[${first + n}]`, answer('ja')]))
    const rows = (first: number, length: number) => ({ '2.1': Array.from({ length }, (_, n) => ({ _index: first + n })) })

    /** What two saves give: one with these answers and one without them. */
    function afterComingAndGoing(stored: StoredDocument, answers: Record<string, unknown>): Held {
      const filled = held(syncState(stored, stateOf({ ...kept, ...answers })))
      return held(syncState(asStored(filled), stateOf(kept)))
    }

    // An open text leaves its name behind next to its key.
    it.each([
      ['rows', rows(0, MAX_REMOVED), rows(MAX_REMOVED, 1)],
      ['short answers', loose('3.1', 0, MAX_REMOVED), loose('3.1', MAX_REMOVED, 1)],
      ['open texts', loose('4', 0, MAX_REMOVED / 2), loose('4', MAX_REMOVED / 2, 1)],
    ])('%s: goes on up to the limit, and is built anew past it', (_name, many, oneMore) => {
      const atLimit = afterComingAndGoing(create(stateOf(kept)), many)
      expect(atLimit).toMatchObject({ kind: 'updated', generation: 1 })

      const past = afterComingAndGoing(asStored(atLimit), oneMore)
      expect(past).toMatchObject({ kind: 'rebuilt', reason: 'outgrown', generation: 2 })
      expect(clientsOf(past.state)).toEqual([2])
      expect(stateFromDoc(open(past.state), { previous: stateOf(kept) })).toEqual(stateOf(kept))
      expect(past.state).toHaveLength(create(stateOf(kept)).state.length)
    })

    it.each([
      ['next to nothing', {}],
      ['pictures', { '0.4': answer({ data: `data:image/png;base64,${'A'.repeat(1024 * 1024)}`, title: 'Een' }) }],
      ['as many empty open texts as it takes', Object.fromEntries(Array.from({ length: MAX_OPEN_TEXTS }, (_, n) => [`4[${n}]`, answer('')]))],
      ['more rows and answers than the limit', { ...rows(0, MAX_REMOVED), ...loose('3.1', 0, MAX_REMOVED) }],
    ])('one that was just built for %s is none of these', (_name, answers) => {
      const stored = create(stateOf(answers))
      expect(syncState(stored, stateOf(answers))).toMatchObject({ kind: 'unchanged', generation: 1 })
      expect(syncState(stored, stateOf({ ...answers, '1.2': answer('Erbij') }))).toMatchObject({ kind: 'updated', generation: 1 })
    })
  })

  it('and not under a generation that belongs to browsers', () => {
    const last = { ...create(start), generation: MAX_GENERATION }
    expect(syncState({ ...last, layout: 0 }, next)).toEqual({ kind: 'skipped', error: 'GenerationLimit' })
    expect(syncState({ ...last, layout: 0, generation: MAX_GENERATION - 1 }, next)).toMatchObject({
      kind: 'rebuilt',
      generation: MAX_GENERATION,
    })
  })
})

describe('a document that is opened', () => {
  const withBytes = (change: (state: Uint8Array) => Uint8Array): StoredDocument => {
    const stored = create(start)
    return { ...stored, state: change(stored.state) }
  }
  // The server that made the document has a client id in it as well.
  const pages = (clientIds: number) => withBytes(state => afterPages(state, clientIds - 1))
  const goneAnswers = (count: number) => withBytes((state) => {
    const doc = open(state)
    const answers = doc.getMap('answers')
    doc.transact(() => { for (let n = 0; n < count; n++) answers.set(`3.1[${n}]`, { v: n }) })
    doc.transact(() => { for (let n = 0; n < count; n++) answers.delete(`3.1[${n}]`) })
    return Y.encodeStateAsUpdate(doc)
  })

  it.each([
    ['client ids', pages, MAX_CLIENT_IDS],
    ['pieces next to its content', goneAnswers, MAX_PIECES],
  ])('is built anew with more %s than the limit', (_name, holding, limit) => {
    expect(catchUp(holding(limit), start).outcome).toMatchObject({ kind: 'unchanged', generation: 1 })

    const past = held(catchUp(holding(limit + 1), start).outcome)
    expect(past).toMatchObject({ kind: 'rebuilt', reason: 'outgrown', generation: 2 })
    expect(clientsOf(past.state)).toEqual([2])
    expect(stateFromDoc(open(past.state), { previous: start })).toEqual(start)
    expect(catchUp(asStored(past), start).outcome).toMatchObject({ kind: 'unchanged', generation: 2 })
  })

  it('is not built anew for the size of its content', () => {
    const many = stateOf({ '2.1': Array.from({ length: MAX_PIECES + 1 }, (_, _index) => ({ _index })) })
    expect(catchUp(create(many), many).outcome).toMatchObject({ kind: 'unchanged', generation: 1 })
  })
})

describe('a state that no document can take', () => {
  // Valid for the output schema, which allows any extra property in an answer.
  let deep: unknown = 'Geheimschrift'
  for (let n = 0; n < 20; n++) deep = { Geheimschrift: deep }
  const refused = stateOf(start.answers, { _prescanAnswers: { '1.1': answer('ja', { bron: deep }) } })

  it('is skipped with the name of the error and nothing of the state', () => {
    expect(validateState(refused).valid).toBe(true)
    expect(stateLimitError(refused)).toBeUndefined()
    expect(syncState(undefined, refused)).toEqual({ kind: 'skipped', error: 'InvalidStateError' })
    expect(syncState(create(start), refused)).toEqual({ kind: 'skipped', error: 'InvalidStateError' })
  })

  it.each([
    null,
    {},
    { prescan: {}, dpia: {} },
    { ...start, answers: [] },
    { ...start, answers: { '2.1': [null] } },
  ])('a state from before the format: %j', (state) => {
    expect(syncState(undefined, state)).toEqual({ kind: 'skipped', error: 'InvalidStateError' })
  })
})

describe('a state with more open-text answers than a document takes', () => {
  const rows = (length: number) => Array.from({ length }, (_, _index) => ({
    _index,
    '2.1.1': answer('Geen open tekst'),
    '2.3': answer(_index % 2 ? '' : 'Toelichting'),
  }))
  // Three open texts next to those of the rows: 1.1, 4 and 5.2[7]. The values
  // of 3.2 and 5.2[8] are not text, and 3.1 is not an open question.
  const holding = (texts: number) => stateOf({
    '1.1': answer('Een voorstel'),
    '4': answer(''),
    '5.2[7]': answer('Per rij'),
    '5.2[8]': answer(null),
    '3.1': answer('Geen open tekst'),
    '3.2': answer(['Geen tekst']),
    '2.1': rows(texts - 3),
  })
  const tooMany = { kind: 'skipped', error: 'OpenTextLimit' }

  it('is skipped, and one that holds as many as it takes is not', () => {
    const outcome = held(syncState(undefined, holding(MAX_OPEN_TEXTS)))
    const entries = [...open(outcome.state).getMap('answers').values()]
    expect(entries.filter(entry => 't' in (entry as object))).toHaveLength(MAX_OPEN_TEXTS)
    expect(syncState(undefined, holding(MAX_OPEN_TEXTS + 1))).toEqual(tooMany)
  })

  it('is skipped whatever is stored', () => {
    const stored = create(start)
    expect(syncState(stored, holding(MAX_OPEN_TEXTS + 1))).toEqual(tooMany)
    expect(syncState({ ...stored, layout: LAYOUT_VERSION + 1 }, holding(MAX_OPEN_TEXTS + 1))).toEqual(tooMany)
  })

  it('is about open text alone: the same answers to an unknown questionnaire count for nothing', () => {
    const { answers } = holding(MAX_OPEN_TEXTS + 1)
    expect(syncState(undefined, stateOf(answers, {}, 'urn:nl:onbekend:1.0')).kind).toBe('created')
  })
})

describe('a stored document that is emptied', () => {
  it('holds nothing any more, and takes the next state under the next generation', () => {
    const stored = emptied({ ...create(start), layout: 0 })!
    expect(stored).toMatchObject({ generation: 2, layout: LAYOUT_VERSION })
    expect(open(stored.state).share.size).toBe(0)

    const outcome = held(syncState(stored, start))
    expect(outcome).toMatchObject({ kind: 'updated', generation: 2 })
    expect(clientsOf(outcome.state)).toEqual([2])
    expect(stateFromDoc(open(outcome.state), { previous: start })).toEqual(start)
  })

  it('is not emptied again', () => {
    expect(emptied(emptied(create(start))!)).toBeUndefined()
  })

  it('passes the last generation, and nothing fills it from then on', () => {
    const last = { ...create(start), generation: MAX_GENERATION }
    const stored = emptied(last)!
    expect(stored.generation).toBe(MAX_GENERATION + 1)
    expect(syncState(stored, start)).toEqual({ kind: 'skipped', error: 'GenerationLimit' })
    expect(emptied(stored)).toBeUndefined()

    // The one before it can still be filled.
    expect(syncState(emptied({ ...last, generation: MAX_GENERATION - 1 }), start))
      .toMatchObject({ kind: 'updated', generation: MAX_GENERATION })
  })
})

describe('a document in the lead', () => {
  const kept = { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres'), '2.3': answer('Toelichting') }] }
  const next = stateOf({ ...kept, '1.1': answer('Een beter voorstel.', { lastEditedBy: 'Noor' }) })
  const legacy = { prescan: {}, dpia: { answers: {} } }

  it('of a new assessment gives the state it was made for', () => {
    const led = leadState(undefined, null, start)
    expect(led).toMatchObject({ outcome: { kind: 'created', generation: 1 }, before: null, heldCurrent: false, wasBehind: false })
    expect(led.after).toEqual(start)
  })

  it('goes on from the stored one, and gives what it held and what it holds', () => {
    const led = leadState(create(start), start, next)
    expect(led).toMatchObject({ outcome: { kind: 'updated', generation: 1 }, heldCurrent: true, wasBehind: false })
    expect([led.before, led.after]).toEqual([start, next])
    expect((led.outcome as Extract<SyncOutcome, { kind: 'updated' }>).changes.answers).toEqual(new Set(['1.1']))
  })

  it('gives the bytes it had for a state that it holds', () => {
    const stored = create(start)
    const later = stateOf({ ...start.answers, '1.1': answer('Een voorstel.', { lastEditedAt: '2026-02-02T00:00:00.000Z' }) })
    const led = leadState(stored, start, later)
    expect(led.outcome).toMatchObject({ kind: 'unchanged', generation: 1 })
    expect(held(led.outcome).state).toBe(stored.state)
    expect(led.after).toEqual(later)
  })

  it('gives back no empty lists, and rows and completed sections in order', () => {
    const { after } = leadState(undefined, null, stateOf(
      { '2.1': [{ _index: 3 }, { _index: 0 }], '7.2': [] },
      { metadata: { ...start.metadata, completedTasks: ['12', '2', '2'] }, _prescanAnswers: {} },
    ))
    expect(after).toEqual({
      ...stateOf({ '2.1': [{ _index: 0 }, { _index: 3 }] }),
      metadata: { ...start.metadata, completedTasks: ['2', '12'] },
    })
    expect(Object.keys(after as object)).not.toContain('_prescanAnswers')
  })

  it('takes in what was stored without it first, and counts only the rest as the change', () => {
    const current = stateOf({ ...start.answers, '3.1': answer('ja') })
    const led = leadState(create(start), current, { ...current, answers: { ...current.answers, '1.1': next.answers['1.1'] } })
    expect(led).toMatchObject({ outcome: { kind: 'updated', generation: 1 }, before: current, heldCurrent: true, wasBehind: true })
    expect((led.outcome as Extract<SyncOutcome, { kind: 'updated' }>).changes.answers).toEqual(new Set(['1.1']))
  })

  it('takes in a state that goes back to what the document holds, without a change of its content', () => {
    const led = leadState(create(start), next, start)
    expect(led).toMatchObject({ outcome: { kind: 'updated', generation: 1 }, before: next, after: start, wasBehind: true })
  })

  it.each([
    ['the stored state', (urn: string) => [stateOf(kept, {}, urn), stateOf(start.answers, {}, urn)]],
    ['the next state', (urn: string) => [start, stateOf(start.answers, {}, urn)]],
  ])('goes into the same document when %s is for another version of the questionnaire', (_name, states) => {
    const [current, following] = states('urn:nl:dpia:4.0')
    const led = leadState(create(start), current, following)
    expect(led).toMatchObject({ outcome: { kind: 'updated', generation: 1 }, before: current, after: following })
    expect(clientsOf(held(led.outcome).state)).toEqual([1])
  })

  it('is built anew when its bytes cannot be read', () => {
    const led = leadState({ ...create(start), state: new Uint8Array() }, start, next)
    expect(led).toMatchObject({ outcome: { kind: 'rebuilt', reason: 'undecodable', generation: 2 }, before: start, after: next, wasBehind: true })
  })

  it('is not built anew for what it keeps of rows that are gone', () => {
    const rows = (first: number) => stateOf({ '2.1': Array.from({ length: MAX_REMOVED }, (_, n) => ({ _index: first + n })) })
    let stored = create(rows(0))
    let current = rows(0)
    for (const following of [rows(MAX_REMOVED), stateOf({}), start]) {
      stored = asStored(held(leadState(stored, current, following).outcome))
      current = following
    }
    expect(stored.generation).toBe(1)
    expect(catchUp(stored, start)).toMatchObject({ outcome: { kind: 'unchanged', generation: 1 } })
    // The same bytes in a document that follows are.
    expect(syncState(stored, next)).toMatchObject({ kind: 'rebuilt', reason: 'outgrown' })
  })

  it.each([
    ['from before the format', legacy],
    ['with too many open texts', stateOf(Object.fromEntries(Array.from({ length: MAX_OPEN_TEXTS + 1 }, (_, n) => [`4[${n}]`, answer('')])))],
  ])('takes the next state over a stored one %s, which is compared as it is', (_name, current) => {
    const led = leadState(emptied(create(start)), current, next)
    expect(led).toMatchObject({ outcome: { kind: 'updated', generation: 2 }, heldCurrent: false, wasBehind: true, after: next })
    expect(led.before).toBe(current)
  })

  it.each([
    ['holds too many open texts', 'OpenTextLimit', stateOf(Object.fromEntries(Array.from({ length: MAX_OPEN_TEXTS + 1 }, (_, n) => [`4[${n}]`, answer('')])))],
    ['is from before the format', 'InvalidStateError', legacy],
    ['would come back without what the format asks for', 'InvalidDerivedState', stateOf({}, { metadata: { urn: URN } })],
  ])('leaves a state alone that %s', (_name, error, refused) => {
    const current = { ...start, _prescanAnswers: {} }
    const led = leadState(create(start), current, refused)
    expect(led.outcome).toEqual({ kind: 'skipped', error })
    expect(led.before).toBe(current)
    expect(led.after).toBe(refused)
  })
})
