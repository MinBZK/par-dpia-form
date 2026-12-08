import { FormType, type TaskReference, type TaskTypeValue } from '../models/dpia'
import { useAnswerStore, type AnswerValue } from '../stores/answers'
import { useTaskStore, type FlatTask } from '../stores/tasks'
import { getPlainTextWithoutDefinitions } from '../utils/stripHtml'
import { parseInstanceId } from '../utils/instanceId'

// A reference declared on a source task points at a task in the DPIA, IAMA or
// AIIA form. The reference key therefore identifies the form the *target* task
// lives in: when DPIA is active we look at `references.DPIA`, when IAMA is
// active at `references.IAMA`, and so on. Pre-scan tasks are only ever sources,
// never targets, so PRE_SCAN has no reference key.
export const REFERENCE_KEY: Partial<Record<FormType, 'DPIA' | 'IAMA' | 'AIIA'>> = {
  [FormType.DPIA]: 'DPIA',
  [FormType.IAMA]: 'IAMA',
  [FormType.AIIA]: 'AIIA',
}

// Task types whose answer is text the user typed, as opposed to a picked option.
const TEXT_TYPES: TaskTypeValue[] = ['open_text', 'text_input']

// References can originate from any form (self-references within the active
// form, or cross-form references from another form such as pre-scan).
const ALL_NAMESPACES: FormType[] = [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA, FormType.AIIA]

// Prefill reference types deterministically populate the target answer.
const PREFILL_TYPES = ['pre-fill', 'one-to-one', 'one-to-many']
// Preview reference types only surface the source answer as read-only context.
const PREVIEW_TYPES = ['pre-view', 'many-to-many']
// A suggestion reference offers the source answer at the target field, where
// the user can take it over. Between forms this is the only type that does so.
const SUGGESTION_TYPE = 'suggestion'

// A reference is "self" when source and target live in the same form (used for
// in-form suggestions), and "cross" when the source lives in another form (used
// for prefill from pre-scan/DPIA↔IAMA and cross-form preview).
export type ReferenceScope = 'self' | 'cross'

export interface ReferenceMatch {
  sourceNamespace: FormType
  sourceTask: FlatTask
  reference: TaskReference
  scope: ReferenceScope
  answer: AnswerValue
}

export interface PreScanReference {
  taskId: string
  taskTitle: string
  answer: AnswerValue
  referenceType: string
  dpiaTaskId: string
  sourceNamespace: FormType
}

export interface ReferenceSuggestion {
  // The form the source answer was given in, and whether that is another form.
  sourceNamespace: FormType
  scope: ReferenceScope
  sourceTaskId: string
  sourceTaskTitle: string
  //bericht om toe te voegen aan de suggestie/inspiratie (let op x)
  message?: string
  // Whether the user typed the source answer (text field) or picked it.
  sourceIsText: boolean
  answer: AnswerValue
}

//nieuwe class "inspiration"; dit werkt als 'ter inspiratie' voor AIIA.
export interface ReferenceInspiration {
  sourceNamespace: FormType
  scope: ReferenceScope
  referenceSourceTaskId: string
  sourceTaskId: string
  sourceTaskTitle: string
  sourceInstanceId: string
  //volgnummer, dit is nodig voor bijv risicos en maatregelen waar er meerdere instances zijn
  sourceInstanceIndex?: number
  message?: string
  answer: AnswerValue
}

