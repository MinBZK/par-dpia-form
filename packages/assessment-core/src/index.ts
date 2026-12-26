// Styles
import './assets/base.css'

// Models
export { FormType, DPIA } from './models/dpia'
export { OUTPUT_SCHEMA_URL } from './models/assessmentState'
export type { AssessmentState, IndexedGroupElement, GroupedAnswerValue, GroupedAnswers, VersionStamp } from './models/assessmentState'
export { ViewState } from './models/navigation'
export type { NavigationFunctions } from './models/navigation'

// Stores
export { useTaskStore, taskIsOfTaskType, buildInstanceId, parseInstanceId } from './stores/tasks'
export type { FlatTask, TaskInstance, TaskStoreType } from './stores/tasks'
export { useAnswerStore, isImageValue } from './stores/answers'
export type { Answer, AnswerStoreType, ImageValue, AnswerValue } from './stores/answers'
export { useSchemaStore } from './stores/schemas'
export { useCalculationStore } from './stores/calculations'
export type { CalculationStoreType } from './stores/calculations'

// Composables
export { useTaskDependencies } from './composables/useTaskDependencies'
export { STEP_HEADING_ID, useTaskNavigation } from './composables/useTaskNavigation'
export { usePreScanReferences } from './composables/usePreScanReferences'
export type { PreScanReference } from './composables/usePreScanReferences'
export { useReferences } from './composables/useReferences'
export { useNotification } from './composables/useNotification'
export type { ReferenceSuggestion, ReferenceMatch, ReferenceScope } from './composables/useReferences'

// Persistence
export { PERSISTENCE_KEY } from './persistence'
export type { ExportFormat, PersistenceProvider, PreparedExport, SaveState, SaveStatus } from './persistence'
export { FIELD_PRESENCE_KEY, HOST_WRITES_KEY } from './injectionKeys'
export type { FieldPresence, HostWrites, PresentPerson } from './injectionKeys'

// Utils
export { migrateOptionValueAnswers, migrateStateV1toV2 } from './utils/stateMigration'
export { parseAndValidateImport, detectImportType } from './utils/importDetect'
export { importFromPdf } from './utils/pdfImport'
export { applyStateToStores, rebuildRepeatableInstances } from './utils/applyState'
export { exportToJson, buildOutputData } from './utils/jsonExport'
export { exportToMarkdown } from './utils/markdownExport'
export { exportToPdf } from './utils/pdfExport'
export { generateFilename } from './utils/fileName'
export { createConclusionTask, renderInstanceLabel } from './utils/taskUtils'
export { getPlainTextWithoutDefinitions } from './utils/stripHtml'
export { hasInstanceMapping, shouldShowTask, shownWith } from './utils/dependency'
export { hasValue } from './utils/impactedAnswers'
export { groupAnswers, flattenGroupedAnswers } from './utils/groupedAnswers'
export { buildFieldUrn, parseFieldUrn } from './utils/fieldUrn'
export { sanitizeAnswers } from './utils/sanitizeState'

// Components
export { default as Form } from './components/Form.vue'
export { default as SaveStatusIndicator } from './components/SaveStatusIndicator.vue'
export { default as AppBanner } from './components/AppBanner.vue'
export { default as ThemeMenuItems } from './components/ThemeMenuItems.vue'
export { useTheme } from './composables/useTheme'
export { default as ProgressTracker } from './components/ProgressTracker.vue'
export { default as FileUploadPage } from './components/FileUploadPage.vue'
export { default as LiveResults } from './components/LiveResults.vue'
export { default as Results } from './components/Results.vue'
export { default as AssessmentCard } from './components/AssessmentCard.vue'
export { default as PreScanPreview } from './components/PreScanPreview.vue'
export { default as TaskSection } from './components/task/TaskSection.vue'
export { default as TaskGroup } from './components/task/TaskGroup.vue'
export { default as TaskItem } from './components/task/TaskItem.vue'
export { default as FormField } from './components/task/FormField.vue'
export { default as ImageField } from './components/task/ImageField.vue'
export { default as ReferenceSuggestions } from './components/ReferenceSuggestions.vue'
export { default as ActionPointsOverview } from './components/ActionPointsOverview.vue'
export { default as ExportPdfInfo } from './components/ExportPdfInfo.vue'
export { default as ExportMenu } from './components/ExportMenu.vue'

// Image utils
export { resizeImageToDataUri } from './utils/imageResize'
export { focusWhenReady } from './utils/focus'
export type { ImageResizeOptions } from './utils/imageResize'

// Markdown
export { markdownToPdfContent } from './utils/markdown'

// Security
export { installTrustedTypesPolicy } from './security/trustedTypes'
