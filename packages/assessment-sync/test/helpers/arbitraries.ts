import * as fc from 'fast-check'
import { OUTPUT_SCHEMA_URL } from '../../src/translate.js'
import type { AssessmentState, IsText, Json } from '../../src/types.js'

const segment = fc.constantFrom('1', '2', '3', 'A', 'b', 'x-y', 'tekst')

export const taskId: fc.Arbitrary<string> = fc
  .tuple(fc.constantFrom('0', '1', '2', '12'), fc.array(segment, { maxLength: 2 }))
  .map(([head, rest]) => [head, ...rest].join('.'))

export const answerKey: fc.Arbitrary<string> = fc
  .tuple(taskId, fc.option(fc.nat({ max: 3 }), { nil: undefined }))
  .map(([id, index]) => (index === undefined ? id : `${id}[${index}]`))

/** Well-formed text: whole graphemes, with the cases that break a careless diff. */
export const text: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 12 }),
  fc.constantFrom('', 'ja', 'nee', 'a😀b', 'x\ny', '**vet** en _cursief_', 'e\u0301', '👨‍👩‍👧', '😀😁', ' spaties '),
)

const pieces = (units: string[], maxLength: number): fc.Arbitrary<string> =>
  fc.array(fc.constantFrom(...units), { maxLength }).map((units) => units.join(''))

/** Text with few different characters: many places where one edit could be another. */
export const repetitive = pieces(['a', 'b', ' ', '\n', '\n\n', '- ', '1. ', '2. ', '😀', '😁', '👍🏽'], 14)

/** Text as it may be stored, with what the editor does not show. */
export const stored = pieces(['a', 'b', '\n', '\r', '\r\n', '\u2060', '\r\u2060\n', '- ', '😀'], 14)

const image = fc.record(
  { data: fc.constantFrom('data:image/png;base64,AAAA', 'data:image/webp;base64,BBBB'), title: text, source: text },
  { requiredKeys: ['data'] },
)

export const value: fc.Arbitrary<Json> = fc.oneof(
  { weight: 5, arbitrary: text },
  fc.array(text, { maxLength: 3 }),
  fc.constant(null),
  image,
)

const when = fc.constantFrom('2026-01-01T00:00:00.000Z', '2026-12-23T10:00:00Z')

const answer = fc.record(
  { value, lastEditedAt: when, lastEditedBy: fc.constantFrom('Sam', 'Noor'), extra: fc.constantFrom(1, 'x') },
  { requiredKeys: ['value', 'lastEditedAt'] },
)

const element = fc
  .tuple(
    fc.nat({ max: 4 }),
    fc.dictionary(answerKey, fc.oneof({ weight: 6, arbitrary: answer }, fc.integer({ min: -5, max: 5 })), {
      maxKeys: 3,
    }),
  )
  .map(([index, fields]) => ({ _index: index, ...fields }))

const grouped = fc.dictionary(
  answerKey,
  fc.oneof({ weight: 3, arbitrary: answer }, fc.array(element, { maxLength: 4 })),
  { maxKeys: 8 },
)

/** Any state the schema accepts, for one questionnaire. */
export const state: fc.Arbitrary<AssessmentState> = fc.record(
  {
    $schema: fc.constant(OUTPUT_SCHEMA_URL),
    metadata: fc.record(
      {
        urn: fc.constant('urn:nl:dpia:3.0'),
        createdAt: when,
        completedTasks: fc.array(taskId, { maxLength: 4 }),
        createdBy: fc.record({ name: text }),
      },
      { requiredKeys: ['urn', 'createdAt'] },
    ),
    answers: grouped,
    _prescanAnswers: grouped,
    note: fc.constantFrom('een sleutel die het schema niet kent', 7),
  },
  { requiredKeys: ['$schema', 'metadata', 'answers'] },
) as fc.Arbitrary<AssessmentState>

/** A rule for open text that depends on the task id alone, as the real one does. */
export const isText: fc.Arbitrary<IsText> = fc.nat({ max: 50 }).map((seed) => (id: string) => {
  let hash = seed
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 2 === 0
})

/** A text and what it is after one edit somewhere in it. */
export const edit: fc.Arbitrary<[string, string]> = fc
  .tuple(text, fc.nat({ max: 20 }), fc.nat({ max: 20 }), text)
  .map(([before, at, remove, insert]) => {
    const units = [...before]
    const from = Math.min(at, units.length)
    return [
      before,
      units.slice(0, from).join('') + insert + units.slice(Math.min(units.length, from + remove)).join(''),
    ]
  })

// For the tests with several replicas a key is either a group or an answer,
// as in a questionnaire. A client that writes both breaks the layout.
const GROUPS = ['2.1', '4.2', '12.x-y']
const topKey = fc.constantFrom('0.1', '1.2', '1.A.tekst', '9.1', '0.1[2]')
const childKey = fc.constantFrom('2.1.1', '2.1.2', '2.1.tekst', '4.2.b[1]')
const group = fc.constantFrom(...GROUPS)
const index = fc.nat({ max: 2 })

