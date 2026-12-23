export {
  ANSWER_KEY_PATTERN,
  MAX_INDEX_DIGITS,
  MAX_KEY_LENGTH,
  TASK_ID_PATTERN,
  answerAddress,
  editFieldKey,
  instanceAddress,
  parseAnswerAddress,
  parseInstanceAddress,
  taskIdOf,
} from './address.js'
export type { ParsedAnswerAddress, Row } from './address.js'
export { InvalidAddressError, InvalidStateError, MalformedDocError } from './errors.js'
export { diffText } from './text.js'
export type {
  Answer,
  AnswerRead,
  AnswerValue,
  AssessmentState,
  DocChanges,
  DocProblem,
  DocProblemKind,
  GroupedAnswers,
  ImageValue,
  IndexedGroupElement,
  IsText,
  Json,
  TextChange,
} from './types.js'
