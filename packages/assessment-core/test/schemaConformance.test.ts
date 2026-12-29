import { describe, it, expect } from 'vitest'

import { ANSWER_KEY, ANSWER_KEY_MAX_LENGTH, TASK_ID, isValidAnswerKey, isValidTaskId } from '../src/utils/sanitizeState'
import { OUTPUT_SCHEMA_URL } from '../src/models/assessmentState'
import outputSchema from '../../../schemas/assessment-output.v2.schema.json' with { type: 'json' }
import prescan from '../../../sources/generated/PreScanDPIA.json' with { type: 'json' }
import dpia from '../../../sources/generated/DPIA.json' with { type: 'json' }
import iama from '../../../sources/generated/IAMA.json' with { type: 'json' }

// The backend reads the schema at startup, the client cannot. These two hold
// what the client hardcodes against the schema, so the copies cannot drift.
const schema = outputSchema as any
const answerKeyPattern = new RegExp(schema.$defs.answerKey.pattern)
const groupedChildPattern = new RegExp(schema.$defs.indexedGroupElement.propertyNames.pattern)
const completedTask = schema.properties.metadata.properties.completedTasks.items
const completedTaskPattern = new RegExp(completedTask.pattern)
const urn = schema.properties.metadata.properties.urn

describe('client constants match the output schema', () => {
  it('uses the schema answer-key pattern verbatim', () => {
    expect(ANSWER_KEY.source).toBe(schema.$defs.answerKey.pattern)
  })

  it('uses the schema limit on the length of an answer key, which a key in a row has as well', () => {
    expect(ANSWER_KEY_MAX_LENGTH).toBe(schema.$defs.answerKey.maxLength)
    expect(schema.$defs.indexedGroupElement.propertyNames.maxLength).toBe(schema.$defs.answerKey.maxLength)
  })

  it('refuses a key of more segments or characters than the schema allows', () => {
    const segments = (count: number) => `2.${Array.from({ length: count - 1 }, () => 'a').join('.')}`
    const characters = (count: number) => `2.${'a'.repeat(count - 2)}`
    for (const [key, valid] of [[segments(32), true], [segments(33), false], [`${segments(32)}[7]`, true], [`${segments(33)}[7]`, false]] as const) {
      expect(answerKeyPattern.test(key)).toBe(valid)
      expect(groupedChildPattern.test(key)).toBe(valid)
      expect(isValidAnswerKey(key)).toBe(valid)
    }
    expect(isValidAnswerKey(characters(256))).toBe(true)
    expect(isValidAnswerKey(characters(257))).toBe(false)
  })

  // A completed section is named by a task id: an answer key without the
  // index of a row, held to the same limits.
  it('uses the schema pattern and length limit for a completed section', () => {
    expect(TASK_ID.source).toBe(completedTask.pattern)
    expect(completedTask.maxLength).toBe(schema.$defs.answerKey.maxLength)
    expect(`${TASK_ID.source.slice(0, -1)}(\\[(0|[1-9][0-9]{0,8})\\])?$`).toBe(ANSWER_KEY.source)
  })

  it('refuses a completed section of more segments or characters than the schema allows', () => {
    const segments = (count: number) => `2.${Array.from({ length: count - 1 }, () => 'a').join('.')}`
    const characters = (count: number) => `2.${'a'.repeat(count - 2)}`
    for (const [id, valid] of [['3', true], [segments(32), true], [segments(33), false], ['3[0]', false], ['__proto__', false]] as const) {
      expect(completedTaskPattern.test(id)).toBe(valid)
      expect(isValidTaskId(id)).toBe(valid)
    }
    expect(isValidTaskId(characters(256))).toBe(true)
    expect(isValidTaskId(characters(257))).toBe(false)
    expect(isValidTaskId(3 as never)).toBe(false)
  })

  // The history names an answer of a row by its task id and the number of the
  // row, so an index has one spelling: no leading zeros, and no more digits
  // than a number holds exactly.
  it('takes the index of a row in one spelling only', () => {
    for (const [key, valid] of [
      ['2.1[0]', true], ['2.1[7]', true], ['2.1[10]', true], ['2.1[999999999]', true],
      ['2.1[01]', false], ['2.1[00]', false], ['2.1[1000000000]', false], ['2.1[9007199254740993]', false], ['2.1[]', false],
    ] as const) {
      expect(answerKeyPattern.test(key)).toBe(valid)
      expect(groupedChildPattern.test(key)).toBe(valid)
      expect(isValidAnswerKey(key)).toBe(valid)
    }
  })

  it('holds the number of a row to the largest index a key can name', () => {
    const largest = schema.$defs.indexedGroupElement.properties._index.maximum
    expect(largest).toBe(999999999)
    expect(isValidAnswerKey(`2.1[${largest}]`)).toBe(true)
    expect(isValidAnswerKey(`2.1[${largest + 1}]`)).toBe(false)
  })

  it('has a limit on the length of the urn of a definition', () => {
    expect(urn.maxLength).toBe(schema.$defs.answerKey.maxLength)
  })

  it('uses the schema $schema URL verbatim', () => {
    expect(OUTPUT_SCHEMA_URL).toBe(schema.properties.$schema.const)
  })

  // The client validates child keys inside a repeatable group with the same
  // isValidAnswerKey, plus '_index'. The schema spells that out separately.
  it('accepts inside a repeatable group exactly what it accepts outside it', () => {
    expect(groupedChildPattern.test('_index')).toBe(true)
    for (const key of ['0.1', '2.1.3[0]', '2.2A.1', '5.A.grp-gediend']) {
      expect(groupedChildPattern.test(key)).toBe(isValidAnswerKey(key))
    }
  })

  it('keeps prototype-bearing keys out at every level', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(answerKeyPattern.test(key)).toBe(false)
      expect(groupedChildPattern.test(key)).toBe(false)
      expect(isValidAnswerKey(key)).toBe(false)
    }
  })
})

