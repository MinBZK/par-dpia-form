import type { NLDDTextEditor } from '@nldd/design-system/text-editor'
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

// What a host takes over from the form where several people work in the same
// answers at once. Each part is optional: what is left out, the form does.
export interface HostWrites {
  // Moves the text of an open question between the editor and the answer store,
  // in both directions, until the function it returns is called. The form still
  // sets the other attributes and gives the editor to the toolbar. The editor is
  // in the page, but possibly before its own first update: until then `value`
  // works and `applyChanges` does nothing. The same editor can come back for
  // another question once the first binding has ended.
  // The form itself still takes the answer out of the store when the user hides
  // the question or deletes its row, and the editor is bound at that moment. Such
  // a removal counts for everybody, and the text in the editor no longer does.
  bindText?: (editor: NLDDTextEditor, instanceId: string) => () => void
  // Fills in the answer of another question that refers to this one, if this one
  // still has none by the time it is written. One that was emptied counts as an
  // answer. Called while the question is on screen without an answer in the store,
  // in every open form, and again for each other value.
  prefill?: (instanceId: string, value: string) => void
}

export const HOST_WRITES_KEY: InjectionKey<HostWrites> = Symbol('hostWrites')
