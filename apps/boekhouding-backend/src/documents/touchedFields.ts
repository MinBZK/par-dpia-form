import { isDeepStrictEqual } from 'node:util'
import { editFieldKey, instanceAddress, parseAnswerAddress, type DocChanges } from '@overheid-assessment/sync'
import { RENEWED } from '../utils/contentWrite.js'
import type { EditRecord } from '../utils/diffStates.js'
import { buildFieldUrn } from '../utils/fieldId.js'
import { isEmpty } from '../utils/versionHash.js'

/**
 * The field ids of everything a change of a document touched, as the version
 * history names them. An answer in a row counts for the row too: it can be the
 * first or the last thing the row holds.
 */
export function touchedFields(urn: string, changes: DocChanges): Set<string> {
  const keys = [...changes.instances]
  for (const taskId of changes.completed) keys.push(`completed.${taskId}`)
  for (const address of changes.answers) {
    keys.push(editFieldKey(address))
    const { group, index } = parseAnswerAddress(address)!
    if (group !== undefined) keys.push(instanceAddress(group, index))
  }
  return new Set(keys.map(key => buildFieldUrn(urn, key)))
}

const valueOf = (held: unknown): unknown =>
  typeof held === 'object' && held !== null && 'value' in held ? held.value : held

// Whether the document has to show this edit. It holds the value of an answer
// and not when it was edited. And two states with the same content can differ
// in an empty answer and in a first row that holds nothing (versionContent):
// a server without documents may have stored the other one since.
function isInDocument({ editType, fieldId, oldValue, newValue }: EditRecord): boolean {
  if (editType === RENEWED) return false
  if (editType === 'answer_change') {
    const [before, after] = [valueOf(oldValue), valueOf(newValue)]
    return !(isEmpty(before) && isEmpty(after)) && !isDeepStrictEqual(before, after)
  }
  const heldByRow = [oldValue, newValue].flatMap(row => Object.values(row ?? {}))
  return !fieldId.endsWith('&task_index=0') || heldByRow.some(held => !isEmpty(valueOf(held)))
}

/**
 * How many edits of a save name a field that its change of the document did
 * not touch. The rule is that there are none, which is what makes the change
 * of a document enough to know which fields to compare.
 */
export function countEditsOutside(urn: string, changes: DocChanges, edits: EditRecord[]): number {
  const touched = touchedFields(urn, changes)
  return edits.filter(edit => isInDocument(edit) && !touched.has(edit.fieldId)).length
}