export function useReferences() {
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()

  const getRootTaskId = (taskId: string): string => taskId.split('.')[0]

  // Scan every namespace for tasks whose references point at `targetId` (or, when
  // matchBySection is set, at any task in the same section as `targetId`) within
  // the active form. Returns one match per matching reference, annotated with the
  // source answer and whether it is a self- or cross-form reference.
  const findReferences = (
    targetId: string,
    options: { matchBySection?: boolean } = {},
  ): ReferenceMatch[] => {
    const targetForm = taskStore.activeNamespace
    const key = REFERENCE_KEY[targetForm]
    if (!key || !targetId) return []
    const { matchBySection = false } = options
    const sectionId = getRootTaskId(targetId)
    const results: ReferenceMatch[] = []
    for (const sourceNamespace of ALL_NAMESPACES) {
      const scope: ReferenceScope = sourceNamespace === targetForm ? 'self' : 'cross'
      const tasks = Object.values(taskStore.getTasksFromNamespace(sourceNamespace))
      for (const sourceTask of tasks) {
        const refs = sourceTask.references?.[key]
        if (!Array.isArray(refs)) continue
        const matching = refs.filter((ref) =>
          matchBySection ? getRootTaskId(ref.id) === sectionId : ref.id === targetId,
        )
        if (matching.length === 0) continue
        const instanceIds = taskStore.getInstanceIdsForTaskFromNamespace(
          sourceNamespace,
          sourceTask.id,
        )
        if (instanceIds.length === 0) continue
        const answer = answerStore.getAnswerFromNamespace(sourceNamespace, instanceIds[0])
        if (answer === null || answer === undefined) continue
        for (const reference of matching) {
          results.push({ sourceNamespace, sourceTask, reference, scope, answer })
        }
      }
    }
    return results
  }

  // Deterministic prefill value for a task: the first prefill-type reference's
  // answer, with string booleans converted to real booleans. Returns null when
  // no prefill reference applies.
  const getPrefillValueForTask = (task: FlatTask): AnswerValue | boolean => {
    for (const { reference, answer } of findReferences(task.id)) {
      if (!PREFILL_TYPES.includes(reference.type)) continue
      if (answer === 'true') return true
      if (answer === 'false') return false
      return answer
    }
    return null
  }

  // Suggestions for this task, deduplicated per source task: within the form
  // every non-prefill reference, from another form only suggestion references
  // (a pre-view from another form stays read-only context in the section
  // preview). Prefill references are excluded because they are applied
  // automatically rather than offered as a suggestion.
  const getSuggestionsForTask = (task: FlatTask): ReferenceSuggestion[] => {
    const seen = new Set<string>()
    const suggestions: ReferenceSuggestion[] = []
    for (const { sourceNamespace, sourceTask, reference, scope, answer } of findReferences(task.id)) {
      if (PREFILL_TYPES.includes(reference.type)) continue
      // inspiratie is read-only
      if (reference.type === 'inspiration') continue
      if (scope === 'cross' && reference.type !== SUGGESTION_TYPE) continue
      // Two forms can use the same question number.
      const key = `${sourceNamespace}:${sourceTask.id}`
      if (seen.has(key)) continue
      seen.add(key)
      suggestions.push({
        sourceNamespace,
        scope,
        sourceTaskId: sourceTask.id,
        // Another form's title can carry definition markup of its own glossary.
        sourceTaskTitle:
          scope === 'cross' ? getPlainTextWithoutDefinitions(sourceTask.task) : sourceTask.task,
        message: reference.message,  //voegt message toe aan de titel
        sourceIsText: sourceTask.type.some((type) => TEXT_TYPES.includes(type)),
        answer,
      })
    }
    return suggestions
  }

  // zoals suggestions, maar dan ook met onderliggende taken + meerdere instanties
  const getInspirationsForTask = (target: FlatTask): ReferenceInspiration[] => {
    const key = REFERENCE_KEY[taskStore.activeNamespace]
    if (!key) return []

    const results: ReferenceInspiration[] = []
    const seen = new Set<string>()
    for (const sourceNamespace of ALL_NAMESPACES) {
      const tasks = taskStore.getTasksFromNamespace(sourceNamespace)
      for (const sourceTask of Object.values(tasks)) {
        const refs = sourceTask.references?.[key]
        const reference = refs?.find(
          (item) => item.id === target.id && item.type === 'inspiration',
        )
        if (!reference) continue

        // Doorloop de bron en alle onderliggende taken, niet alleen directe kinderen.
        const descendants = [sourceTask]
        for (let index = 0; index < descendants.length; index += 1) {
          const current = descendants[index]
          for (const childId of current.childrenIds) {
            const child = tasks[childId]
            if (child) descendants.push(child)
          }
        }

        for (const answerTask of descendants) {
          for (const sourceInstanceId of taskStore.getInstanceIdsForTaskFromNamespace(
            sourceNamespace,
            answerTask.id,
          )) {
            const answer = answerStore.getAnswerFromNamespace(sourceNamespace, sourceInstanceId)
            if (
              answer === null
              || (typeof answer === 'string' && answer.trim() === '')
              || (Array.isArray(answer) && answer.length === 0)
            ) continue

            //wil geen dubbele antwoorden in dezelfde verwijzing (te veel clutter)
            const uniqueKey = `${sourceNamespace}:${sourceTask.id}:${sourceInstanceId}`
            if (seen.has(uniqueKey)) continue
            seen.add(uniqueKey)

            results.push({
              sourceNamespace,
              scope: sourceNamespace === taskStore.activeNamespace ? 'self' : 'cross',
              referenceSourceTaskId: sourceTask.id,
              sourceTaskId: answerTask.id,
              sourceTaskTitle: getPlainTextWithoutDefinitions(answerTask.task),
              sourceInstanceId,
              sourceInstanceIndex: parseInstanceId(sourceInstanceId).index,
              message: reference.message,
              answer,
            })
          }
        }
      }
    }

    return results
  }

  // Cross-form preview data for a whole section: preview-type references coming
  // from another form (pre-scan answers inside the DPIA, DPIA or IAMA answers
  // inside the AIIA, and so on).
  const getPreviewDataForSection = (sectionTaskId: string): PreScanReference[] => {
    return findReferences(sectionTaskId, { matchBySection: true })
      .filter(({ scope, reference }) => scope === 'cross' && PREVIEW_TYPES.includes(reference.type))
      .map(({ sourceNamespace, sourceTask, reference, answer }) => ({
        taskId: sourceTask.id,
        taskTitle: getPlainTextWithoutDefinitions(sourceTask.task),
        answer,
        referenceType: reference.type,
        dpiaTaskId: reference.id,
        sourceNamespace,
      }))
  }

  return {
    getRootTaskId,
    findReferences,
    getPrefillValueForTask,
    getSuggestionsForTask,
    getInspirationsForTask,
    getPreviewDataForSection,
  }
}