// A pattern narrower than the ids the sources actually use costs the user
// every answer from the first such field on.
interface SourceTask {
  id: string
  tasks?: SourceTask[]
}

function collectIds(tasks: SourceTask[], out: string[] = []): string[] {
  for (const task of tasks) {
    out.push(task.id)
    if (task.tasks) collectIds(task.tasks, out)
  }
  return out
}

interface Source { urn: string; version: string; tasks: SourceTask[] }

const sources: Array<[string, Source]> = [
  ['pre-scan', prescan as unknown as Source],
  ['DPIA', dpia as unknown as Source],
  ['IAMA', iama as unknown as Source],
]

describe.each(sources)('%s task ids', (_name, source) => {
  it('are all valid answer keys, in the schema and in the client sanitizer', () => {
    const invalid = collectIds(source.tasks).filter(
      (id) => !answerKeyPattern.test(id) || !isValidAnswerKey(id),
    )
    expect(invalid).toEqual([])
  })

  // The limits are there to refuse a key no form has. They leave room for a
  // form several times as deep, and for the index of a row.
  it('are far inside the limits on segments and length of an answer key', () => {
    const ids = collectIds(source.tasks).filter((id) => answerKeyPattern.test(id))
    expect(Math.max(...ids.map((id) => id.split('.').length))).toBeLessThanOrEqual(8)
    expect(Math.max(...ids.map((id) => id.length))).toBeLessThanOrEqual(64)
    expect(ids.filter((id) => !isValidAnswerKey(`${id}[999999]`))).toEqual([])
  })

  it('have root ids that are valid completedTasks entries, in the schema and in the client', () => {
    const invalid = source.tasks.map((task) => task.id).filter((id) => !completedTaskPattern.test(id) || !isValidTaskId(id))
    expect(invalid).toEqual([])
  })

  // What a save sends as metadata.urn: the urn of the definition with its version.
  it('belong to a definition whose urn the schema accepts, far inside its limit', () => {
    const sent = `${source.urn}:${source.version}`
    expect(sent).toMatch(new RegExp(urn.pattern))
    expect(sent.length).toBeLessThanOrEqual(64)
  })
})
