// The hash of a version says what its content is. Two states get the same hash
// exactly when the version history sees no difference between their content,
// and diffStates is what the history uses to see a difference.
import { describe, it, expect } from 'vitest'
import { dropRepeatedAnswers } from '../src/utils/answersById.js'
import { canonicalJson } from '../src/utils/canonicalJson.js'
import { diffStates } from '../src/utils/diffStates.js'
import { stateUrn, versionContent, versionHash } from '../src/utils/versionHash.js'

const URN = 'urn:nl:dpia:3.0'
const AT = '2026-03-20T12:00:00Z'

const answer = (value: unknown, lastEditedAt = AT) => ({ value, lastEditedAt })

function makeState(answers: Record<string, unknown> = {}, metadata: Record<string, unknown> = {}) {
  return {
    $schema: 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json',
    metadata: { urn: URN, createdAt: AT, ...metadata } as Record<string, unknown>,
    answers,
  }
}

const historySeesADifference = (a: unknown, b: unknown) =>
  diffStates(a, b, 'user').length > 0 || diffStates(b, a, 'user').length > 0

describe('the canonical form, pinned', () => {
  // The expected hashes were computed outside this code, with Python's hashlib
  // over the canonical text written out here. A change of the form or of the
  // serialisation fails these, and stored hashes would no longer match.
  it('gives a state without content a fixed form', () => {
    expect(canonicalJson(versionContent({}))).toBe('{"answers":{},"completedTasks":[],"emptyRows":{},"urn":null}')
    expect(versionHash({})).toBe('678bded8c290deefe6cc80f480bac4023d3be8042e941ebe5fd71a4369f76775')
    expect(versionHash(null)).toBe(versionHash({}))
    expect(versionHash('not a state')).toBe(versionHash({}))
    expect(versionHash({ answers: null, metadata: 'x' })).toBe(versionHash({}))
  })

  it('keeps values, rows, row numbers and completed sections, and nothing else', () => {
    const state = {
      ...makeState({
        '0.1': { value: 'Inleiding', lastEditedAt: AT, lastEditedBy: 'Sam van der Berg' },
        '2.1': [
          { _index: 10 },
          { _index: 2, '2.1.1': answer('Telefoon') },
          { _index: 0, '2.1.2': answer(['Medewerkers', 'Klanten']), '2.1.1': answer('E-mailadres') },
          { _index: 3, '2.1.1': answer('') },
        ],
        '1.2': answer(null),
        '1.3': answer([]),
      }, { completedTasks: ['1', '0', '10', '2', '1'], createdBy: { name: 'Sam van der Berg' } }),
      _prescanAnswers: { '1.1': answer('Ja') },
    }

    expect(canonicalJson(versionContent(state))).toBe(
      '{"answers":{"0.1":"Inleiding","2.1.1[0]":"E-mailadres","2.1.1[2]":"Telefoon","2.1.2[0]":["Medewerkers","Klanten"]},"completedTasks":["0","1","10","2"],"emptyRows":{"2.1":[3,10]},"urn":"urn:nl:dpia:3.0"}',
    )
    expect(versionHash(state)).toBe('57dea9f578b730c72d214eb7bf53a6b3bb15ded548d41e926bd996489fe6dddb')
  })

  it('lists the parent row that a row of a nested group names', () => {
    const state = makeState({ '6.1.1': [{ _index: 0, '6.1.1.1': answer('Eerste') }, { _index: 1, '6.1': 0, '6.1.1.1': answer('Tweede') }] })

    expect(canonicalJson(versionContent(state))).toBe(
      '{"answers":{"6.1.1.1[0]":"Eerste","6.1.1.1[1]":"Tweede"},"completedTasks":[],"emptyRows":{},"parentRows":{"6.1.1[1]":0},"urn":"urn:nl:dpia:3.0"}',
    )
  })

  it('writes non-ASCII keys and values as they are, in code unit order', () => {
    const state = makeState({
      '😀': answer('smile'),
      '€': answer('euro'),
      'ö': answer('o'),
      '1.1': answer('Ünïcödé "quoted" straße 日本 😀\n\ttab'),
    }, { urn: 'urn:nl:iama:2.0' })

    expect(canonicalJson(versionContent(state))).toBe(
      String.raw`{"answers":{"1.1":"Ünïcödé \"quoted\" straße 日本 😀\n\ttab","ö":"o","€":"euro","😀":"smile"},"completedTasks":[],"emptyRows":{},"urn":"urn:nl:iama:2.0"}`,
    )
    expect(versionHash(state)).toBe('82fff75be150e56ca842692ff307f91b0d50d1726d72191ceb4dd88d5e713605')
  })

  it('keeps an image value whole', () => {
    const state = makeState({
      '3.1': answer({ title: 'Schema', data: 'data:image/png;base64,iVBORw0KGgo=', source: 'https://example.com/bron', description: 'Overzicht' }),
    })

    expect(canonicalJson(versionContent(state))).toBe(
      '{"answers":{"3.1":{"data":"data:image/png;base64,iVBORw0KGgo=","description":"Overzicht","source":"https://example.com/bron","title":"Schema"}},"completedTasks":[],"emptyRows":{},"urn":"urn:nl:dpia:3.0"}',
    )
    expect(versionHash(state)).toBe('42c017a4a3deb611bd4f4e28666fdfdcf41a54bd511f8df4531aed8049eb5a9a')
  })

  it('is the full SHA-256 in lower-case hex', () => {
    expect(versionHash(makeState({ '0.1': answer('x') }))).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('the URN', () => {
  it('comes from the state, or is null when the state has none', () => {
    expect(stateUrn(makeState())).toBe(URN)
    expect(stateUrn({})).toBeNull()
    expect(stateUrn({ metadata: { urn: 42 } })).toBeNull()
    expect(stateUrn(null)).toBeNull()
  })

  it('is part of the content', () => {
    const answers = { '0.1': answer('x') }
    expect(versionHash(makeState(answers))).not.toBe(versionHash(makeState(answers, { urn: 'urn:nl:dpia:4.0' })))
  })

  it('can be given for a state that does not carry one', () => {
    const answers = { '0.1': answer('x') }
    expect(versionHash({ answers }, URN)).toBe(versionHash(makeState(answers)))
    expect(versionHash({ answers })).not.toBe(versionHash(makeState(answers)))
  })
})

describe('what the history sees, the hash sees', () => {
  const base = () => makeState({
    '0.1': answer('Inleiding'),
    '1.3': answer(['a', 'b']),
    '3.1': answer({ data: 'data:image/png;base64,AAAA', title: 'Schema' }),
    '2.1': [
      { _index: 0, '2.1.1': answer('E-mailadres') },
      { _index: 1, '2.1.1': answer('Telefoon') },
    ],
    '6.1.1': [{ _index: 1, '6.1.1.1': answer('Partij') }],
  }, { completedTasks: ['0'] })

  const changed: Array<[string, (state: ReturnType<typeof base>) => void]> = [
    ['another value', s => { s.answers['0.1'] = answer('Aanleiding') }],
    ['a new answer', s => { s.answers['0.2'] = answer('Extra') }],
    ['an answer taken away', s => { delete s.answers['0.1'] }],
    ['the order of a multiple choice', s => { s.answers['1.3'] = answer(['b', 'a']) }],
    ['one choice less', s => { s.answers['1.3'] = answer(['a']) }],
    ['another title of an image', s => { s.answers['3.1'] = answer({ data: 'data:image/png;base64,AAAA', title: 'Overzicht' }) }],
    ['another image', s => { s.answers['3.1'] = answer({ data: 'data:image/png;base64,BBBB', title: 'Schema' }) }],
    ['a value in a row', s => { (s.answers['2.1'] as any)[1]['2.1.1'] = answer('Adres') }],
    ['a first answer in the first row of a new group', s => { s.answers['4.1'] = [{ _index: 0, '4.1.1': answer('Eerste') }] }],
    ['a value moved to another row', s => {
      s.answers['2.1'] = [{ _index: 0, '2.1.1': answer('Telefoon') }, { _index: 1, '2.1.1': answer('E-mailadres') }]
    }],
    ['a new empty row', s => { (s.answers['2.1'] as any).push({ _index: 2 }) }],
    ['a row removed', s => { (s.answers['2.1'] as any).pop() }],
    ['a row with another number', s => { (s.answers['2.1'] as any)[1]._index = 5 }],
    ['a row of a nested group moved to another parent row', s => { s.answers['6.1.1'] = [{ _index: 1, '6.1': 0, '6.1.1.1': answer('Partij') }] }],
    ['a section completed', s => { s.metadata.completedTasks = ['0', '1'] }],
    ['a section reopened', s => { s.metadata.completedTasks = [] }],
  ]

  it.each(changed)('%s gives another hash', (_name, change) => {
    const before = base()
    const after = base()
    change(after)

    expect(historySeesADifference(before, after)).toBe(true)
    expect(versionHash(after)).not.toBe(versionHash(before))
  })

  const unchanged: Array<[string, (state: any) => void]> = [
    ['another order of the keys', s => {
      s.answers = Object.fromEntries(Object.entries(s.answers).reverse())
      s.metadata = Object.fromEntries(Object.entries(s.metadata).reverse())
    }],
    ['another order of the completed sections', s => { s.metadata.completedTasks = ['1', '0'] }],
    ['another moment of creation', s => { s.metadata.createdAt = '2027-01-01T00:00:00Z' }],
    ['another name in the metadata', s => { s.metadata.createdBy = { name: 'Noor Dijkstra' } }],
    ['other pre-scan answers alongside', s => { s._prescanAnswers = { '1.1': answer('Nee') } }],
    ['a group that is only its untouched first row', s => { s.answers['4.1'] = [{ _index: 0 }] }],
  ]

  it.each(unchanged)('%s gives the same hash', (_name, change) => {
    const before = makeState({ '0.1': answer('Inleiding'), '0.2': answer('Doel') }, { completedTasks: ['0', '1'] })
    const after = structuredClone(before)
    change(after)

    expect(historySeesADifference(before, after)).toBe(false)
    expect(versionHash(after)).toBe(versionHash(before))
  })

  // A small world of states as the app saves them. Every pair is checked both
  // ways: equal hashes when the history sees no difference in the content, and
  // different hashes when it does.
  it('holds for every pair in a small world of states', () => {
    let seed = 20261223
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const pick = <T>(options: T[]): T => options[Math.floor(random() * options.length)]
    const shuffled = <T>(items: T[]): T[] => items.map(item => [random(), item] as const).sort((a, b) => a[0] - b[0]).map(pair => pair[1])
    const values = ['a', 'b', '', null, [], ['x'], ['x', 'y'], ['y', 'x'], { data: 'data:image/png;base64,AAAA' }]
    const moments = ['2026-01-01T00:00:00Z', '2026-06-01T12:00:00Z']

    const randomState = () => {
      const answers: Array<[string, unknown]> = []
      for (const key of ['0.1', '1.2']) {
        if (random() < 0.7) answers.push([key, answer(pick(values), pick(moments))])
      }
      const rows = [0, 1, 2].filter(() => random() < 0.5).map(index => {
        const row: Record<string, unknown> = { _index: index }
        if (random() < 0.5) row['2.1.1'] = answer(pick(values), pick(moments))
        return row
      })
      if (rows.length > 0) answers.push(['2.1', rows])
      return {
        ...makeState(Object.fromEntries(shuffled(answers)), {
          urn: pick([URN, URN, 'urn:nl:dpia:4.0']),
          createdAt: pick(moments),
          completedTasks: shuffled(['0', '1'].filter(() => random() < 0.5)),
        }),
        _prescanAnswers: random() < 0.5 ? { '1.1': answer(pick(['Ja', 'Nee'])) } : {},
      }
    }

    // The content as the history would compare it once timestamps and emptied
    // answers are out of the way. Written apart from versionContent on purpose.
    const isEmpty = (value: unknown) => value === null || value === '' || (Array.isArray(value) && value.length === 0)
    const contentOnly = (state: ReturnType<typeof randomState>) => {
      const answers: Record<string, unknown> = {}
      for (const [key, entry] of Object.entries(state.answers)) {
        if (Array.isArray(entry)) {
          const rows = entry
            .map((row: Record<string, any>) => Object.fromEntries(Object.entries(row)
              .filter(([child, value]) => child === '_index' || !isEmpty(value.value))
              .map(([child, value]) => [child, child === '_index' ? value : { value: value.value }])))
            // The first row of a group is there without anyone adding it.
            .filter(row => row._index !== 0 || Object.keys(row).length > 1)
          if (rows.length > 0) answers[key] = rows
        } else if (!isEmpty((entry as any).value)) {
          answers[key] = { value: (entry as any).value }
        }
      }
      return { metadata: { urn: state.metadata.urn, completedTasks: state.metadata.completedTasks }, answers }
    }

    const states = Array.from({ length: 400 }, randomState)
    const hashes = states.map(state => versionHash(state))
    const contents = states.map(contentOnly)
    let equalPairs = 0
    let differentPairs = 0

    for (let i = 0; i < states.length; i++) {
      for (let j = i + 1; j < states.length; j++) {
        const sameContent = states[i].metadata.urn === states[j].metadata.urn
          && !historySeesADifference(contents[i], contents[j])
        if (sameContent) equalPairs++
        else differentPairs++
        if ((hashes[i] === hashes[j]) !== sameContent) {
          throw new Error(`Hash and history disagree (same content: ${sameContent}) on\n${JSON.stringify(states[i])}\n${JSON.stringify(states[j])}`)
        }
      }
    }

    // Both outcomes occur often enough to mean something.
    expect(equalPairs).toBeGreaterThan(100)
    expect(differentPairs).toBeGreaterThan(10_000)
  })
})

describe('where the hash and the list of changes part ways, on purpose', () => {
  it('does not see when or by whom an answer was last edited', () => {
    const before = makeState({ '0.1': { value: 'x', lastEditedAt: AT, lastEditedBy: 'Sam van der Berg' } })
    const after = makeState({ '0.1': { value: 'x', lastEditedAt: '2027-01-01T00:00:00Z', lastEditedBy: 'Noor Dijkstra' } })

    expect(historySeesADifference(before, after)).toBe(true)
    expect(versionHash(after)).toBe(versionHash(before))
  })

  it.each([
    ['an empty text', ''],
    ['null', null],
    ['an empty list', []],
  ])('treats a field emptied to %s as a field never touched', (_name, emptied) => {
    const never = makeState({ '0.1': answer('x') })
    const emptiedAgain = makeState({ '0.1': answer('x'), '0.2': answer(emptied) })

    expect(historySeesADifference(never, emptiedAgain)).toBe(true)
    expect(versionHash(emptiedAgain)).toBe(versionHash(never))
  })

  it('treats a row emptied again as a row never filled', () => {
    const never = makeState({ '2.1': [{ _index: 0, '2.1.1': answer('x') }, { _index: 1 }] })
    const emptiedAgain = makeState({ '2.1': [{ _index: 0, '2.1.1': answer('x') }, { _index: 1, '2.1.1': answer('') }] })

    expect(versionHash(emptiedAgain)).toBe(versionHash(never))
    expect(versionHash(never)).not.toBe(versionHash(makeState({ '2.1': [{ _index: 0, '2.1.1': answer('x') }] })))
  })

  // The first row of a group exists without anyone adding it, and the history
  // never records it being added. Only its values are content.
  it('does not see an empty first row, with or without other rows', () => {
    const withFirstRow = makeState({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': answer('x') }] })
    const withoutFirstRow = makeState({ '2.1': [{ _index: 1, '2.1.1': answer('x') }] })

    expect(historySeesADifference(withFirstRow, withoutFirstRow)).toBe(true)
    expect(versionHash(withoutFirstRow)).toBe(versionHash(withFirstRow))
  })

  // A version rebuilt from the edit rows can hold an answer of a row under a
  // key of its own ("2.1.1[0]") where the saved state holds it inside the row.
  // The list of changes reads those as one answer too, but sees a row being
  // added where a later row comes with an answer that was under its own key.
  it('gives one hash to an answer in a row and the same answer under its own key', () => {
    const inRows = makeState({
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') }, { _index: 1, '2.1.1': answer('Telefoon') }],
    })
    const rebuilt = makeState({
      '2.1.1[0]': answer('E-mailadres'),
      '2.1': [{ _index: 0, '2.1.2': answer('Medewerkers') }, { _index: 1, '2.1.1': answer('Telefoon') }],
    })
    const laterRowUnderItsOwnKey = makeState({
      '2.1.1[1]': answer('Telefoon'),
      '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') }],
    })

    expect(historySeesADifference(rebuilt, inRows)).toBe(false)
    expect(versionHash(rebuilt)).toBe(versionHash(inRows))
    expect(historySeesADifference(laterRowUnderItsOwnKey, inRows)).toBe(true)
    expect(versionHash(laterRowUnderItsOwnKey)).toBe(versionHash(inRows))
  })

  it('lets the row win when an answer is in both places', () => {
    const both = makeState({
      '2.1.1[0]': answer('oud'),
      '2.1': [{ _index: 0, '2.1.1': answer('nieuw') }, { _index: 1, '2.1.1': answer('x') }],
    })
    const rowOnly = makeState({ '2.1': [{ _index: 0, '2.1.1': answer('nieuw') }, { _index: 1, '2.1.1': answer('x') }] })
    const emptiedInRow = makeState({ '2.1.1[0]': answer('oud'), '2.1': [{ _index: 0, '2.1.1': answer('') }] })

    expect(versionHash(both)).toBe(versionHash(rowOnly))
    expect(versionHash(emptiedInRow)).toBe(versionHash(makeState({})))
  })

  it('reads an answer in the rows of two groups the same in whatever order the keys come', () => {
    const outer = [{ _index: 0 }, { _index: 1, '6.1.1.3': answer('buiten') }]
    const inner = [{ _index: 1, '6.1.1.3': answer('binnen') }]
    const oneWay = makeState({ '6.1': outer, '6.1.1': inner })
    const otherWay = makeState({ '6.1.1': inner, '6.1': outer })

    expect(versionContent(oneWay).answers).toEqual({ '6.1.1.3[1]': 'binnen' })
    expect(versionHash(otherWay)).toBe(versionHash(oneWay))
    // The copy that does not count does not make its row a filled one.
    expect(versionHash(oneWay)).toBe(versionHash(makeState({ '6.1': [{ _index: 0 }, { _index: 1 }], '6.1.1': inner })))
  })

  // What the save route stores of a state that holds an answer more than once
  // is the state without the copies that do not count. Its content is the
  // content of what was sent, for the hash and for the history.
  it('gives a state the hash of what is left when the other copies are taken out', () => {
    let seed = 20261223
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
    const shuffled = <T>(items: T[]): T[] => items.map(item => [random(), item] as const).sort((a, b) => a[0] - b[0]).map(pair => pair[1])
    const values = ['a', 'b', '', null]
    let withACopy = 0

    for (let round = 0; round < 2000; round++) {
      const entries: Array<[string, unknown]> = []
      for (const key of ['0.1', '2.1.1[0]', '2.1.1[1]', '6.1.1.3[1]']) {
        if (random() < 0.5) entries.push([key, answer(values[Math.floor(random() * values.length)])])
      }
      for (const key of ['2.1', '2.2', '6.1', '6.1.1']) {
        if (random() < 0.5) continue
        entries.push([key, [0, 1].filter(() => random() < 0.7).map(index => ({
          _index: index,
          ...Object.fromEntries(['2.1.1', '6.1.1.3'].filter(() => random() < 0.5)
            .map(child => [child, answer(values[Math.floor(random() * values.length)])])),
        }))])
      }
      const sent = makeState(Object.fromEntries(shuffled(entries)))
      const { state: kept, dropped } = dropRepeatedAnswers(sent)
      if (dropped.length > 0) withACopy++

      if (versionHash(kept) !== versionHash(sent) || historySeesADifference(sent, kept)) {
        throw new Error(`The copies that do not count are content in\n${JSON.stringify(sent)}`)
      }
    }

    expect(withACopy).toBeGreaterThan(500)
  })
})

// Before the v2 format a state held its answers under the name of the form
// and its completed sections in `taskState`. A row nobody saved since still
// has that shape, and a rebuild of its history reads it in the shape of today.
describe('a state from before the v2 format', () => {
  const answers = { '0.1': answer('Inleiding'), '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 3 }] }
  const wrapped = (form: 'dpia' | 'prescan') => ({
    metadata: { urn: URN, createdAt: AT, activeNamespace: form },
    answers: { [form]: answers },
    taskState: { [form]: { completedRootTaskIds: ['1', '0'] } },
  })
  const today = makeState(answers, { completedTasks: ['1', '0'] })

  it('has the hash of the same answers in the shape of today', () => {
    expect(versionContent(wrapped('dpia'))).toEqual({
      answers: { '0.1': 'Inleiding', '2.1.1[0]': 'E-mailadres' },
      completedTasks: ['0', '1'],
      emptyRows: { '2.1': [3] },
      urn: URN,
    })
    expect(versionHash(wrapped('dpia'))).toBe(versionHash(today))
    expect(versionHash(wrapped('prescan'))).toBe(versionHash(today))
  })

  it('is not seen as a state without content', () => {
    expect(versionHash(wrapped('dpia'))).not.toBe(versionHash(makeState({})))
  })

  it('is left as it was given', () => {
    const state = wrapped('dpia')
    const before = structuredClone(state)

    versionHash(state)

    expect(state).toEqual(before)
  })
})

describe('shapes a stored state should not have', () => {
  it('leaves out what is not an answer', () => {
    const odd = makeState({
      '0.1': 'bare text',
      '0.2': { lastEditedAt: AT },
      '0.3': answer('x'),
      '2.1': [null, 'row', { '2.1.1': answer('no row number') }, { _index: 1.5, '2.1.1': answer('half a row') }, { _index: 1, '2.1.1': 'bare', '2.1.2': { lastEditedAt: AT } }, { _index: 1 }],
    }, { completedTasks: ['0', 7, null, '0'] })

    expect(versionContent(odd)).toEqual({
      answers: { '0.3': 'x' },
      completedTasks: ['0'],
      emptyRows: { '2.1': [1] },
      urn: URN,
    })
  })

  it('ignores completed sections that are not a list', () => {
    expect(versionContent(makeState({}, { completedTasks: 'all' })).completedTasks).toEqual([])
  })

  it('counts a group without rows as no group', () => {
    expect(versionHash(makeState({ '4.1': [] }))).toBe(versionHash(makeState({})))
  })
})
