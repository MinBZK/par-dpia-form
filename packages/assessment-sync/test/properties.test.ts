import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { changesOf } from '../src/changes.js'
import { checkDoc, orphansOf } from '../src/check.js'
import { MalformedDocError } from '../src/errors.js'
import { answerText, heldAddresses, readAnswer, rootsOf } from '../src/layout.js'
import { diffText } from '../src/text.js'
import { applyStateToDoc, docFromState, stateFromDoc } from '../src/translate.js'
import type { AssessmentState, DocChanges } from '../src/types.js'
import { removeInstance } from '../src/write.js'
import { type Part, edit, isText, operation, part, sharedState, state } from './helpers/arbitraries.js'
import { flat, normalForm } from './helpers/normalForm.js'
import { run } from './helpers/operations.js'
import { holds, settingsFrom } from './helpers/property.js'
import { reloaded } from './helpers/replicas.js'
import { schemaErrors } from './helpers/schema.js'

const json = (item: unknown): string => JSON.stringify(item)

// Iterating a string gives code points: a surrogate on its own is half a pair.
const wholePairs = (text: string): boolean =>
  [...text].every((point) => point.length === 2 || point < '\uD800' || point > '\uDFFF')

const different = <T>(a: Set<T>, b: Set<T>): Set<T> =>
  new Set([...a].filter((item) => !b.has(item)).concat([...b].filter((item) => !a.has(item))))

function changesDuring(doc: Y.Doc, act: () => void): DocChanges[] {
  const seen: DocChanges[] = []
  const listener = (transaction: Y.Transaction): void => {
    seen.push(changesOf(transaction))
  }
  doc.on('afterTransaction', listener)
  act()
  doc.off('afterTransaction', listener)
  return seen
}

function put(doc: Y.Doc, piece: Part): void {
  const roots = rootsOf(doc)
  switch (piece.root) {
    case 'answers':
      roots.answers.set(piece.key, piece.entry)
      break
    case 'text':
      answerText(doc, piece.address).insert(0, piece.insert)
      break
    case 'instances':
      roots.instances.set(piece.key, piece.marker)
      break
    case 'meta':
      roots.meta.set('urn', piece.urn)
      break
    default:
      roots[piece.root].set(piece.key, piece.held)
  }
}

describe('the property helper', () => {
  it('uses one fixed seed unless asked otherwise', () => {
    expect(settingsFrom({})).toEqual({ seed: 20261223, numRuns: 100 })
    expect(settingsFrom({ SYNC_PROPERTY_SEED: '42', SYNC_PROPERTY_RUNS: '7' })).toEqual({ seed: 42, numRuns: 7 })
    expect(settingsFrom({ SYNC_PROPERTY_SEED: 'random' }, () => 5)).toEqual({ seed: 5, numRuns: 1000 })
    expect(() => settingsFrom({ SYNC_PROPERTY_SEED: 'soms' })).toThrow('SYNC_PROPERTY_SEED')
    expect(() => settingsFrom({ SYNC_PROPERTY_RUNS: '0' })).toThrow('SYNC_PROPERTY_RUNS')
  })

  it('rejects when a property fails, and names the seed to replay it with', async () => {
    const failing = fc.property(fc.nat(), (n) => {
      expect(n).toBeLessThan(3)
    })
    await expect(holds(failing, 1, { seed: 77, numRuns: 50 })).rejects.toThrow(/seed: 77/)
  })
})

