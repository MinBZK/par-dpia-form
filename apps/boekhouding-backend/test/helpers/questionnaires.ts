import { onTestFinished } from 'vitest'
import { ASSESSMENT_TYPE_URNS, type AssessmentType } from '../../src/utils/normalizeCreateState.js'

/** For the rest of this test, the server has this version of the questionnaire. */
export function serverHas(urn: string): void {
  const urns = ASSESSMENT_TYPE_URNS as Record<string, string>
  const type = urn.split(':')[2] as AssessmentType
  const before = urns[type]
  urns[type] = urn
  onTestFinished(() => { urns[type] = before })
}
