import { editFieldKey, type AnswerRead, type Unplaced } from '@overheid-assessment/sync'
import {
  getPlainTextWithoutDefinitions,
  isImageValue,
  parseInstanceId,
  useAnswerStore,
  useTaskStore,
  type FormType,
} from '@overheid-assessment/core'
import type { LeftAnswer } from './leftAnswers'

/**
 * What a person typed or chose and that is not in the document. With `unsent`
 * it is on its way, or there was no answer. With `deleted` the whole assessment is gone.
 */
export type LeftOut = Omit<Unplaced, 'reason'> & { reason: Unplaced['reason'] | 'unsent' | 'deleted' }

const NOT_TAKEN = 'De server kon dit niet opslaan.'
export const WHY = {
  unsent: 'Dit is nog niet bij de server aangekomen.',
  changed: 'Iemand anders heeft dit intussen ook gewijzigd. Die wijziging is blijven staan.',
  hidden: 'Een ander antwoord verbergt deze vraag nu.',
  gone: 'De rij of het antwoord waar dit bij hoorde, is intussen verwijderd.',
  forbidden: 'Je mocht dit assessment toen niet wijzigen.',
  deleted: 'Het assessment is verwijderd.',
  'not-kept': 'Je browser had geen ruimte om je antwoord te bewaren. We weten alleen nog bij welke vraag het hoorde.',
  'too-large': 'Dit antwoord is te groot om op te slaan.',
} satisfies Partial<Record<LeftOut['reason'], string>>

const IMAGE = 'Een afbeelding'
const ROW_REMOVED = 'Je had deze rij verwijderd.'
const TICKED = 'Je had deze stap als afgerond gemarkeerd.'
const UNTICKED = 'Je had de markering als afgerond weggehaald.'
const EMPTIED = 'Je had dit antwoord leeggemaakt.'
const IMAGE_GOES = 'Voeg je afbeelding zo nodig opnieuw toe.'

/** Puts what has no place in the document in words, with the questions of the form that is open. */
export function createDescriber(form: FormType, assessment: { id: string; name: string }) {
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()
  /** The number on screen of every row, also of one that went since. */
  const rowNumbers = new Map<string, number>()

  /** Rows may go after this. What was in them can come on the list later. */
  function noteRows(): void {
    const idsOf = new Map<string, string[]>()
    for (const { id, taskId } of Object.values(taskStore.taskInstances[form])) idsOf.set(taskId, [...(idsOf.get(taskId) ?? []), id])
    for (const ids of idsOf.values()) ids.forEach((id, at) => (ids.length > 1 ? rowNumbers.set(id, at + 1) : rowNumbers.delete(id)))
  }

  function questionOf(key: string): string {
    const { taskId } = parseInstanceId(key)
    const task = taskStore.flatTasks[form][taskId]
    if (task === undefined) return `Vraag ${taskId}`
    const text = getPlainTextWithoutDefinitions(task.task).trim()
    const question = task.is_official_id ? `${taskId}. ${text}` : text
    if (key in taskStore.taskInstances[form]) noteRows()
    return rowNumbers.has(key) ? `${question} (rij ${rowNumbers.get(key)})` : question
  }

  function wordsFor(taskId: string, value: unknown): string {
    if (Array.isArray(value)) return value.map((each) => wordsFor(taskId, each)).join('\n')
    if (isImageValue(value)) return IMAGE
    const option = taskStore.flatTasks[form][taskId]?.options?.find((each) => String(each.value) === String(value))
    return option?.label ? getPlainTextWithoutDefinitions(option.label) : String(value)
  }

  const inWords = (key: string, held: AnswerRead | null): string | null =>
    held === null || held.kind === 'raw' || held.value === null ? null : wordsFor(parseInstanceId(key).taskId, held.value) || null

  /** What the form has now at the place of something on the list. Null without a question, and when it is the same. */
  function storedNow({ address, mine }: LeftAnswer): string | null {
    if (address === null) return null
    const key = editFieldKey(address)
    if (!(key in taskStore.taskInstances[form]) || taskStore.flatTasks[form][parseInstanceId(key).taskId].childrenIds?.length) return null
    const value = answerStore.answers[form][key]?.value ?? null
    const stored = inWords(key, { kind: 'value', value: value as never }) ?? 'Nog niet ingevuld'
    return stored === mine ? null : stored
  }

  /** Nothing for a row that was added, for one that was never stored, or for the row that another one is in: the form does that by itself. */
  function describe(item: LeftOut): LeftAnswer[] {
    const { id, entry, reason, by } = item
    if (entry.kind === 'row' && (entry.mine || entry.base === null)) return []
    if (entry.kind === 'answer' && entry.mine?.kind === 'raw') return []
    const key = editFieldKey(entry.address)
    const { id: assessmentId, name: assessmentName } = assessment
    const described = { id, assessmentId, assessmentName, address: entry.address, question: questionOf(key) }
    // An answer that somebody else took away, with its row or not.
    const isGone = reason === 'changed' && entry.kind === 'answer' && item.stored === null
    const because = (WHY as Partial<Record<LeftOut['reason'], string>>)[isGone ? 'gone' : reason] ?? NOT_TAKEN
    const why = by === undefined ? because : `${because} Dat is het antwoord op: ${questionOf(by)}`
    if (entry.kind === 'left') return [{ ...described, why, mine: null, stored: null }]
    if (entry.kind !== 'answer') {
      const did = entry.kind === 'row' ? ROW_REMOVED : entry.mine ? TICKED : UNTICKED
      return [{ ...described, address: null, why: `${did} ${why}`, mine: null, stored: null }]
    }
    // Nobody misses that, and on the list there is nothing to see.
    const isBlank = entry.mine !== null && 'value' in entry.mine && typeof entry.mine.value === 'string' && /^\s+$/.test(entry.mine.value)
    if (isBlank) return []
    const image = entry.mine?.kind === 'value' && isImageValue(entry.mine.value) ? entry.mine.value : null
    const mine = image ? [image.title, image.description, image.source].filter(Boolean).join('\n') || null : inWords(key, entry.mine)
    const note = image ? ` ${IMAGE_GOES}` : ''
    const left = { ...described, why: mine === null && !image ? `${EMPTIED} ${why}` : why + note, mine, stored: null }
    return [{ ...left, stored: storedNow(left) }]
  }

  return { describe, storedNow, noteRows }
}
