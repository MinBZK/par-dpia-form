import type { AssessmentState } from '@overheid-assessment/sync'
import { normalForm } from '../../../../packages/assessment-sync/test/helpers/normalForm.js'
import { config } from '../../src/config.js'

/**
 * A saved state as it is stored. With the document in the lead that is what the
 * document gives back: without empty lists, and in a fixed order.
 */
export const storedForm = (state: unknown): unknown =>
  config.documentLeads ? normalForm(state as AssessmentState) : state
