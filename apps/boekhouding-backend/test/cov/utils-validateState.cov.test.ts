import { describe, it, expect } from 'vitest'
import { validateState, OUTPUT_SCHEMA_URL } from '../../src/utils/validateState.js'

const SCHEMA_URL = 'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

describe('OUTPUT_SCHEMA_URL', () => {
  it('is derived from the schema $schema const', () => {
    expect(OUTPUT_SCHEMA_URL).toBe(SCHEMA_URL)
  })
})

function validState(answers: Record<string, unknown> = {}) {
  return {
    $schema: SCHEMA_URL,
    metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z' },
    answers,
  }
}

const answer = (value: unknown) => ({ value, lastEditedAt: '2026-01-01T00:00:00.000Z' })

// The deepest task id in the forms is this one of the IAMA, which is also the
// longest. packages/assessment-core/test/schemaConformance.test.ts holds every
// task id of the forms against the same pattern.
describe('validateState, the size of an answer key', () => {
  const segments = (count: number) => `2.${Array.from({ length: count - 1 }, () => 'a').join('.')}`
  const characters = (count: number) => `2.${'a'.repeat(count - 2)}`

  it('accepts the deepest task id of the forms, alone and in a row', () => {
    expect(validateState(validState({ '2.2B.4.afbeeldingen.afbeelding[12]': answer('x') })).valid).toBe(true)
    expect(validateState(validState({ '2.2B.4.afbeeldingen': [{ _index: 12, '2.2B.4.afbeeldingen.afbeelding': answer('x') }] })).valid).toBe(true)
  })

  it('accepts a key of 32 segments and refuses one of 33, alone and in a row', () => {
    expect(validateState(validState({ [segments(32)]: answer('x') })).valid).toBe(true)
    expect(validateState(validState({ [segments(33)]: answer('x') })).valid).toBe(false)
    expect(validateState(validState({ '2': [{ _index: 0, [segments(32)]: answer('x') }] })).valid).toBe(true)
    expect(validateState(validState({ '2': [{ _index: 0, [segments(33)]: answer('x') }] })).valid).toBe(false)
  })

  it('accepts a key of 256 characters and refuses one of 257, alone and in a row', () => {
    expect(validateState(validState({ [characters(256)]: answer('x') })).valid).toBe(true)
    expect(validateState(validState({ [characters(257)]: answer('x') })).valid).toBe(false)
    expect(validateState(validState({ '2': [{ _index: 0, [characters(256)]: answer('x') }] })).valid).toBe(true)
    expect(validateState(validState({ '2': [{ _index: 0, [characters(257)]: answer('x') }] })).valid).toBe(false)
  })
})

describe('validateState, the size of the other ids', () => {
  const segments = (count: number) => `2.${Array.from({ length: count - 1 }, () => 'a').join('.')}`
  const withMetadata = (metadata: Record<string, unknown>) => {
    const state = validState({})
    return { ...state, metadata: { ...state.metadata, ...metadata } }
  }

  it('accepts a urn of 256 characters and refuses one of 257', () => {
    const urn = (length: number) => `urn:nl:${'a'.repeat(length - 'urn:nl::3.0'.length)}:3.0`
    expect(urn(256)).toHaveLength(256)
    expect(validateState(withMetadata({ urn: urn(256) })).valid).toBe(true)
    expect(validateState(withMetadata({ urn: urn(257) })).valid).toBe(false)
  })

  it('accepts the root ids of the forms as completed sections', () => {
    expect(validateState(withMetadata({ completedTasks: ['0', '11', '2'] })).valid).toBe(true)
  })

  it('accepts a completed section of 32 segments and refuses one of 33', () => {
    expect(validateState(withMetadata({ completedTasks: [segments(32)] })).valid).toBe(true)
    expect(validateState(withMetadata({ completedTasks: [segments(33)] })).valid).toBe(false)
  })

  it('accepts a completed section of 256 characters and refuses one of 257', () => {
    expect(validateState(withMetadata({ completedTasks: [`2.${'a'.repeat(254)}`] })).valid).toBe(true)
    expect(validateState(withMetadata({ completedTasks: [`2.${'a'.repeat(255)}`] })).valid).toBe(false)
  })
})