const rowAddress = fc.tuple(group, index, childKey).map(([parent, at, key]) => `${parent}[${at}]/${key}`)
const address = fc.oneof(topKey, rowAddress)

export type Operation =
  | { type: 'value'; address: string; value: Json }
  | { type: 'text'; address: string; at: number; remove: number; insert: string }
  | { type: 'remove'; address: string }
  | { type: 'add-row'; group: string; index: number }
  | { type: 'remove-row'; group: string; index: number }
  | { type: 'completed'; taskId: string; completed: boolean }

export const operation: fc.Arbitrary<Operation> = fc.oneof(
  fc.record({ type: fc.constant('value' as const), address, value }),
  fc.record({
    type: fc.constant('text' as const),
    address,
    at: fc.nat({ max: 10 }),
    remove: fc.nat({ max: 3 }),
    insert: text,
  }),
  fc.record({ type: fc.constant('remove' as const), address }),
  fc.record({ type: fc.constant('add-row' as const), group, index }),
  fc.record({ type: fc.constant('remove-row' as const), group, index }),
  fc.record({ type: fc.constant('completed' as const), taskId, completed: fc.boolean() }),
)

const row = fc
  .tuple(index, fc.dictionary(childKey, answer, { maxKeys: 3 }))
  .map(([at, fields]) => ({ _index: at, ...fields }))

/** A state in which the keys keep to that split, to start replicas from. */
export const sharedState: fc.Arbitrary<AssessmentState> = fc
  .tuple(
    fc.dictionary(topKey, answer, { maxKeys: 4 }),
    fc.dictionary(group, fc.array(row, { maxLength: 3 }), { maxKeys: 2 }),
    fc.array(taskId, { maxLength: 2 }),
  )
  .map(([top, groups, completedTasks]) => ({
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z', completedTasks },
    answers: { ...top, ...groups },
  })) as fc.Arbitrary<AssessmentState>

// fast-check builds a record without a prototype, and Yjs stores only plain objects.
const plain = (item: unknown): Json => JSON.parse(JSON.stringify(item)) as Json
const plainAnswer = answer.map(plain)

// What a replica can put in the document without this package: any entry at
// any address, a text, a marker. Most of it is what the package writes too,
// some of it is not, and the generator does not say which.
const anyJson: fc.Arbitrary<Json> = fc.oneof(
  { weight: 4, arbitrary: value.map(plain) },
  fc.integer({ min: -5, max: 5 }),
  plainAnswer,
  fc.array(row, { maxLength: 2 }).map(plain),
  fc.record({ note: text }).map(plain),
)

const anyEntry: fc.Arbitrary<Json> = fc.oneof(
  { weight: 5, arbitrary: anyJson.map((v) => ({ v })) },
  { weight: 2, arbitrary: fc.constant({ t: 1 }) },
  { weight: 2, arbitrary: anyJson.map((r) => ({ r })) },
  { weight: 1, arbitrary: fc.constantFrom<Json>('kaal', { x: 1 }, { v: 1, t: 1 }, { t: 2 }) },
)

const anyAddress = fc.oneof({ weight: 12, arbitrary: address }, group, fc.constantFrom('4.2[1]', 'geen adres'))

export type Part =
  | { root: 'answers'; key: string; entry: Json }
  | { root: 'text'; address: string; insert: string }
  | { root: 'instances'; key: string; marker: Json }
  | { root: 'completed' | 'prescan'; key: string; held: Json }
  | { root: 'meta'; urn: string }

export const part: fc.Arbitrary<Part> = fc.oneof(
  { weight: 7, arbitrary: fc.record({ root: fc.constant('answers' as const), key: anyAddress, entry: anyEntry }) },
  {
    weight: 2,
    arbitrary: fc.record({
      root: fc.constant('answers' as const),
      key: rowAddress,
      entry: fc.oneof(anyJson, plainAnswer).map((r) => ({ r })),
    }),
  },
  { weight: 4, arbitrary: fc.record({ root: fc.constant('text' as const), address, insert: text }) },
  {
    weight: 3,
    arbitrary: fc.record({
      root: fc.constant('instances' as const),
      key: fc.tuple(group, index).map(([parent, at]) => `${parent}[${at}]`),
      marker: fc.constantFrom<Json>(true, true, 'client-a'),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ root: fc.constant('completed' as const), key: taskId, held: fc.constant(true) }),
  },
  { weight: 2, arbitrary: fc.record({ root: fc.constant('prescan' as const), key: answerKey, held: anyJson }) },
  { weight: 1, arbitrary: fc.record({ root: fc.constant('meta' as const), urn: fc.constant('urn:nl:iama:1.0') }) },
)