describe('JSON to document and back', () => {
  it('the generator only makes states the schema accepts', () =>
    holds(
      fc.property(state, (given) => {
        expect(schemaErrors(given)).toBe('')
      }),
    ))

  it('a round trip gives the normal form of the state, text for text, and the schema accepts it', () =>
    holds(
      fc.property(state, isText, (given, rule) => {
        const doc = docFromState(given, { isText: rule })
        expect(checkDoc(doc)).toEqual([])
        const back = stateFromDoc(doc, { previous: given })
        expect(json(back)).toBe(json(normalForm(given)))
        expect(schemaErrors(back)).toBe('')
      }),
    ))

  it('the normal form is its own round trip', () =>
    holds(
      fc.property(state, isText, (given, rule) => {
        const normal = normalForm(given)
        expect(json(normalForm(normal))).toBe(json(normal))
        expect(json(stateFromDoc(docFromState(normal, { isText: rule }), { previous: normal }))).toBe(json(normal))
      }),
    ))

  it('a replica that received the document as an update reads the same state', () =>
    holds(
      fc.property(state, isText, (given, rule) => {
        const doc = docFromState(given, { isText: rule })
        const copy = reloaded(doc)
        expect(checkDoc(copy)).toEqual([])
        expect(json(stateFromDoc(copy, { previous: given }))).toBe(json(stateFromDoc(doc, { previous: given })))
        expect(json(stateFromDoc(copy))).toBe(json(stateFromDoc(doc)))
      }),
    ))

  it('the same state gives the same bytes', () =>
    holds(
      fc.property(state, isText, (given, rule) => {
        const encode = (from: AssessmentState): Uint8Array => {
          const doc = new Y.Doc()
          doc.clientID = 1
          applyStateToDoc(doc, from, { isText: rule })
          return Y.encodeStateAsUpdate(doc)
        }
        expect(encode(structuredClone(given))).toEqual(encode(given))
      }),
    ))
})

describe('applying a state onto a document', () => {
  it('reaches the state from any other state', () =>
    holds(
      fc.property(state, state, isText, isText, (from, to, ruleFrom, ruleTo) => {
        const doc = docFromState(from, { isText: ruleFrom })
        applyStateToDoc(doc, to, { isText: ruleTo })
        expect(checkDoc(doc)).toEqual([])
        expect(json(stateFromDoc(reloaded(doc), { previous: to }))).toBe(json(normalForm(to)))
      }),
    ))

  it('writes nothing the second time', () =>
    holds(
      fc.property(state, state, isText, (from, to, rule) => {
        const doc = docFromState(from, { isText: rule })
        applyStateToDoc(doc, to, { isText: rule })
        let updates = 0
        doc.on('update', () => updates++)
        expect(applyStateToDoc(doc, to, { isText: rule })).toBe(0)
        expect(applyStateToDoc(doc, normalForm(to), { isText: rule })).toBe(0)
        expect(updates).toBe(0)
      }),
    ))

  it('touches exactly the addresses that differ, in one transaction', () =>
    holds(
      fc.property(state, state, isText, (from, to, rule) => {
        const doc = docFromState(from, { isText: rule })
        const seen = changesDuring(doc, () => applyStateToDoc(doc, to, { isText: rule }))
        expect(seen).toHaveLength(1)
        const [changes] = seen as [DocChanges]

        const before = flat(from)
        const after = flat(to)
        const answers = new Set(
          [...before.answers.keys(), ...after.answers.keys()].filter(
            (address) => before.answers.get(address) !== after.answers.get(address),
          ),
        )
        expect([...changes.answers].sort()).toEqual([...answers].sort())
        expect([...changes.instances].sort()).toEqual([...different(before.instances, after.instances)].sort())
        expect([...changes.completed].sort()).toEqual([...different(before.completed, after.completed)].sort())
        expect(changes.meta.size).toBe(0)
        expect(changes.foreign).toEqual([])
      }),
    ))

  it('keeps a text a text, and never copies a value with content into a text', () =>
    holds(
      fc.property(state, state, isText, isText, (from, to, ruleFrom, ruleTo) => {
        const doc = docFromState(from, { isText: ruleFrom })
        const kinds = new Map([...heldAddresses(doc)].map((address) => [address, readAnswer(doc, address)]))
        applyStateToDoc(doc, to, { isText: ruleTo })
        for (const address of heldAddresses(doc)) {
          const was = kinds.get(address)
          const now = readAnswer(doc, address)
          if (was?.kind === 'text' && now?.kind === 'value') expect(typeof now.value).not.toBe('string')
          if (was?.kind === 'value' && now?.kind === 'text')
            expect(was.value === null || was.value === '' || now.value === '').toBe(true)
        }
      }),
    ))
})

