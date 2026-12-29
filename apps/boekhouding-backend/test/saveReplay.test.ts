// What a save records and what it stores have to say the same. Over random
// sequences of saves: no answer changes without an edit that names it, and
// the edits, replayed as a rebuild replays them, lead to the answers that are
// stored. For the shapes the editor sends the whole content comes out the
// same, so the hash of a rebuilt version is the hash of the stored one.
import { describe, it, expect } from 'vitest'
import { answersById, dropRepeatedAnswers } from '../src/utils/answersById.js'
import { canonicalJson } from '../src/utils/canonicalJson.js'
import { diffStates, type EditRecord } from '../src/utils/diffStates.js'
import { parseFieldUrn, parseInstanceId } from '../src/utils/fieldId.js'
import { replaySave } from '../src/utils/rebuildState.js'
import { versionContent, versionHash } from '../src/utils/versionHash.js'

const URN = 'urn:nl:dpia:3.0'
const SEQUENCES = 1000
const SAVES = 4

type Shape = {
  // Groups with the answers their rows can hold.
  groups: Array<[string, string[]]>
  loose: string[]
  // Of a nested group, the group whose rows its rows can name as their parent.
  parentOf?: Record<string, string>
  // Whether the first state is stored as it was sent, as before this rule.
  storedFromBefore: boolean
}

const SHAPES: Record<string, Shape> = {
  // Groups side by side. 7.2 has no fields of its own: its answers sit under
  // loose keys, like the action points of the IAMA.
  'groups side by side': {
    groups: [['2.1', ['2.1.1', '2.1.2']], ['3.1', ['3.1.1']], ['7.2', []]],
    loose: ['7.2[0]', '7.2[1]', '7.2[2]'],
    storedFromBefore: false,
  },
  // A group inside a group, as the DPIA has them. Both number their rows from 0.
  'a group inside a group': {
    groups: [['2.1', ['2.1.1', '2.1.2']], ['6.1', ['6.1.2']], ['6.1.1', ['6.1.1.3']], ['7.2', []]],
    loose: ['7.2[0]', '7.2[1]'],
    storedFromBefore: false,
  },
  // The rows of a nested group name the parent row they belong to.
  'groups inside a group, with their parent rows': {
    groups: [['2.1', ['2.1.1', '2.1.2']], ['6.1', ['6.1.2']], ['6.1.1', ['6.1.1.3']], ['6.1.5', ['6.1.5.1']], ['7.2', []]],
    loose: ['7.2[0]', '7.2[1]'],
    parentOf: { '6.1.1': '6.1', '6.1.5': '6.1' },
    storedFromBefore: false,
  },
  // What the editor does not send: an answer under a loose key beside its
  // group, in the row of a group that is not its own, and in the row of the
  // outer group.
  'answers in places the editor does not use': {
    groups: [
      ['2.1', ['2.1.1', '2.1.2']],
      ['2.10', ['2.1.1', '2.10.1']],
      ['6.1', ['6.1.1.3']],
      ['6.1.1', ['6.1.1.3']],
      ['7.2', []],
    ],
    loose: ['2.1.1[0]', '2.1.1[1]', '2.1.2[1]', '2.1.1[2]', '6.1.1.3[0]', '6.1.1.3[1]', '7.2[0]', '7.2[1]'],
    storedFromBefore: true,
  },
  // What only an import or a call of the API makes: rows under the key that
  // an answer of a row has when it is held loose.
  'rows under the key of an answer of a row': {
    groups: [['2.1', ['2.1.1', '2.1.2']], ['2.1.1[1]', ['2.1.1.1']], ['7.2', []]],
    loose: ['2.1.1[1]', '2.1.1.1[0]', '2.1.1.1[1]', '2.1.2[1]', '7.2[0]'],
    storedFromBefore: true,
  },
}

const answer = (value: unknown) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })
// The fields of an object have no order: a tab sends them as they were filled
// in, and the database gives them back in an order of its own.
const same = (a: unknown, b: unknown) => (a === undefined || b === undefined ? a === b : canonicalJson(a) === canonicalJson(b))

// A state as the database gives it back: of every object the shorter key
// first, and keys of one length by their bytes.
function asGivenBack(value: any): any {
  if (Array.isArray(value)) return value.map(asGivenBack)
  if (typeof value !== 'object' || value === null) return value
  const keys = Object.keys(value).sort((a, b) => Buffer.byteLength(a) - Buffer.byteLength(b) || Buffer.compare(Buffer.from(a), Buffer.from(b)))
  return Object.fromEntries(keys.map(key => [key, asGivenBack(value[key])]))
}

