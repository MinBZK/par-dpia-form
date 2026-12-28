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
export type { ShowChanges, TextBinding } from './binding.js'
export { changesOf } from './changes.js'
export { checkDoc, orphansOf } from './check.js'
export { DocumentClient } from './client.js'
export type { ClientHost, ClientOptions, ClientStatus, SetAside } from './client.js'
export type { Held, KeptEntry, RowContent, Standing } from './entries.js'
export { InvalidAddressError, InvalidStateError, MalformedDocError } from './errors.js'
export { LAYOUT_VERSION, answerText, rawText, readAnswer } from './layout.js'
export type {
  Clock,
  ExchangeAnswer,
  ExchangeRequest,
  KeptStorage,
  OpenedDocument,
  Refusal,
  Reply,
  Road,
  RoadEvent,
  RoadMessage,
  StopReason,
  StoredChange,
  Transport,
} from './protocol.js'
export type { Unplaced } from './putBack.js'
export { rebaseText } from './rebase.js'
export { diffText } from './text.js'
export { OUTPUT_SCHEMA_URL, applyStateToDoc, docFromState, stateFromDoc } from './translate.js'
export type { ReadOptions, TranslateOptions } from './translate.js'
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
export { changesForEditor, viewOf } from './view.js'
export type { TextDelta } from './view.js'
export { addInstance, removeAnswer, removeInstance, setCompleted, setText, setValue, typeInText } from './write.js'
