import * as fc from 'fast-check'
import type { AssessmentState } from '@overheid-assessment/sync'
import { state as anyState, text } from '../../../../packages/assessment-sync/test/helpers/arbitraries.js'
import { validateState } from '../../src/utils/validateState.js'

// Rows of a nested group, some of which name the parent row they belong to.
const nestedRows = fc.uniqueArray(
  fc.record({
    _index: fc.nat({ max: 5 }),
    '6.1': fc.nat({ max: 5 }),
    '6.1.1.1': text.map(value => ({ value, lastEditedAt: '2026-01-01T00:00:00.000Z' })),
  }, { requiredKeys: ['_index'] }),
  { selector: row => row._index, maxLength: 4 },
)

/** What a save can hold: a generated state as JSON, when the route accepts it. */
export const savedState: fc.Arbitrary<AssessmentState> = fc.tuple(anyState, nestedRows)
  .map(([state, rows]) => ({ ...state, answers: { ...state.answers, '6.1.1': rows } }))
  .map(state => JSON.parse(JSON.stringify(state)) as AssessmentState)
  .filter(state => validateState(state).valid)
