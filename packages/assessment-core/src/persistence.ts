import type { InjectionKey } from 'vue'
import type { AssessmentState, VersionStamp } from './models/assessmentState'
import type { FormType } from './models/dpia'

export type ExportFormat = 'pdf' | 'json' | 'markdown'

/** `stamp` is the version an export names, and is left out when none is known.
 *  `report` tells the user why, or what the file leaves out of the version. It
 *  is about the file, so it is for after the file was made. */
export interface PreparedExport {
  stamp?: VersionStamp
  report?: () => void
}

export interface PersistenceProvider {
  saveAppState(): void | Promise<void>
  loadAppState(namespace?: FormType): AssessmentState | null | Promise<AssessmentState | null>
  applyAppState(state: AssessmentState): void
  clearSavedState(namespace?: FormType): void | Promise<void>
  setupWatchers(): (() => void) | void
  /** Cancel any pending debounce and save immediately */
  flushSave?(): void | Promise<void>
  /** Restore UI-only state (e.g. currentRootTaskId) after task structure init. */
  restoreUiState?(): void
  /** Snapshot the current store state as the baseline for change tracking.
   *  Called after full initialization (apply + syncInstances) to avoid
   *  initialization-related diffs being treated as user changes. */
  snapshotBaseline?(): void
  /** Where versions are kept: the version that holds what the form shows now.
   *  Null when no file is to be written at all, because the form is no longer
   *  the one the export was asked for. */
  prepareExport?(format: ExportFormat): Promise<PreparedExport | null>
  /** True where a version history keeps what is removed. An answer that hides
   *  other questions then removes their answers. */
  removesHiddenAnswers?: boolean
}

export const PERSISTENCE_KEY = Symbol('persistence') as InjectionKey<PersistenceProvider>