describe('a document that someone else wrote in', () => {
  const URN = 'urn:nl:dpia:3.0'
  const STAMP = { lastEditedAt: '2027-01-01T00:00:00.000Z', lastEditedBy: 'de server' }
  const isAnswer = (item: unknown): item is Record<string, unknown> =>
    item !== null && typeof item === 'object' && !Array.isArray(item) && 'value' in item

  it('is refused, or reads as a state this package could have written, with the stamp on every answer', () =>
    holds(
      fc.property(sharedState, isText, fc.array(part, { maxLength: 8 }), (given, rule, parts) => {
        const source = docFromState(given, { isText: rule })
        for (const piece of parts) put(source, piece)
        const doc = reloaded(source)

        const problems = checkDoc(doc, URN)
        if (problems.length > 0) {
          let refusal: unknown
          try {
            stateFromDoc(doc, { urn: URN, stamp: () => STAMP })
          } catch (error) {
            refusal = error
          }
          expect(refusal).toBeInstanceOf(MalformedDocError)
          expect((refusal as MalformedDocError).problems).toEqual(problems)
          return
        }

        const read = stateFromDoc(doc, { urn: URN, stamp: () => STAMP })
        expect(read.metadata.urn).toBe(URN)
        for (const item of Object.values(read.answers)) {
          if (!Array.isArray(item)) {
            expect(item).toEqual({ value: item.value, ...STAMP })
            continue
          }
          for (const row of item) {
            for (const [child, held] of Object.entries(row)) {
              if (child !== '_index' && isAnswer(held)) expect(held).toEqual({ value: held.value, ...STAMP })
            }
          }
        }
        expect(json(normalForm(read))).toBe(json(read))
        expect(json(stateFromDoc(docFromState(read, { isText: rule }), { previous: read }))).toBe(json(read))
      }),
    ))
})

describe('text', () => {
  it('diffText describes the edit, keeps surrogate pairs whole and inserts no more than the new text', () =>
    holds(
      fc.property(edit, ([before, after]) => {
        const changes = diffText(before, after)
        let result = before
        for (const change of [...changes].reverse())
          result = result.slice(0, change.from) + change.insert + result.slice(change.to)
        expect(result).toBe(after)
        expect(changes.length === 0).toBe(before === after)
        let end = 0
        for (const change of changes) {
          expect(change.from).toBeGreaterThanOrEqual(end)
          expect(change.to).toBeGreaterThanOrEqual(change.from)
          expect(change.to > change.from || change.insert !== '').toBe(true)
          end = change.to
          for (const piece of [
            before.slice(0, change.from),
            before.slice(change.from, change.to),
            before.slice(change.to),
            change.insert,
          ]) {
            expect(wholePairs(piece)).toBe(true)
          }
        }
        expect(changes.reduce((sum, change) => sum + change.insert.length, 0)).toBeLessThanOrEqual(after.length)
      }),
      10,
    ))

  it('a text answer edited through a state survives encoding', () =>
    holds(
      fc.property(edit, ([before, after]) => {
        const holding = (text: string): AssessmentState => ({
          metadata: { urn: 'urn:nl:dpia:3.0' },
          answers: { '0.1': { value: text } },
        })
        const doc = docFromState(holding(before), { isText: () => true })
        applyStateToDoc(doc, holding(after), { isText: () => true })
        expect(readAnswer(reloaded(doc), '0.1')).toEqual({ kind: 'text', value: after })
      }),
      10,
    ))
})

describe('the writers on one replica', () => {
  it('leave no answer under a row without its marker, and a document that follows the layout', () =>
    holds(
      fc.property(sharedState, isText, fc.array(operation, { maxLength: 12 }), (given, rule, steps) => {
        const doc = docFromState(given, { isText: rule })
        for (const step of steps) {
          run(doc, step)
          expect(orphansOf(doc).filter((address) => address.includes('/'))).toEqual([])
        }
        expect(checkDoc(doc)).toEqual([])
      }),
    ))
})