// The index of a field id in the history is a number, so two spellings of one
// index ("[1]" and "[01]") would be two answers with one field id. A number
// past what a double holds exactly would be another number once it is read.
describe('validateState, the index in an answer key', () => {
  it.each(['2.1[0]', '2.1[7]', '2.1[10]', '2.1[999999999]'])('accepts %s, beside the groups and in a row', (key) => {
    expect(validateState(validState({ [key]: answer('x') })).valid).toBe(true)
    expect(validateState(validState({ '2.9': [{ _index: 0, [key]: answer('x') }] })).valid).toBe(true)
  })

  it.each(['2.1[01]', '2.1[00]', '2.1[007]', '2.1[1000000000]', '2.1[9007199254740993]', '2.1[]'])('refuses %s, beside the groups and in a row', (key) => {
    expect(validateState(validState({ [key]: answer('x') })).valid).toBe(false)
    expect(validateState(validState({ '2.9': [{ _index: 0, [key]: answer('x') }] })).valid).toBe(false)
  })

  it('refuses the two spellings of one index together', () => {
    expect(validateState(validState({ '2.1[1]': answer('x'), '2.1[01]': answer('y') })).valid).toBe(false)
  })

  it('holds the number of a row to the largest index a key can name', () => {
    expect(validateState(validState({ '2.1': [{ _index: 999999999, '2.1.1': answer('x') }] })).valid).toBe(true)
    expect(validateState(validState({ '2.1': [{ _index: 1000000000, '2.1.1': answer('x') }] })).valid).toBe(false)
    expect(validateState(validState({ '2.1': [{ _index: 1e21, '2.1.1': answer('x') }] })).valid).toBe(false)
  })
})

