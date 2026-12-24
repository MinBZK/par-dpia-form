import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { LAYOUT_VERSION, OUTPUT_SCHEMA_URL } from '@overheid-assessment/sync'
import { holds } from '../../../../packages/assessment-sync/test/helpers/property.js'
import { syncState } from '../../src/documents/documentCodec.js'
import { countEditsOutside, touchedFields } from '../../src/documents/touchedFields.js'
import { diffStates } from '../../src/utils/diffStates.js'
import { savedState } from '../helpers/savedState.js'

const URN = 'urn:nl:dpia:3.0'
const FIELD = `${URN}?=task_id=`
const AT = '2026-01-01T00:00:00.000Z'
const answer = (value: unknown, lastEditedAt = AT) => ({ value, lastEditedAt })
const stateOf = (answers: Record<string, unknown>, completedTasks: string[] = []) => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { urn: URN, createdAt: AT, completedTasks },
  answers,
})

/** What a save changes in the document that held the previous state, and its edits. */
function save(previous: unknown, next: unknown) {
  const created = syncState(undefined, previous)
  if (created.kind !== 'created') throw new Error(created.kind)
  const outcome = syncState({ generation: created.generation, layout: LAYOUT_VERSION, state: created.state }, next)
  if (!('changes' in outcome)) throw new Error(outcome.kind)
  return { changes: outcome.changes, edits: diffStates(previous, next, 'iemand') }
}

describe('touchedFields', () => {
  it('names what a save changed the way the version history does', () => {
    const { changes } = save(
      stateOf({ '1.1': answer('Een voorstel'), '2.1': [{ _index: 0, '2.1.1': answer('Telefoon') }], '3.1': answer('ja') }, ['1']),
      stateOf({
        '1.1': answer('Een beter voorstel'),
        '2.1': [{ _index: 0, '2.1.1': answer('E-mail') }, { _index: 2 }],
        '3.1': answer('ja'),
      }, ['2']),
    )
    expect([...touchedFields(URN, changes)].map(fieldId => fieldId.replace(FIELD, '')).sort()).toEqual([
      '1.1', '2.1&task_index=0', '2.1&task_index=2', '2.1.1&task_index=0', 'completed.1', 'completed.2',
    ])
  })
})

describe('countEditsOutside', () => {
  it('finds none, for any two states that follow each other', () =>
    holds(
      fc.property(savedState, savedState, (previous, next) => {
        const { changes, edits } = save(previous, next)
        expect(countEditsOutside(URN, changes, edits)).toBe(0)
      }),
      5,
    ))

  it('counts every edit of a field that was not touched, a row and a section too', () => {
    const { edits } = save(
      stateOf({ '1.1': answer('Een voorstel'), '2.1': [{ _index: 0 }], '6.1.1': [{ _index: 0 }, { _index: 1, '6.1': 0 }] }),
      stateOf({ '1.1': answer('Beter'), '2.1': [{ _index: 0 }, { _index: 1 }], '6.1.1': [{ _index: 0 }, { _index: 1, '6.1': 2 }] }, ['1']),
    )
    expect(edits.map(edit => edit.editType).sort()).toEqual(['answer_change', 'instance_added', 'instance_moved', 'section_complete'])
    const { changes: nothing } = save(stateOf({}), stateOf({}))
    expect(countEditsOutside(URN, nothing, edits)).toBe(4)
  })

  it.each([
    ['the time of an answer', { '1.1': answer('ja') }, { '1.1': answer('ja', '2026-03-03T00:00:00.000Z') }],
    ['an empty answer that was not there', {}, { '1.1': answer('') }],
    ['an empty list instead of an empty answer', { '1.1': answer(null) }, { '1.1': answer([]) }],
    ['a group without rows', { '2.1': [] }, {}],
    [
      'a first row that holds nothing',
      { '2.1': [{ _index: 0, '2.1.1': answer('') }, { _index: 1 }] },
      { '2.1': [{ _index: 1 }] },
    ],
  ])('does not count %s: the document need not show it', (_name, previous, next) => {
    const edits = diffStates(stateOf(previous), stateOf(next), 'iemand')
    expect(edits).toHaveLength(1)
    const { changes: nothing } = save(stateOf({}), stateOf({}))
    expect(countEditsOutside(URN, nothing, edits)).toBe(0)
  })

  it('does count a first row that held an answer or named its parent row', () => {
    const edits = diffStates(
      stateOf({
        '2.1': [{ _index: 0, '2.1.1': answer('E-mail') }, { _index: 1 }],
        '6.1.1': [{ _index: 0, '6.1': 3 }, { _index: 1 }],
      }),
      stateOf({ '2.1': [{ _index: 1 }], '6.1.1': [{ _index: 1 }] }),
      'iemand',
    )
    expect(edits.map(edit => edit.editType)).toEqual(['instance_removed', 'instance_removed'])
    const { changes: nothing } = save(stateOf({}), stateOf({}))
    expect(countEditsOutside(URN, nothing, edits)).toBe(2)
  })
})
