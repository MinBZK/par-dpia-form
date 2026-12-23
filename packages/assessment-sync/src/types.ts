export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export interface ImageValue {
  data: string
  title?: string
  description?: string
  source?: string
}

export type AnswerValue = string | string[] | null | ImageValue

/** Only `value` lives in the document. Every other property stays in the JSON state. */
export interface Answer {
  value: AnswerValue
  [property: string]: unknown
}

export interface IndexedGroupElement {
  _index: number
  [childKey: string]: unknown
}

export type GroupedAnswers = Record<string, Answer | IndexedGroupElement[]>

/** The `assessment-output.v2` format, as far as this package reads it. */
export interface AssessmentState {
  $schema?: string
  metadata: {
    urn: string
    completedTasks?: string[]
    [property: string]: unknown
  }
  answers: GroupedAnswers
  _prescanAnswers?: GroupedAnswers
  [property: string]: unknown
}

/** Whether a new answer for this task is edited per character. */
export type IsText = (taskId: string) => boolean

export type AnswerRead = { kind: 'text'; value: string } | { kind: 'value'; value: Json } | { kind: 'raw'; raw: Json }

/** Offsets are UTF-16 code units in the text before any of the changes. */
export interface TextChange {
  from: number
  to: number
  insert: string
}

export type DocProblemKind =
  | 'meta'
  | 'foreign-root'
  | 'list-content'
  | 'nested-type'
  | 'address'
  | 'entry'
  | 'value'
  | 'text-content'
  | 'answer-and-group'

export interface DocProblem {
  kind: DocProblemKind
  where: string
}

export interface DocChanges {
  /** Answer addresses whose entry or text changed. */
  answers: Set<string>
  /** Row markers (`P[i]`) that were set or deleted. */
  instances: Set<string>
  /** Task ids whose completion changed. */
  completed: Set<string>
  meta: Set<string>
  prescan: Set<string>
  /** Writes outside the layout. Empty for every change this package makes. */
  foreign: string[]
}