function statesOf(shape: Shape, seedStart: number) {
  let seed = seedStart
  // mulberry32
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(options: T[]): T => options[Math.floor(random() * options.length)]
  const inAnyOrder = <T>(entries: T[]): T[] => entries.map(entry => [random(), entry] as const)
    .sort((a, b) => a[0] - b[0]).map(pair => pair[1])
  // A picture is a value with fields, which a tab sends in the order they
  // were filled in.
  const picture = (title: string) => Object.fromEntries(inAnyOrder([
    ['data', 'data:image/png;base64,AA'], ['title', title], ['description', 'Uitleg'], ['source', 'Eigen werk'],
  ]))
  const values = ['a', 'b', 'c', '', picture('a'), picture('a'), picture('b')]

  const next = () => {
    const entries: Array<[string, unknown]> = []
    if (random() < 0.5) entries.push(['0.1', answer(pick(values))])
    for (const key of shape.loose) {
      if (random() < 0.4) entries.push([key, answer(pick(values))])
    }
    for (const [key, children] of shape.groups) {
      // A question that was no group yet when it was answered: its answer
      // sits under the key that the rows take in another save.
      if (random() < 0.15) {
        entries.push([key, answer(pick(values))])
        continue
      }
      if (random() < 0.4) continue
      const rows = [0, 1, 2].filter(() => random() < 0.6).map(index => ({
        _index: index,
        ...Object.fromEntries(children.filter(() => random() < 0.6).map(child => [child, answer(pick(values))])),
        ...(shape.parentOf?.[key] && random() < 0.5 && { [shape.parentOf[key]]: pick([0, 1, 2]) }),
      }))
      if (rows.length > 0) entries.push([key, rows])
    }
    // The order of the keys is the sender's.
    const answers = Object.fromEntries(inAnyOrder(entries))
    return { metadata: { urn: URN, completedTasks: ['1', '2'].filter(() => random() < 0.3) }, answers }
  }
  return { next, random }
}

// The answers that changed between two states without an edit that says so.
// An answer is named by its own edit, or by the edit of the row that went
// with it or came with it.
function unrecorded(before: any, after: any, edits: EditRecord[]): string[] {
  const oldHeld = answersById(before.answers)
  const newHeld = answersById(after.answers)
  const keyOf = (edit: EditRecord) => parseFieldUrn(edit.fieldId)!.key
  const missing: string[] = []

  for (const id of new Set([...oldHeld.keys(), ...newHeld.keys()])) {
    const was = oldHeld.get(id)
    const is = newHeld.get(id)
    if (same(was?.value, is?.value)) continue

    const change = edits.find(edit => edit.editType === 'answer_change' && keyOf(edit) === id)
    if (change) {
      if (!same(change.oldValue, was?.value ?? null) || !same(change.newValue, is?.value ?? null)) missing.push(id)
      continue
    }
    const { taskId, index } = parseInstanceId(id)
    const wentWithItsRow = was !== undefined && edits.some(edit => edit.editType === 'instance_removed'
      && keyOf(edit) === `${was.group}[${index}]` && same((edit.oldValue as any)?.[taskId], was.value))
    const cameWithItsRow = is !== undefined && edits.some(edit => edit.editType === 'instance_added'
      && keyOf(edit) === `${is.group}[${index}]` && same((edit.newValue as any)?.[taskId], is.value))
    if ((was === undefined || wentWithItsRow) && (is === undefined || cameWithItsRow)) continue
    missing.push(id)
  }
  return missing
}

const answersOf = (state: unknown) => Object.entries(versionContent(state, URN).answers).sort()

