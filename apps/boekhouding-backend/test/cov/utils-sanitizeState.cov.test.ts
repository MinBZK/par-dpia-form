import { describe, it, expect } from 'vitest'
import { restoreRowLinks, stripUnknownStateKeys } from '../../src/utils/sanitizeState.js'

const SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

function legacyState() {
  return {
    $schema: SCHEMA_URL,
    metadata: {
      urn: 'urn:nl:dpia:3.0',
      createdAt: '2026-01-01T00:00:00.000Z',
      completedTasks: ['0'],
      activeNamespace: 'dpia',
    },
    answers: { '0.1': { value: 'x', lastEditedAt: '2026-01-01T00:00:00.000Z' } },
    _prescanAnswers: { '0.1': { value: 'p', lastEditedAt: '2026-01-01T00:00:00.000Z' } },
    taskState: { dpia: { completedRootTaskIds: ['0'] } },
    smuggled: 'x'.repeat(10),
  }
}

describe('stripUnknownStateKeys', () => {
  it('keeps every key the output schema defines', () => {
    const { state: result } = stripUnknownStateKeys(legacyState())
    const kept = result as Record<string, unknown>
    expect(Object.keys(kept)).toEqual(['$schema', 'metadata', 'answers', '_prescanAnswers'])
    expect(kept.answers).toEqual({ '0.1': { value: 'x', lastEditedAt: '2026-01-01T00:00:00.000Z' } })
    expect(Object.keys(kept.metadata as object)).toEqual(['urn', 'createdAt', 'completedTasks'])
  })

  it('drops the legacy taskState and metadata.activeNamespace instead of rejecting them', () => {
    const { state: result } = stripUnknownStateKeys(legacyState())
    const kept = result as Record<string, unknown>
    expect(kept).not.toHaveProperty('taskState')
    expect(kept).not.toHaveProperty('smuggled')
    expect(kept.metadata).not.toHaveProperty('activeNamespace')
  })

  it('keeps metadata.createdBy, which the audit export writes', () => {
    const { state } = stripUnknownStateKeys({
      metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z', createdBy: { name: 'Sam' } },
    })
    expect((state as Record<string, unknown>).metadata).toEqual({
      urn: 'urn:nl:dpia:3.0',
      createdAt: '2026-01-01T00:00:00.000Z',
      createdBy: { name: 'Sam' },
    })
  })

  it('leaves a non-object metadata untouched for the schema to reject', () => {
    const { state } = stripUnknownStateKeys({ metadata: 'geen object', answers: {} })
    expect((state as Record<string, unknown>).metadata).toBe('geen object')
  })

  it('returns non-objects unchanged (the schema rejects them)', () => {
    expect(stripUnknownStateKeys(null).state).toBe(null)
    expect(stripUnknownStateKeys('tekst').state).toBe('tekst')
    expect(stripUnknownStateKeys([1, 2]).state).toEqual([1, 2])
    expect(stripUnknownStateKeys(null).dropped).toEqual([])
  })

  it('reports every dropped key so the caller can log it', () => {
    const { dropped } = stripUnknownStateKeys(legacyState())
    expect(dropped).toEqual(['taskState', 'smuggled', 'metadata.activeNamespace'])
  })

  it('reports nothing when the state only carries defined keys', () => {
    const { dropped } = stripUnknownStateKeys({
      metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z' },
      answers: {},
    })
    expect(dropped).toEqual([])
  })

  it('does not mutate its input', () => {
    const input = legacyState()
    stripUnknownStateKeys(input)
    expect(input).toHaveProperty('taskState')
    expect(input.metadata).toHaveProperty('activeNamespace')
  })

  it('drops what the schema does not define inside an answer, a row and createdBy', () => {
    const at = '2026-01-01T00:00:00.000Z'
    const known = { value: ['a'], lastEditedAt: at, lastEditedBy: 'Sam' }
    const { state, dropped } = stripUnknownStateKeys({
      metadata: { createdBy: { name: 'Sam', email: 'sam@example.com', role: 1 } },
      answers: {
        '0.1': { ...known, timestamp: at },
        '6.1.1': [{ _index: 2, '6.1': 0, '6.1.1.1': { ...known, timestamp: at, extra: [1] } }],
      },
      _prescanAnswers: { '0.1': { ...known, extra: { a: 1 } } },
    })
    expect(state).toEqual({
      metadata: { createdBy: { name: 'Sam', email: 'sam@example.com' } },
      answers: { '0.1': known, '6.1.1': [{ _index: 2, '6.1': 0, '6.1.1.1': known }] },
      _prescanAnswers: { '0.1': known },
    })
    expect(dropped).toEqual(['metadata.createdBy.role', 'answer.timestamp', 'answer.extra'])
  })

  it('leaves malformed answers for the schema to reject', () => {
    const malformed = { answers: { '0.1': 'tekst', '2.1': ['geen rij', null] }, _prescanAnswers: 'tekst' }
    expect(stripUnknownStateKeys(malformed).state).toEqual(malformed)
  })

  it('keeps a __proto__ key visible for the schema to reject', () => {
    const { state } = stripUnknownStateKeys(JSON.parse('{"answers":{"__proto__":{"value":"x"},"2.1":[{"__proto__":{"value":"x"}}]}}'))
    const { answers } = state as { answers: Record<string, unknown> }
    expect(Object.keys(answers)).toEqual(['__proto__', '2.1'])
    expect(Object.keys((answers['2.1'] as object[])[0])).toEqual(['__proto__'])
  })

  it('bounds what it reports', () => {
    const { dropped } = stripUnknownStateKeys(
      Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`${i}`.padEnd(200, 'x'), 1])),
    )
    expect(dropped).toHaveLength(20)
    expect(dropped[0]).toHaveLength(100)
  })
})

