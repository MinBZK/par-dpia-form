import { MAX_INDEX_DIGITS, MAX_KEY_LENGTH } from '@overheid-assessment/sync'

const MAX_ROW_INDEX = 10 ** MAX_INDEX_DIGITS - 1

type Answers = Record<string, unknown>

interface ValidatedState {
  metadata: { completedTasks?: string[] }
  answers: Answers
  _prescanAnswers?: Answers
}

function rowsOf(answers: Answers): Record<string, unknown>[] {
  return Object.values(answers).filter(entry => Array.isArray(entry)).flat()
}

/**
 * The limits a shared document puts on a key and a row number, which the
 * output schema does not. They hold for every key and row of the state, the
 * pre-scan rows included, though a shared document keeps those as they are.
 * Takes a state that passed validateState. The message is for the client and
 * the log, so it never names the key or the number that was refused.
 */
export function stateLimitError(state: unknown): string | undefined {
  const { metadata, answers, _prescanAnswers = {} } = state as ValidatedState
  const rows = [...rowsOf(answers), ...rowsOf(_prescanAnswers)]

  const keys = [answers, _prescanAnswers, ...rows].flatMap(entry => Object.keys(entry))
  if ([...keys, ...metadata.completedTasks ?? []].some(key => key.length > MAX_KEY_LENGTH)) {
    return `Assessmentgegevens bevatten een sleutel van meer dan ${MAX_KEY_LENGTH} tekens.`
  }
  if (rows.some(row => (row._index as number) > MAX_ROW_INDEX)) {
    return `Assessmentgegevens bevatten een rijnummer hoger dan ${MAX_ROW_INDEX}.`
  }
  return undefined
}
