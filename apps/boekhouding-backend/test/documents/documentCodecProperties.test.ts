import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { LAYOUT_VERSION, stateFromDoc, type AssessmentState } from '@overheid-assessment/sync'
import { normalForm } from '../../../../packages/assessment-sync/test/helpers/normalForm.js'
import { holds } from '../../../../packages/assessment-sync/test/helpers/property.js'
import { syncState, type StoredDocument } from '../../src/documents/documentCodec.js'
import { inFirstRows } from '../../src/documents/firstRows.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { savedState } from '../helpers/savedState.js'

const URNS = ['urn:nl:dpia:3.0', 'urn:nl:dpia:4.0', 'urn:nl:iama:1.0']
const saves = fc.array(
  fc.tuple(savedState, fc.constantFrom(...URNS))
    .map(([state, urn]) => ({ ...state, metadata: { ...state.metadata, urn } })),
  { minLength: 1, maxLength: 6 },
)

/** Every save by another server: each one starts from the stored bytes. */
function store(states: AssessmentState[]): StoredDocument[] {
  const held: StoredDocument[] = []
  for (const state of states) {
    const outcome = syncState(held.at(-1), state)
    if (outcome.kind === 'skipped') throw new Error(outcome.error)
    held.push({ generation: outcome.generation, layout: LAYOUT_VERSION, state: outcome.state })
  }
  return held
}

const questionnaireOf = (state: AssessmentState) => String(state.metadata.urn).split(':')[2]

function open(stored: StoredDocument): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, stored.state)
  return doc
}

describe('the stored document', () => {
  it('holds the content of the state that was saved last, whatever was saved before', () =>
    holds(
      fc.property(saves, (states) => {
        store(states).forEach((stored, n) => {
          const state = states[n]
          const read = stateFromDoc(open(stored))
          expect(versionHash(read)).toBe(versionHash(state))
          expect(stateFromDoc(open(stored), { previous: inFirstRows(state) as AssessmentState })).toEqual(normalForm(inFirstRows(state) as AssessmentState))
        })
      }),
    ))

  it('is written under its generation alone, and waits for nothing', () =>
    holds(
      fc.property(saves, (states) => {
        for (const stored of store(states)) {
          const { store: structs } = open(stored)
          expect([...structs.clients.keys()]).toEqual([stored.generation])
          expect([structs.pendingStructs, structs.pendingDs]).toEqual([null, null])
        }
      }),
    ))

  it('is built anew for another questionnaire and for nothing else, not for another version of it', () =>
    holds(
      fc.property(saves, (states) => {
        let expected = 1
        store(states).forEach((stored, n) => {
          if (n > 0 && questionnaireOf(states[n]) !== questionnaireOf(states[n - 1])) expected++
          expect(stored.generation).toBe(expected)
        })
      }),
    ))

  it('is not touched by a save of the state it holds', () =>
    holds(
      fc.property(saves, (states) => {
        const [last] = store(states).slice(-1)
        const outcome = syncState(last, states.at(-1))
        expect(outcome).toMatchObject({ kind: 'unchanged', generation: last.generation, state: last.state })
      }),
    ))
})
