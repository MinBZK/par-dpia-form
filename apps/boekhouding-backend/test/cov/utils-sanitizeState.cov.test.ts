import { describe, it, expect } from 'vitest'
import { stripUnknownStateKeys } from '../../src/utils/sanitizeState.js'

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
