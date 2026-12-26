import type { InjectionKey, Ref } from 'vue'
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

/**
 * Where the answers on screen stand:
 * - `saved`: the last save to the server went through, or nothing was changed
 *   yet. An edit of the last moment may still wait for its turn to be sent:
 *   that is not a state of its own, or the status would change at every pause
 *   in typing.
 * - `savedInBrowser`: all of them are in this browser's storage, and nowhere else
 * - `saving`: something is not stored yet and gets there by itself: a save was
 *   sent and is not answered, one that failed waits to be tried again, or an
 *   edit made meanwhile still has to follow
 * - `unsaved`: the last change is not stored and the user should know: storing
 *   keeps failing, or it waits for something only the user can do
 * - `readonly`: this user cannot change the answers
 */
export type SaveState = 'saved' | 'savedInBrowser' | 'saving' | 'unsaved' | 'readonly'

export interface SaveStatus {
  state: SaveState
  /** When the last change was stored, if this session stored one. */
  savedAt?: Date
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
  /** Whether the answers on screen are stored, for the status the form shows. */
  saveStatus?: Readonly<Ref<SaveStatus>>
}

export const PERSISTENCE_KEY = Symbol('persistence') as InjectionKey<PersistenceProvider>