describe('validateState', () => {
  it('accepts a conforming export-shaped state', () => {
    const result = validateState(validState({ '0.1': answer('Inleiding') }))
    expect(result.valid).toBe(true)
    expect(result.errors).toBe('')
  })

  it('accepts a grouped repeatable answer', () => {
    const result = validateState(validState({
      '2.1': [
        { _index: 0, '2.1.1': answer('Email') },
        { _index: 1 },
      ],
    }))
    expect(result.valid).toBe(true)
  })

  it('accepts an allowed embedded image value', () => {
    const result = validateState(validState({
      '0.1': answer({ data: 'data:image/png;base64,iVBORw0KGgo=', title: 'Diagram' }),
    }))
    expect(result.valid).toBe(true)
  })

  it('accepts the extra top-level _prescanAnswers field the DPIA client sends', () => {
    const result = validateState({
      ...validState({ '0.1': answer('x') }),
      _prescanAnswers: { '0.1': answer('leftover') },
    })
    expect(result.valid).toBe(true)
  })

  it('accepts grouped repeatable answers inside _prescanAnswers', () => {
    const result = validateState({
      ...validState(),
      _prescanAnswers: { '2.1': [{ _index: 0, '2.1.1': answer('Email') }] },
    })
    expect(result.valid).toBe(true)
  })

  // The schema stays open at the root on purpose: an export from before the v2
  // migration carries `taskState` and `metadata.activeNamespace` and still
  // declares this schema URL, so closing it would retroactively invalidate
  // files this app produced itself. stripUnknownStateKeys drops those keys
  // before they can be persisted, and logs what it dropped.
  it('accepts a legacy key at the root, which the stripper removes instead', () => {
    const result = validateState({ ...validState(), taskState: { dpia: {} } })
    expect(result.valid).toBe(true)
  })

  it('accepts a legacy metadata key, which the stripper removes instead', () => {
    const result = validateState({
      ...validState(),
      metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z', activeNamespace: 'dpia' },
    })
    expect(result.valid).toBe(true)
  })

  it('still rejects a malformed _prescanAnswers key', () => {
    const result = validateState({
      ...validState(),
      _prescanAnswers: { 'geen-taak-id': answer('x') },
    })
    expect(result.valid).toBe(false)
  })

  it('accepts a realistic full client payload (drift guard for buildApiState)', () => {
    // Mirrors every shape buildApiState() emits in one payload — text, checkbox
    // array, embedded image, a grouped repeatable with a nested image, completed
    // tasks, and the _prescanAnswers envelope. If strict validation ever starts
    // rejecting a legitimate save, this test fails before it reaches production.
    const result = validateState({
      $schema: SCHEMA_URL,
      metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z', completedTasks: ['0', '1'] },
      answers: {
        '0.1': answer('Projectnaam'),
        '0.2': answer(['optie-a', 'optie-b']),
        '0.3': answer({ data: 'data:image/webp;base64,UklGRg==', title: 'Diagram', source: 'arch.webp' }),
        '2.1': [
          { _index: 0, '2.1.1': answer('Email'), '2.1.2': answer({ data: 'data:image/png;base64,iVBORw0KGgo=' }) },
          { _index: 1, '2.1.1': answer('Telefoon') },
        ],
      },
      _prescanAnswers: { '0.1': answer('prescan waarde') },
    })
    expect(result.valid).toBe(true)
    expect(result.errors).toBe('')
  })

  // The payload an IAMA loses everything over: its second root task is '1.0' and
  // its question ids carry letters, so a digits-only pattern 400s the whole save.
  it('accepts a realistic IAMA payload (letter task ids, root task "1.0")', () => {
    const result = validateState({
      $schema: SCHEMA_URL,
      metadata: { urn: 'urn:nl:iama:1.0', createdAt: '2026-01-01T00:00:00.000Z', completedTasks: ['0', '1.0'] },
      answers: {
        '1.actiepunten.tekst': answer('Actiepunt'),
        '2.2A.1': answer('Antwoord'),
        '5.A.grp-gediend': [{ _index: 0, '5.A.1': answer('Belang') }],
      },
    })
    expect(result.valid).toBe(true)
    expect(result.errors).toBe('')
  })

  it('rejects state missing $schema and reports an error', () => {
    const { $schema, ...withoutSchema } = validState()
    const result = validateState(withoutSchema)
    expect(result.valid).toBe(false)
    expect(result.errors).not.toBe('')
  })

  it('rejects state missing metadata.urn', () => {
    const result = validateState({
      $schema: SCHEMA_URL,
      metadata: { createdAt: '2026-01-01T00:00:00.000Z' },
      answers: {},
    })
    expect(result.valid).toBe(false)
  })

  it('rejects an invalid answer key', () => {
    const result = validateState(validState({ 'invalid key': answer('x') }))
    expect(result.valid).toBe(false)
  })

  it('rejects non-numeric completedTasks', () => {
    const result = validateState({
      $schema: SCHEMA_URL,
      metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z', completedTasks: ['abc'] },
      answers: {},
    })
    expect(result.valid).toBe(false)
  })

  it('rejects a grouped element without _index', () => {
    const result = validateState(validState({ '2.1': [{ '2.1.1': answer('x') }] }))
    expect(result.valid).toBe(false)
  })

  it('rejects a group with two rows of the same _index, and names the group', () => {
    const result = validateState(validState({
      '0.1': answer('x'),
      '2.1': [{ _index: 0 }, { _index: 2, '2.1.1': answer('x') }],
      '2.2': [{ _index: 1, '2.2.1': answer('x') }, { _index: 0 }, { _index: 1, '2.2.1': answer('y') }],
    }))
    expect(result).toEqual({ valid: false, errors: 'data/answers/2.2 must NOT have rows with the same _index' })
  })

  it('rejects a grouped element with a __proto__ child key', () => {
    // JSON.parse makes __proto__ a real own property (unlike an object literal,
    // where __proto__: sets the prototype). This is how it arrives over HTTP.
    const groups = JSON.parse('[{"_index":0,"__proto__":{"value":"x","lastEditedAt":"2026-01-01T00:00:00.000Z"}}]')
    const result = validateState(validState({ '2.1': groups }))
    expect(result.valid).toBe(false)
  })

  it('rejects an image value whose data is not a data:image URI', () => {
    const result = validateState(validState({ '0.1': answer({ data: 'javascript:alert(1)' }) }))
    expect(result.valid).toBe(false)
  })

  it('rejects a property the format does not define inside an answer', () => {
    const extra = { ...answer('x'), extra: 1 }
    expect(validateState(validState({ '0.1': extra })).valid).toBe(false)
    expect(validateState(validState({ '2.1': [{ _index: 0, '2.1.1': extra }] })).valid).toBe(false)
    expect(validateState({ ...validState(), _prescanAnswers: { '0.1': extra } }).valid).toBe(false)
  })

  it('rejects a property the format does not define inside createdBy', () => {
    const state = validState()
    const createdBy = { name: 'Sam', email: 'sam@example.com' }
    expect(validateState({ ...state, metadata: { ...state.metadata, createdBy } }).valid).toBe(true)
    expect(validateState({ ...state, metadata: { ...state.metadata, createdBy: { ...createdBy, extra: 1 } } }).valid).toBe(false)
  })

  it('takes a number in a row only as a row index', () => {
    const row = (index: unknown, parent: unknown) => validateState(validState({ '6.1.1': [{ _index: index, '6.1': parent }] })).valid
    expect(row(0, 0)).toBe(true)
    expect(row(999999999, 999999999)).toBe(true)
    for (const number of [-1, 0.5, 1000000000]) {
      expect(row(number, 0)).toBe(false)
      expect(row(0, number)).toBe(false)
    }
  })

  it('rejects a number as an answer', () => {
    expect(validateState(validState({ '0.1': 1 })).valid).toBe(false)
    expect(validateState(validState({ '0.1': answer(1) })).valid).toBe(false)
    expect(validateState(validState({ '0.1': answer([1]) })).valid).toBe(false)
  })
})
