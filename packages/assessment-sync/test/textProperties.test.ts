import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges, diffTextAt } from '../src/diff.js'
import { answerText, rawText } from '../src/layout.js'
import type { TextChange } from '../src/types.js'
import { changesForEditor, changesFromEditor, textView, viewOf } from '../src/view.js'
import { typeInText } from '../src/write.js'
import { repetitive, stored } from './helpers/arbitraries.js'
import { holds } from './helpers/property.js'

const inPair = (text: string, at: number): boolean =>
  at > 0 &&
  at < text.length &&
  /[\uD800-\uDBFF]/.test(text[at - 1] as string) &&
  /[\uDC00-\uDFFF]/.test(text[at] as string)

function expectInOrder(before: string, changes: TextChange[]): void {
  let last = 0
  for (const { from, to, insert } of changes) {
    expect(from).toBeGreaterThanOrEqual(last)
    expect(to).toBeGreaterThanOrEqual(from)
    expect(to).toBeLessThanOrEqual(before.length)
    expect(inPair(before, from) || inPair(before, to)).toBe(false)
    expect(insert.isWellFormed()).toBe(true)
    expect(from < to || insert !== '').toBe(true)
    last = to
  }
}

/** One edit at a position in code points: what it takes out and what comes in its place. */
const place = fc.tuple(fc.nat({ max: 30 }), fc.nat({ max: 4 }), repetitive)
function edited(
  before: string,
  [at, remove, insert]: [number, number, string],
): { from: number; to: number; after: string } {
  const points = [...before]
  const start = points.slice(0, at).join('')
  const removed = points.slice(at, at + remove).join('')
  const from = start.length
  const to = from + removed.length
  return { from, to, after: start + insert + before.slice(to) }
}

describe('diffTextAt', () => {
  it('describes any edit, in order and with whole surrogate pairs (T1)', () =>
    holds(
      fc.property(repetitive, repetitive, fc.nat({ max: 40 }), (before, after, caret) => {
        const changes = diffTextAt(before, after, caret)
        expect(applyChanges(before, changes)).toBe(after)
        expectInOrder(before, changes)
      }),
      30,
    ))

  it('gives one insert or removal at the caret as it was made (T2)', () =>
    holds(
      fc.property(repetitive, place, fc.boolean(), (before, [at, remove, typed], isInsert) => {
        const insert = isInsert ? typed : ''
        const { from, to, after } = edited(before, [at, isInsert ? 0 : remove, insert])
        const changes = diffTextAt(before, after, from + insert.length)
        expect(changes).toEqual(before === after ? [] : [{ from, to, insert }])
      }),
      30,
    ))
})

describe('the view of a text', () => {
  it('leads back to the raw text and forth again', () =>
    holds(
      fc.property(stored, (raw) => {
        const view = textView(raw)
        expect(view.text).toBe(viewOf(raw))
        for (let at = 0; at <= view.text.length; at++) {
          expect(view.toView(view.toRaw(at, at).to)).toBe(at)
          if (at === view.text.length) continue
          const { from, to } = view.toRaw(at, at + 1)
          expect(viewOf(raw.slice(from, to))).toBe(view.text[at])
        }
      }),
      10,
    ))

  it('writes nothing when an answer is opened', () =>
    holds(
      fc.property(stored, fc.nat({ max: 20 }), (raw, caret) => {
        expect(changesFromEditor(raw, viewOf(raw), caret)).toEqual([])
      }),
      5,
    ))

  it('writes what was typed, and only that', () =>
    holds(
      fc.property(stored, place, (raw, edit) => {
        const view = textView(raw)
        const { from, to, after } = edited(view.text, edit)
        const changes = changesFromEditor(raw, after, from + edit[2].length)
        const next = applyChanges(raw, changes)
        expect(viewOf(next)).toBe(after)
        expectInOrder(raw, changes)
        // Other edits may shift among equal characters or take a whole word.
        if (edit[1] > 0 && edit[2] !== '') return
        const start = raw.slice(0, view.toRaw(from, from).from)
        const end = raw.slice(view.toRaw(from, to).to)
        // A \r on its own may need all of the text stored as shown, see changesFromEditor.
        const mayBeShown = /\r(?!\u2060*\n)/.test(raw) && next === after
        expect((next.startsWith(start) && next.endsWith(end)) || mayBeShown).toBe(true)
      }),
      30,
    ))

  it('shows every change of a stored text, wherever it lands', () => {
    const rawEdit = fc.record({ at: fc.nat({ max: 30 }), remove: fc.nat({ max: 3 }), insert: stored })
    return holds(
      fc.property(stored, fc.array(rawEdit, { minLength: 1, maxLength: 4 }), (before, edits) => {
        const doc = new Y.Doc()
        const text = doc.getText()
        text.insert(0, before)
        text.observe((event) => {
          const changes = changesForEditor(before, text.toString(), event.delta)
          expect(applyChanges(viewOf(before), changes)).toBe(viewOf(text.toString()))
        })
        doc.transact(() => {
          for (const { at, remove, insert } of edits) {
            const from = Math.min(at, text.length)
            text.delete(from, Math.min(remove, text.length - from))
            text.insert(from, insert)
          }
        })
      }),
      20,
    )
  })
})

describe('two people in one text', () => {
  const ADDRESS = '9.1'

  // What stands in for nldd-text-editor: a text of its own, edited by its user
  // or by applyChanges.
  class Person {
    readonly doc = new Y.Doc()
    editor = ''
    private raw = ''

    constructor(clientID: number, start: Uint8Array) {
      this.doc.clientID = clientID
      Y.applyUpdate(this.doc, start)
      this.raw = rawText(this.doc, ADDRESS)
      this.editor = viewOf(this.raw)
      answerText(this.doc, ADDRESS).observe((event, transaction) => {
        const after = rawText(this.doc, ADDRESS)
        if (transaction.origin !== this) {
          this.editor = applyChanges(this.editor, changesForEditor(this.raw, after, event.delta))
        }
        this.raw = after
      })
    }

    type(edit: [number, number, string]): void {
      const { from, after } = edited(this.editor, edit)
      this.editor = after
      this.doc.transact(() => {
        typeInText(this.doc, ADDRESS, after, from + edit[2].length)
      }, this)
    }

    receive(from: Person): void {
      Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(this.doc)))
    }
  }

  it('each editor shows the view of its document after every step, and both end the same', () => {
    const step = fc.record({ who: fc.nat({ max: 1 }), edit: fc.option(place, { nil: null, freq: 3 }) })
    return holds(
      fc.property(stored, fc.array(step, { maxLength: 12 }), (raw, steps) => {
        const origin = new Y.Doc()
        origin.clientID = 1
        origin.getText(`t:${ADDRESS}`).insert(0, raw)
        const start = Y.encodeStateAsUpdate(origin)
        const people = [new Person(2, start), new Person(3, start)] as const
        const inStep = (): void => {
          for (const person of people) expect(person.editor).toBe(viewOf(rawText(person.doc, ADDRESS)))
        }
        for (const { who, edit } of steps) {
          const [person, other] = who === 0 ? people : [people[1], people[0]]
          if (edit === null) person.receive(other)
          else person.type(edit)
          inStep()
        }
        people[0].receive(people[1])
        people[1].receive(people[0])
        inStep()
        expect(people[0].editor).toBe(people[1].editor)
      }),
      10,
    )
  })
})