describe.each(Object.entries(SHAPES))('saves of %s', (_name, shape) => {
  const editorSendsIt = !shape.storedFromBefore
  const run = () => {
    const { next, random } = statesOf(shape, 20261223)
    const asStored = (state: unknown) => dropRepeatedAnswers(state).state as any
    const found = {
      saves: 0, unrecorded: [] as string[], answers: 0, content: 0, rebuiltAnswers: 0, rebuiltContent: 0, moved: 0,
      // The keys that went from a plain answer to rows or back, and those of
      // them where the rows were a first row without answers.
      kind: 0, kindOfAnEmptyFirstRow: 0,
      // The answers of rows that a save both gave a value and took away.
      givenAndTaken: 0,
      // The edits of an answer that say it went from a value to that value.
      // An answer that outlives its row has one on purpose, and is left out.
      withoutAChange: 0,
    }
    const isPlain = (value: unknown) => value !== undefined && !Array.isArray(value)
    const isEmptyFirstRow = (value: unknown) => same(value, [{ _index: 0 }])

    for (let sequence = 0; sequence < SEQUENCES; sequence++) {
      let stored: any = asGivenBack(shape.storedFromBefore && random() < 0.5 ? next() : asStored(next()))
      let rebuilt: unknown = stored
      for (let save = 0; save < SAVES; save++) {
        const sent = asStored(next())
        const edits = diffStates(stored, sent, 'someone')
        found.saves++

        const given = new Set<string>()
        const taken = new Set<string>()
        const wentWithARow = new Set<string>()
        for (const edit of edits) {
          const { key } = parseFieldUrn(edit.fieldId)!
          const { taskId, index } = parseInstanceId(key)
          if (index === undefined) continue
          if (edit.editType === 'instance_added') Object.keys(edit.newValue ?? {}).forEach(child => given.add(`${child}[${index}]`))
          if (edit.editType === 'instance_removed') Object.keys(edit.oldValue ?? {}).forEach(child => wentWithARow.add(`${child}[${index}]`))
          if (edit.editType === 'answer_change') (edit.newValue === null ? taken : given).add(`${taskId}[${index}]`)
        }
        found.givenAndTaken += [...taken].filter(id => given.has(id)).length
        found.withoutAChange += edits.filter(edit => edit.editType === 'answer_change'
          && same(edit.oldValue, edit.newValue) && !wentWithARow.has(parseFieldUrn(edit.fieldId)!.key)).length

        const missing = unrecorded(stored, sent, edits)
        if (missing.length > 0 && found.unrecorded.length < 3) {
          found.unrecorded.push(JSON.stringify({ missing, stored: stored.answers, sent: sent.answers }))
        }
        const oldHeld = answersById(stored.answers)
        for (const [id, held] of answersById(sent.answers)) {
          const was = oldHeld.get(id)
          if (was && was.group !== held.group) found.moved++
        }
        for (const [key] of shape.groups) {
          for (const [one, other] of [[stored.answers[key], sent.answers[key]], [sent.answers[key], stored.answers[key]]]) {
            if (!isPlain(one) || !Array.isArray(other)) continue
            found.kind++
            if (isEmptyFirstRow(other)) found.kindOfAnEmptyFirstRow++
          }
        }

        const replayed = replaySave(stored, edits)
        if (!same(answersOf(replayed), answersOf(sent))) found.answers++
        if (versionHash(replayed, URN) !== versionHash(sent)) found.content++

        rebuilt = replaySave(rebuilt, edits)
        if (!same(answersOf(rebuilt), answersOf(sent))) found.rebuiltAnswers++
        if (versionHash(rebuilt, URN) !== versionHash(sent)) found.rebuiltContent++

        stored = asGivenBack(sent)
      }
    }
    return found
  }
  const found = run()

  it('names every answer that changes in an edit', () => {
    expect(found.saves).toBe(SEQUENCES * SAVES)
    expect(found.kind).toBeGreaterThan(1000)
    expect(found.kindOfAnEmptyFirstRow).toBeGreaterThan(10)
    expect(found.unrecorded).toEqual([])
  })

  // A rebuild reads such a pair as a save from before answers were compared
  // by their id: the answer keeps the value.
  it('never takes an answer away in the save that gives it a value', () => {
    expect(found.givenAndTaken).toBe(0)
  })

  it('records no answer that is the same but for the order of its fields', () => {
    expect(found.withoutAChange).toBe(0)
  })

  it('rebuilds the answers that are stored, from one save and from the whole history', () => {
    expect(found.answers).toBe(0)
    expect(found.rebuiltAnswers).toBe(0)
  })

  if (editorSendsIt) {
    it('rebuilds the content its hash is taken over', () => {
      expect(found.content).toBe(0)
      expect(found.rebuiltContent).toBe(0)
    })
  } else {
    // Which rows are empty depends on the place an answer is held in, and an
    // edit names the answer without its place. The save route writes a line
    // in the log for such a save.
    it('can differ in the rows it lists as empty, and in nothing else', () => {
      expect(found.moved).toBeGreaterThan(1000)
      expect(found.content).toBeGreaterThan(0)
      expect(found.content).toBeLessThan(found.saves)
    })
  }
})

// A question can become a repeatable group after it was answered, and the
// other way round. The answer under the key goes or comes beside the rows.
describe('a key that changes between a plain answer and rows', () => {
  const state = (answers: Record<string, unknown>) => ({ metadata: { urn: URN }, answers })
  const plain = (value: string) => state({ '2.1': answer(value) })
  const rows = state({ '2.1': [{ _index: 0, '2.1.1': answer('a') }, { _index: 1, '2.1.1': answer('b') }] })

  it.each<[string, unknown[]]>([
    ['plain, a first row without answers, plain', [plain('x'), state({ '2.1': [{ _index: 0 }] }), plain('y')]],
    ['plain, rows that hold answers', [plain('x'), rows]],
    ['rows that hold answers, plain', [rows, plain('y')]],
  ])('is recorded, and rebuilds the content its hash is taken over: %s', (_name, states) => {
    let rebuilt = states[0]
    for (let save = 1; save < states.length; save++) {
      const edits = diffStates(states[save - 1], states[save], 'someone')
      expect(edits.map(edit => [edit.editType, parseFieldUrn(edit.fieldId)!.key])).toContainEqual(['answer_change', '2.1'])
      expect(unrecorded(states[save - 1], states[save], edits)).toEqual([])
      expect(versionHash(replaySave(states[save - 1], edits), URN)).toBe(versionHash(states[save]))
      rebuilt = replaySave(rebuilt, edits)
      expect(versionHash(rebuilt, URN)).toBe(versionHash(states[save]))
    }
  })
})
