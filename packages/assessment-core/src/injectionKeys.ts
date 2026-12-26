import type { InjectionKey, Ref } from 'vue'
import type { AnswerValue } from './stores/answers'

// True when the current user may read but not answer: the inputs are inert, the
// text around them (including the term tooltips) stays interactive.
export const CONTENT_READONLY_KEY: InjectionKey<Ref<boolean>> = Symbol('contentReadonly')

// Level of the step title. A host page with an h1 of its own passes 2, and
// every heading below the step title counts on from this.
export const HEADING_LEVEL_KEY: InjectionKey<Ref<1 | 2>> = Symbol('headingLevel')

export interface PresentPerson {
  id: string
  name: string
}

// Live presence at a field: who else has the focus there, and where to report
// the reader's own focus. Only a host with a live connection provides it.
export interface FieldPresence {
  peopleAt: (instanceId: string) => PresentPerson[]
  fieldFocused: (instanceId: string) => void
  fieldBlurred: (instanceId: string) => void
}

export const FIELD_PRESENCE_KEY: InjectionKey<FieldPresence> = Symbol('fieldPresence')
// Stores an answer the user gives. Provided where such an answer also removes
// the answers it hides, the answer store takes it otherwise.
export const ANSWER_QUESTION_KEY: InjectionKey<(instanceId: string, value: AnswerValue) => void> = Symbol('answerQuestion')