describe('several replicas', () => {
  const steps = fc.array(operation, { maxLength: 8 })

  it('converge on one well-formed document, whatever the order in which updates arrive', () =>
    holds(
      fc.property(
        sharedState,
        isText,
        steps,
        steps,
        steps,
        fc.boolean(),
        (given, rule, stepsA, stepsB, stepsC, flip) => {
          const base = Y.encodeStateAsUpdate(docFromState(given, { isText: rule }))
          const replicas = [11, 22, 33].map((clientID) => {
            const doc = new Y.Doc()
            doc.clientID = clientID
            Y.applyUpdate(doc, base)
            const sent: Uint8Array[] = []
            doc.on('update', (update: Uint8Array, origin: unknown) => {
              if (origin !== 'remote') sent.push(update)
            })
            return { doc, sent }
          })
          const [a, b, c] = replicas as [(typeof replicas)[0], (typeof replicas)[0], (typeof replicas)[0]]
          for (const step of stepsA) run(a.doc, step)
          for (const step of stepsB) run(b.doc, step)
          for (const step of stepsC) run(c.doc, step)

          const deliver = (doc: Y.Doc, lists: Uint8Array[][]): void => {
            for (const list of lists) for (const update of list) Y.applyUpdate(doc, update, 'remote')
          }
          deliver(a.doc, flip ? [b.sent, c.sent] : [c.sent, b.sent])
          deliver(b.doc, flip ? [c.sent, a.sent] : [a.sent, c.sent])
          deliver(c.doc, [[...a.sent].reverse(), b.sent])
          const late = new Y.Doc()
          Y.applyUpdate(late, Y.mergeUpdates([...c.sent, ...b.sent, ...a.sent, base]))

          const states = [a.doc, b.doc, c.doc, late].map((doc) => {
            expect(checkDoc(doc)).toEqual([])
            return json(stateFromDoc(doc)) + json(orphansOf(doc))
          })
          expect(new Set(states).size).toBe(1)
        },
      ),
    ))

  it('lose no orphans: removing the rows they belong to leaves none', () =>
    holds(
      fc.property(sharedState, isText, steps, steps, (given, rule, stepsA, stepsB) => {
        const a = docFromState(given, { isText: rule })
        const b = reloaded(a)
        for (const step of stepsA) run(a, step)
        for (const step of stepsB) run(b, step)
        Y.applyUpdate(a, Y.encodeStateAsUpdate(b))

        const markers = rootsOf(a).instances
        for (const address of orphansOf(a)) {
          const [marker] = address.split('/') as [string]
          expect(markers.has(marker)).toBe(false)
          const [, group, at] = /^(.+)\[(\d+)\]$/.exec(marker) as unknown as [string, string, string]
          removeInstance(a, group, Number(at))
        }
        expect(orphansOf(a)).toEqual([])
        expect(checkDoc(a)).toEqual([])
      }),
    ))

  it('a mirror kept from changesOf alone stays equal to the document', () =>
    holds(
      fc.property(sharedState, isText, fc.array(operation, { maxLength: 12 }), steps, (given, rule, local, remote) => {
        const doc = docFromState(given, { isText: rule })
        const other = reloaded(doc)
        const mirror = new Map<string, string>()
        const copy = (address: string): void => {
          const read = readAnswer(doc, address)
          if (read === undefined) mirror.delete(address)
          else mirror.set(address, json(read))
        }
        for (const address of heldAddresses(doc)) copy(address)
        const rows = new Set(rootsOf(doc).instances.keys())

        doc.on('afterTransaction', (transaction: Y.Transaction) => {
          const changes = changesOf(transaction)
          expect(changes.foreign).toEqual([])
          for (const address of changes.answers) copy(address)
          for (const marker of changes.instances) {
            if (rootsOf(doc).instances.has(marker)) rows.add(marker)
            else rows.delete(marker)
          }
        })
        for (const step of local) run(doc, step)
        for (const step of remote) run(other, step)
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'remote')

        expect([...mirror.keys()].sort()).toEqual([...heldAddresses(doc)].sort())
        for (const [address, held] of mirror) expect(json(readAnswer(doc, address))).toBe(held)
        expect([...rows].sort()).toEqual([...rootsOf(doc).instances.keys()].sort())
      }),
    ))
})