describe('restoreRowLinks', () => {
  const answer = { value: 'x', lastEditedAt: '2026-01-01T00:00:00.000Z' }
  const previous = {
    answers: {
      '0.1': answer,
      '5.1.1': [{ _index: 2, '5.1': 1 }],
      '6.1.1': [{ _index: 0 }, null, { _index: 2, '6.1': 0, '6.1.1.1': answer }],
    },
  }

  it('drops the loose link of an old tab and puts it back in the row', () => {
    const sent = {
      metadata: {},
      answers: {
        '0.1': answer,
        '5.1.1': [{ _index: 2 }],
        '6.1.1': [{ _index: 0 }, { _index: 2, '6.1.1.1': answer }],
        '6.1[2]': 0,
      },
    }
    expect(restoreRowLinks(sent, previous)).toEqual({
      metadata: {},
      answers: {
        '0.1': answer,
        '5.1.1': [{ _index: 2 }],
        '6.1.1': [{ _index: 0 }, { _index: 2, '6.1': 0, '6.1.1.1': answer }],
      },
    })
  })

  describe('a question that is a row by itself', () => {
    const purposes = [{ _index: 0, '5.1.1': answer }, { _index: 1, '5.1.1': answer }, { _index: 2, '5.1.1': answer }]
    const stored = { answers: { '5.1': purposes, '5.1.1': [{ _index: 0 }, { _index: 1 }, { _index: 2, '5.1': 1 }] } }

    it('gets back the row that the old tab left out', () => {
      const sent = { answers: { '5.1': purposes, '5.1[2]': 1 } }
      expect(restoreRowLinks(sent, stored)).toEqual({ answers: { '5.1': purposes, '5.1.1': [{ _index: 2, '5.1': 1 }] } })
    })

    it('gets it back next to the rows that were sent', () => {
      const sent = { answers: { '5.1': purposes, '5.1.1': [{ _index: 0 }, { _index: 1 }], '5.1[2]': 1 } }
      expect(restoreRowLinks(sent, stored)).toEqual({ answers: stored.answers })
    })

    it.each([
      ['the answer', [purposes[0], purposes[1], { _index: 2 }]],
      ['the row above', purposes.slice(0, 2)],
      ['the group above', undefined],
      ['a readable group above', 'x'],
    ])('stays away when the old tab no longer has %s', (_, sentPurposes) => {
      const sent = { answers: { '5.1': sentPurposes, '5.1[2]': 1 } }
      expect(restoreRowLinks(sent, stored)).toEqual({ answers: { '5.1': sentPurposes } })
    })

    it('leaves a group that is no list for the schema to reject', () => {
      const sent = { answers: { '5.1': purposes, '5.1.1': 'x', '5.1[2]': 1 } }
      expect(restoreRowLinks(sent, stored)).toEqual({ answers: { '5.1': purposes, '5.1.1': 'x' } })
    })
  })

  it('lets a link in the row itself win', () => {
    const sent = { answers: { '6.1.1': [{ _index: 2, '6.1': 1 }], '6.1[2]': 0 } }
    expect(restoreRowLinks(sent, previous)).toEqual({ answers: { '6.1.1': [{ _index: 2, '6.1': 1 }] } })
  })

  it('does not bring back a row that the old tab removed', () => {
    const sent = { answers: { '6.1.1': [{ _index: 0 }], '6.1[2]': 0 } }
    expect(restoreRowLinks(sent, previous)).toEqual({ answers: { '6.1.1': [{ _index: 0 }] } })
  })

  it('leaves a malformed row for the schema to reject', () => {
    expect(restoreRowLinks({ answers: { '6.1.1': ['x'], '6.1[2]': 0 } }, previous))
      .toEqual({ answers: { '6.1.1': ['x'] } })
  })

  it.each([[null], [{}]])('drops the loose link without a stored state (%j)', (stored) => {
    expect(restoreRowLinks({ answers: { '6.1.1': [{ _index: 2 }], '6.1[2]': 0 } }, stored))
      .toEqual({ answers: { '6.1.1': [{ _index: 2 }] } })
  })

  it.each([[null], [{}], [{ answers: { '6.1.1': [{ _index: 2 }] } }], [{ answers: { '6.1': 0 } }]])(
    'returns a state without loose links as it is (%j)',
    (state) => {
      expect(restoreRowLinks(state, previous)).toBe(state)
    },
  )
})
