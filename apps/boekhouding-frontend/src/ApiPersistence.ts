import { computed, nextTick, reactive, ref, watch, watchSyncEffect } from 'vue'
import {
  useAnswerStore,
  useTaskStore,
  useSchemaStore,
  useTaskDependencies,
  FormType,
  OUTPUT_SCHEMA_URL,
  type PersistenceProvider,
  type SaveState,
  type SaveStatus,
  type AssessmentState,
  migrateStateV1toV2,
  getPlainTextWithoutDefinitions,
  applyStateToStores,
  groupAnswers,
  flattenGroupedAnswers,
  parseInstanceId,
  buildInstanceId,
  hasInstanceMapping,
  getMappedGroupId,
  getParentGroupId,
  hasValue,
  rebuildNestedInstances,
  rowsOfState,
  type FlatTask,
  shownWith,
  type Answer,
  type GroupedAnswerValue,
  type RowsByTask,
  type VersionStamp,
} from '@overheid-assessment/core'
import { assessments, ApiError, SessionExpiredError, type ClosedVersion } from './api'
import { useAuth } from './composables/useAuth'
import { computeFieldDiff } from './utils/fieldDiff'
import { escapeHtml, stripHtml } from './utils/html'
import { PENDING_STORAGE_PREFIX, UI_STORAGE_PREFIX } from './storageKeys'
import type { ConflictField } from './components/ConflictResolutionDialog.vue'

const DEBOUNCE_MS = 500
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000]
const ROW_PREFIX = 'row.'
// Only an uploaded picture gets this long, and the storage of a tab has no room for two.
const LARGE_ANSWER_CHARS = 100_000

// base is what the server held for the field, as far as this tab knew.
interface PendingChange {
  key: string
  value: unknown
  base: unknown
}
// As the session keeps it: a large answer may have been kept without its base.
type KeptEdit = Omit<PendingChange, 'base'> & { base?: unknown }
type Answers = Record<string, Answer>
interface KeptEdits {
  entries: [string, KeptEdit][]
  // The answers that this user saw because of these edits, for startMerge.
  behind?: Answers
}

// The edits that the session kept, or null when they are not this person's or not
// readable to the last one. Kept edits are sent as this user's own, and a list
// that is put back in part leaves edits in the form that nothing sends.
function readKeptEdits(raw: string, userId: string | undefined): KeptEdits | null {
  try {
    const stored = JSON.parse(raw)
    if (!userId || stored.userId !== userId) return null
    const readable = stored.entries.every((entry: unknown) =>
      Array.isArray(entry) && typeof entry[0] === 'string' && entry[1]?.key === entry[0] && 'value' in entry[1])
    return readable ? stored : null
  } catch {
    return null
  }
}

// A colleague who keeps saving could hold an export up for as long as they type.
const EXPORT_ROUNDS = 3

// The version an export names, or why it names none: this tab holds work the
// server does not have, the server did not answer or answered with an error, a
// change of a colleague is not in the form, or not all of it shows before a
// reload, or no version holds what the file will hold.
export type ExportVersion =
  | { stamp: VersionStamp }
  | { reason: 'unsaved' | 'unanswered' | 'failed' | 'behind' | 'reload' | 'none' }

export interface ConflictState {
  active: boolean
  fields: ConflictField[]
  resolve: (resolutions: Map<string, 'mine' | 'theirs'>) => void
}

// The stores are shared by every editor in the tab. The editor that loaded last
// owns them, and an editor that is not the owner must not save: the stores then
// hold another assessment's answers, and its own version number still passes.
const storeOwners = new WeakMap<object, string>()

export function createApiPersistence(assessmentId: string, namespace?: FormType) {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()
  const { syncInstances } = useTaskDependencies()
  const { user, sessionExpired } = useAuth()
  const keptEditsKey = PENDING_STORAGE_PREFIX + assessmentId
  const claimStores = () => storeOwners.set(answerStore, assessmentId)
  const ownsStores = () => (storeOwners.get(answerStore) ?? assessmentId) === assessmentId

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  // Whether the debounce still has to run. debounceTimer cannot tell: it keeps
  // its handle afterwards, and flushSave leans on that.
  let debounceWaits = false
  // A poll cancelled a debounce that still had to run, and no resume has given
  // that save back yet.
  const pollHoldsSave = ref(false)
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let failedSaves = 0
  // Surfaced to the editor: saveFailing only after a retry has also failed, so a
  // single blip stays invisible; hasUnsavedChanges drives the unload guard.
  const saveFailing = ref(false)
  const hasUnsavedChanges = ref(false)
  // A save is out, from its first request to the end of its turn: that takes
  // in the fetch and the merge that a conflict may add to it.
  const saveUnderWay = ref(false)
  const lastSavedAt = ref<Date>()
  const knownVersion = ref<number | undefined>()
  const knownUpdatedAt = ref<string | undefined>()

  // Requests in flight are not cancelled on teardown. Their continuations run
  // against whatever the stores hold by then, which is the next assessment.
  let disposed = false

  // Concurrency guards for collaboration sync
  let saveInProgress = false
  let saveQueued = false
  // A resume with no save to give back found a request under way.
  let resumeQueued = false
  // A choice in the conflict dialog waits behind a request, and nothing has
  // left since.
  let choiceWaits = false
  let applyingDeferred = false
  let saveComplete: Promise<void> = Promise.resolve()

  let lastSavedState: AssessmentState | null = null
  // The revision at which this tab and the server last held the same, and what
  // made that so. Every change of the content raises it, also one that is no
  // difference here.
  let inStep: { by: 'load' | 'save'; revision: number | undefined } | null = null
  const pendingChanges = new Map<string, PendingChange>()
  // The session holds edits that are not settled here: unread because the answers
  // did not load, or with a question open because a colleague changed their field.
  // Until that ends the list is not replaced or removed.
  let keptEditsWait: 'unread' | 'question' | null = null
  let instancesDirty = false
  let pinnedNamespace: FormType | null = namespace ?? null

  let resolveCallback: ((resolutions: Map<string, 'mine' | 'theirs'>) => void) | null = null

  const conflictState = reactive<ConflictState>({
    active: false,
    fields: [],
    resolve(resolutions: Map<string, 'mine' | 'theirs'>) {
      resolveCallback?.(resolutions)
    },
  })

  // What is going on with saving right now. An edit that only waits its turn to
  // be sent changes nothing here, or the line would change at every pause in typing.
  const saveState = computed<SaveState>(() => {
    // Nothing gets stored until the user acts: an assessment that did not load
    // has no version to save against, a conflict waits for a choice, and an
    // expired session for a new login.
    if (
      knownVersion.value === undefined
      || saveFailing.value
      || conflictState.active
      || (sessionExpired.value && hasUnsavedChanges.value)
    ) return 'unsaved'
    if (saveUnderWay.value || (pollHoldsSave.value && hasUnsavedChanges.value)) return 'saving'
    return 'saved'
  })

  // The status left saved and has not been back there with everything sent.
  // Kept as it happens: a computed only sees the moments at which it is read.
  const unsettled = ref(false)
  watchSyncEffect(() => {
    if (saveState.value !== 'saved') unsettled.value = true
    else if (!hasUnsavedChanges.value) unsettled.value = false
  })

  // What the form says about saving. Once it has said unsaved or saving it only
  // says saved again when nothing is unsent: what is left goes out by itself,
  // with the save that follows or with the retry of one that failed.
  const saveStatus = computed<SaveStatus>(() => {
    if (saveState.value !== 'saved') return { state: saveState.value }
    if (unsettled.value) return { state: 'saving' }
    return { state: 'saved', savedAt: lastSavedAt.value }
  })

  function definedTasks(): Record<string, FlatTask> {
    return taskStore.flatTasks[pinnedNamespace || taskStore.activeNamespace] || {}
  }

  function parentOf(task: FlatTask | undefined): FlatTask | undefined {
    return definedTasks()[task?.parentId ?? '']
  }

  // A group whose rows stand on their own. The rows of a mapped group follow
  // another group, and those of a nested group belong to a parent row.
  function isRowGroup(task: FlatTask | undefined): task is FlatTask {
    if (!task?.repeatable || hasInstanceMapping(task)) return false
    return !parentOf(task)?.repeatable
  }

  function isNestedGroup(task: FlatTask | undefined): task is FlatTask {
    return !!getParentGroupId(task, definedTasks())
  }

  function groupOfAnswer(fieldId: string): { groupId: string; index: number } | null {
    const { taskId, index } = parseInstanceId(fieldId)
    if (index === undefined) return null
    const task = definedTasks()[taskId]
    const group = task?.repeatable ? task : parentOf(task)
    return isRowGroup(group) || isNestedGroup(group) ? { groupId: group.id, index } : null
  }

  function rowOfAnswer(fieldId: string): { groupId: string; index: number } | null {
    const row = groupOfAnswer(fieldId)
    return row && isRowGroup(definedTasks()[row.groupId]) ? row : null
  }

  function isNestedRow(fieldId: string): boolean {
    return fieldId.startsWith(ROW_PREFIX) && isNestedGroup(definedTasks()[taskIdOfField(fieldId)])
  }

  // Rows as fields of the diff, so they merge along with the answers. A load
  // gives every group a row 0, so only what differs from that is marked: another
  // row that exists (true) and a row 0 that does not (false).
  function rowMarkers(rows: { groupId: string; index: number }[]): Record<string, boolean> {
    const markers: Record<string, boolean> = {}
    const withRowZero = new Set(rows.filter(row => row.index === 0).map(row => row.groupId))
    for (const { groupId, index } of rows) {
      if (index !== 0) markers[ROW_PREFIX + buildInstanceId(groupId, index)] = true
      if (!withRowZero.has(groupId)) markers[ROW_PREFIX + buildInstanceId(groupId, 0)] = false
    }
    return markers
  }

  // A nested row counts as normal under the parent row with its own index. What
  // differs from that is marked: a row under another parent (the index of that
  // parent) and a parent without a row of its own index (false).
  function nestedRowMarkers(rowsByTask: RowsByTask): Record<string, number | false> {
    const markers: Record<string, number | false> = {}
    for (const [groupId, rows] of nestedGroups(rowsByTask)) {
      for (const [index, parentIndex] of rows) {
        if (parentIndex !== index) markers[ROW_PREFIX + buildInstanceId(groupId, index)] = parentIndex!
      }
      for (const index of rowsByTask.get(parentOf(definedTasks()[groupId])!.id)!.keys()) {
        if (!rows.has(index)) markers[ROW_PREFIX + buildInstanceId(groupId, index)] = false
      }
    }
    return markers
  }

  function nestedGroups(rowsByTask: RowsByTask) {
    return Array.from(rowsByTask).filter(([groupId]) => isNestedGroup(definedTasks()[groupId]))
  }

  // In the order of the definitions, so a group comes after the one it follows.
  function rowsInStore(): RowsByTask {
    const rowsByTask: RowsByTask = new Map(Object.values(definedTasks())
      .filter(task => task.repeatable).map(task => [task.id, new Map()]))
    for (const { id, taskId, parentInstanceId } of Object.values(taskStore.taskInstances[pinnedNamespace || taskStore.activeNamespace])) {
      const { index } = parseInstanceId(id)
      rowsByTask.get(taskId)?.set(index!, parseInstanceId(parentInstanceId ?? '').index)
    }
    return rowsByTask
  }

  // Build current state as flat answers and row markers (for internal diff)
  function buildState(): AssessmentState {
    const ns = pinnedNamespace || taskStore.activeNamespace
    const completedTasks = Array.from(taskStore.completedRootTaskIds[ns])
      .sort((a, b) => parseInt(a) - parseInt(b))
    const rowsByTask = rowsInStore()
    const topLevelRows = Array.from(rowsByTask)
      .filter(([groupId]) => isRowGroup(definedTasks()[groupId]))
      .flatMap(([groupId, rows]) => Array.from(rows.keys(), index => ({ groupId, index })))
    return {
      metadata: {
        createdAt: new Date().toISOString(),
        urn: useSchemaStore().getUrn(ns),
        ...(completedTasks.length > 0 && { completedTasks }),
      },
      answers: { ...answerStore.answers[ns], ...rowMarkers(topLevelRows), ...nestedRowMarkers(rowsByTask) } as AssessmentState['answers'],
    }
  }

  // Build state with grouped answers for API persistence
  function buildApiState(): Record<string, unknown> {
    const ns = pinnedNamespace || taskStore.activeNamespace
    const state = { ...buildState(), answers: { ...answerStore.answers[ns] } }
    const flatTasks = taskStore.flatTasks[ns] || {}
    const apiState: Record<string, unknown> = {
      $schema: OUTPUT_SCHEMA_URL,
      metadata: state.metadata,
      answers: Object.keys(flatTasks).length > 0
        ? groupAnswers(state.answers as Record<string, any>, flatTasks, taskStore.taskInstances[ns])
        : state.answers,
    }

    // Preserve pre-scan answers in a separate field so usePreScanReferences
    // can cross-reference them after reload.
    if (ns === FormType.DPIA) {
      const prescanAnswers = answerStore.answers[FormType.PRE_SCAN]
      if (prescanAnswers && Object.keys(prescanAnswers).length > 0) {
        apiState._prescanAnswers = prescanAnswers
      }
    }

    return apiState
  }

  function saveUiState() {
    try {
      const ns = pinnedNamespace || taskStore.activeNamespace
      // Don't overwrite saved section during store reset / initialization
      if (!taskStore.isInitialized[ns]) return
      localStorage.setItem(UI_STORAGE_PREFIX + assessmentId, JSON.stringify({
        currentRootTaskId: taskStore.currentRootTaskId[ns],
      }))
    } catch { /* localStorage may be unavailable */ }
  }

  function restoreUiState() {
    try {
      const raw = localStorage.getItem(UI_STORAGE_PREFIX + assessmentId)
      if (!raw) return
      const uiState = JSON.parse(raw)
      if (uiState.currentRootTaskId) {
        const ns = pinnedNamespace || taskStore.activeNamespace
        taskStore.currentRootTaskId[ns] = uiState.currentRootTaskId
      }
    } catch { /* ignore parse errors */ }
  }

  // The baseline mirrors what the server holds. Merging a colleague's change has to
  // move it field by field: rebuilding it from the stores would count this tab's
  // unsent edits as saved, and the next save would find nothing to send.
  function applyToBaseline(changes: { fieldId: string; newValue: unknown }[]) {
    const baseline: AssessmentState = lastSavedState
      ? JSON.parse(JSON.stringify(lastSavedState))
      : { metadata: { createdAt: new Date().toISOString() }, answers: {} }
    const answers = baseline.answers as Record<string, unknown>
    const completed = new Set(baseline.metadata.completedTasks ?? [])
    for (const { fieldId, newValue } of changes) {
      if (fieldId.startsWith('completed.')) {
        const taskId = fieldId.substring('completed.'.length)
        if (newValue === true) completed.add(taskId)
        else completed.delete(taskId)
      } else if (newValue === null) {
        delete answers[fieldId]
      } else {
        answers[fieldId] = newValue
      }
    }
    baseline.metadata.completedTasks = Array.from(completed)
    lastSavedState = baseline
  }

  function updatePendingChanges() {
    if (!lastSavedState) return
    const diff = computeFieldDiff(lastSavedState, buildState())
    pendingChanges.clear()
    for (const [key, change] of diff) {
      pendingChanges.set(key, { key, value: change.newValue, base: change.oldValue })
    }
  }

  async function saveAppState(): Promise<void> {
    // The question about kept edits sends them itself, with what the user chose.
    // A save before that could meet a conflict, whose dialog would replace it.
    if (disposed || !ownsStores() || keptEditsWait === 'question') return

    // One PUT at a time. Two saves in flight carry the same expectedVersion, so
    // the second always loses the optimistic lock: a 409 against the user's own
    // previous save, an extra version, and a conflict dialog with themselves if
    // they kept typing in between.
    if (saveInProgress) {
      saveQueued = true
      return
    }

    const endSave = beginSave()
    try {
      // Guard: don't save if the active namespace has changed (e.g., prescan
      // references temporarily switch namespace). Prevents overwriting data
      // with empty state from a different namespace.
      if (pinnedNamespace && taskStore.activeNamespace !== pinnedNamespace) {
        return
      }

      // If a colleague's changes are deferred in the active section (waiting for a [Bijwerken] click),
      // they must be handled FIRST. Otherwise this save would send the user's state with
      // knownVersion=server-current — the server accepts it without 409 and silently overwrites the
      // colleague's changes, bypassing conflict detection.
      if (deferredChanges.length > 0) {
        await applyDeferredChanges()
        // applyDeferredChanges handles all outcomes:
        //  - conflict → dialog opens, save runs later via resolveCallback
        //  - merged → debouncedSave has been scheduled, save runs via the debounce
        //  - stale → another applyDeferredChanges is already running; also fine
        return
      }

      updatePendingChanges()

      if (pendingChanges.size === 0 && !instancesDirty) {
        // The watchers ask for a save on any write to the stores, also one that
        // changed nothing in the end: a merged change of a colleague, or a section
        // ticked as complete and unticked again. Nothing waits for a save then,
        // and nothing is failing.
        clearSaveFailure()
        return
      }
      if (knownVersion.value === undefined) {
        return
      }

      await sendState()
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        persistPendingToSession()
        return
      }
      if (error instanceof ApiError && error.status === 409) {
        await handleConflict()
        return
      }
      console.error('Failed to save form state to API:', error)
      registerSaveFailure(error)
    } finally {
      endSave()
    }
  }

  // Starts the turn of the one request that may be out. What it returns ends
  // the turn, and gives a save that had to wait behind the request its own.
  function beginSave(): () => void {
    let resolveSave: () => void
    saveComplete = new Promise<void>(resolve => { resolveSave = resolve })
    saveInProgress = true
    return () => {
      saveInProgress = false
      saveUnderWay.value = false
      resolveSave!()
      if (saveQueued || resumeQueued) {
        const asked = saveQueued
        saveQueued = false
        resumeQueued = false
        resumeSaving(asked)
      }
    }
  }

  // Sends what the stores hold. What goes out is noted before the request, not
  // after it: anything that changes while it is under way would otherwise count
  // as saved, and the next save would find nothing left to send.
  async function sendState(): Promise<AssessmentState> {
    saveUnderWay.value = true
    const apiState = buildApiState()
    const sentState: AssessmentState = JSON.parse(JSON.stringify(buildState()))
    const sentInstances = instancesDirty
    instancesDirty = false
    choiceWaits = false
    const baselineAtSend = lastSavedState
    let overtaken = false
    try {
      const updated = await assessments.update(assessmentId, apiState, {
        expectedVersion: knownVersion.value,
      })
      // A poll can pass a slow answer and take a later version in. The baseline
      // is then a new object, also when all the poll found is held back. With
      // what is held back it mirrors that later state, and going back to this
      // answer would count what it holds as saved. A poll that found the state
      // it knew took nothing in, and the answer stands: a colleague may have put
      // this very edit back, and with the version of the answer the server
      // refuses the next save.
      overtaken = lastSavedState !== baselineAtSend && (updated?.currentVersion ?? 0) < knownVersion.value!
      if (overtaken && !disposed && ownsStores()) {
        // The poll compared with the baseline, which is the state from before
        // this request. An edit of this request that a colleague put back to
        // exactly that, as restoring a version does, was no difference to it.
        // The form takes such a value, as after a refused save. Where the user
        // typed on in one, the answer stands after all, and the refused save
        // that follows asks.
        const form = buildState()
        const tookIn = computeFieldDiff(baselineAtSend, lastSavedState)
        const typedOn = computeFieldDiff(sentState, form)
        const unsent = computeFieldDiff(lastSavedState, form)
        const putBack: FieldChange[] = []
        for (const [key, { newValue }] of computeFieldDiff(sentState, lastSavedState)) {
          if (tookIn.has(key) || deferredChanges.some(held => held.fieldId === key)) continue
          if (!typedOn.has(key)) putBack.push({ fieldId: key, newValue })
          else if (unsent.has(key) && updated?.currentVersion) overtaken = false
        }
        applyFieldChanges(putBack)
        if (!overtaken) dropHeldBack()
      }
      if (updated?.currentVersion && !overtaken) {
        knownVersion.value = updated.currentVersion
        knownUpdatedAt.value = new Date().toISOString()
        inStep = { by: 'save', revision: updated.currentVersion }
      }
    } catch (error) {
      if (sentInstances) instancesDirty = true
      throw error
    }
    if (!overtaken) lastSavedState = sentState
    lastSavedAt.value = new Date()
    clearSaveFailure()
    return sentState
  }

  function clearSaveFailure() {
    failedSaves = 0
    saveFailing.value = false
    // An edit made while the request was under way still waits for its own save.
    updatePendingChanges()
    hasUnsavedChanges.value = pendingChanges.size > 0 || instancesDirty
    // With the session over, an edit can be taken back after it was kept, and a
    // request that was already out can still deliver it.
    if (pendingChanges.size === 0) forgetKeptEdits()
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  // Without this a failed save is only retried when the next edit schedules one:
  // stop typing at the wrong moment and the work is never sent.
  function registerSaveFailure(error: unknown) {
    failedSaves++
    saveFailing.value = failedSaves >= 2
    hasUnsavedChanges.value = true

    const retryAfter = error instanceof ApiError ? error.retryAfterSeconds : undefined
    const delay = retryAfter !== undefined
      ? retryAfter * 1000
      : RETRY_DELAYS_MS[Math.min(failedSaves - 1, RETRY_DELAYS_MS.length - 1)]

    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = null
      saveAppState()
    }, delay)
  }

  async function retrySaveNow(): Promise<void> {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    await saveAppState()
  }

  /** Wait for an in-flight save to complete, with a timeout to prevent hangs. */
  async function waitForSaveComplete(timeoutMs = 2000): Promise<void> {
    if (!saveInProgress) return
    await Promise.race([saveComplete, new Promise(resolve => setTimeout(resolve, timeoutMs))])
  }

  async function handleConflict(): Promise<void> {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }

    console.warn('Save conflict detected, attempting field-level merge')

    let fresh: Awaited<ReturnType<typeof assessments.get>>
    try {
      fresh = await assessments.get(assessmentId)
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        persistPendingToSession()
        return
      }
      console.error('Failed to fetch the state for a conflict merge:', error)
      registerSaveFailure(error)
      return
    }
    if (disposed || !ownsStores()) return
    if (!fresh.state) {
      // Nothing to merge with, so the retry only needs the version of the server.
      knownVersion.value = fresh.currentVersion
      registerSaveFailure(undefined)
      return
    }

    // The save and this fetch took time. What was typed meanwhile has to count
    // as pending too, or applying the server state below wipes it.
    updatePendingChanges()

    // Normalize server state (keeps grouped format for instance rebuild)
    const serverState = normalizeServerResponse(fresh.state)
    // From here the baseline is what the server returned. Pending is then only
    // what this user changed, also when the save below fails or conflicts again.
    const adoptServerState = (choices: FieldChange[] = []) => {
      applyAppState(serverState)
      applyRowChanges(serverDiff)
      // Before the baseline moves: that still knows under which row a removed row was.
      replayPendingChanges(choices)
      lastSavedState = JSON.parse(JSON.stringify(flattenForDiff(serverState)))
      knownVersion.value = fresh.currentVersion
      // What a poll held back is in this state, or was replaced before it. Left
      // in place, the next save would put the older value over the form.
      dropHeldBack()
    }
    makeRoomForRowsOf(serverState)
    // With the numbers my rows have from here on.
    const finishMerge = startMerge(serverState)

    // Flatten for field-level diff comparison (lastSavedState uses flat keys)
    const serverDiff = computeFieldDiff(lastSavedState, flattenForDiff(serverState))

    const conflictKeys = new Set<string>()
    for (const key of pendingChanges.keys()) {
      if (serverDiff.has(key) && !isNestedRow(key)) {
        const myVal = pendingChanges.get(key)!.value
        const theirVal = serverDiff.get(key)!.newValue
        if (!valuesEqual(myVal, theirVal)) {
          conflictKeys.add(key)
        }
      }
    }

    if (conflictKeys.size === 0) {
      console.info('Auto-merging: no field overlap with server changes')
      adoptServerState()
      finishMerge()

      try {
        await sendState()
      } catch (retryError) {
        if (retryError instanceof SessionExpiredError) {
          persistPendingToSession()
          return
        }
        if (retryError instanceof ApiError && retryError.status === 409) {
          await handleConflict()
        } else {
          console.error('Failed to save merged state:', retryError)
          registerSaveFailure(retryError)
        }
      }
      return
    }

    const fields: ConflictField[] = []
    for (const key of conflictKeys) {
      const pending = pendingChanges.get(key)!
      const server = serverDiff.get(key)!
      fields.push({
        fieldId: key,
        label: getFieldLabel(key),
        myValue: pending.value,
        theirValue: server.newValue,
        myFormatted: formatConflictValue(pending.value),
        theirFormatted: formatConflictValue(server.newValue),
      })
    }

    resolveCallback = async (resolutions: Map<string, 'mine' | 'theirs'>) => {
      adoptServerState(choicesOf(fields, resolutions))
      finishMerge()

      conflictState.active = false
      // The list still names what this user gave up in the dialog.
      updatePendingChanges()

      // The choice waits its turn like any save. A request that is out left with
      // the version from before the dialog, and what follows it sends the choice.
      if (saveInProgress) {
        saveQueued = true
        choiceWaits = true
        return
      }
      const endSave = beginSave()
      try {
        const sent = await sendState()
        // A poll that passed this answer found the chosen value on the server, and
        // holds it back as if a colleague had saved it. It is what the server
        // holds, and nothing to ask the user about.
        if (deferredChanges.length > 0) {
          const theirs = computeFieldDiff(sent, flattenForDiff(deferredServerState!))
          applyToBaseline(deferredChanges.filter(change => !theirs.has(change.fieldId)))
          deferredChanges = deferredChanges.filter(change => theirs.has(change.fieldId))
          if (deferredChanges.length === 0) {
            deferredServerState = null
            heldBackDropped.value++
          }
        }
      } catch (retryError) {
        if (retryError instanceof SessionExpiredError) {
          persistPendingToSession()
          return
        }
        if (retryError instanceof ApiError && retryError.status === 409) {
          await handleConflict()
        } else {
          console.error('Failed to save resolved state:', retryError)
          registerSaveFailure(retryError)
        }
      } finally {
        endSave()
      }
    }

    conflictState.active = false
    conflictState.fields = fields
    await nextTick()
    conflictState.active = true
  }

  // The unsent edits over the form, and for the fields of a dialog what the user
  // chose there.
  function replayPendingChanges(choices: FieldChange[] = []) {
    const chosen = new Set(choices.map(choice => choice.fieldId))
    applyFieldChanges([
      ...Array.from(pendingChanges.values(), ({ key, value }) => ({ fieldId: key, newValue: value }))
        .filter(change => !chosen.has(change.fieldId)),
      ...choices,
    ])
  }

  // The values the dialog showed. A save that is answered behind the dialog can
  // have emptied the lists that they came from.
  function choicesOf(fields: ConflictField[], resolutions: Map<string, 'mine' | 'theirs'>): FieldChange[] {
    return fields.map(({ fieldId, myValue, theirValue }) =>
      ({ fieldId, newValue: resolutions.get(fieldId) === 'mine' ? myValue : theirValue }))
  }

  // Rows go last: whether a removed row can go depends on the answers left in it.
  function applyFieldChanges(changes: FieldChange[], heldBack: FieldChange[] = []) {
    const rowsBefore = rowsInStore()
    const wasDirty = instancesDirty
    const isRow = (change: FieldChange) => change.fieldId.startsWith(ROW_PREFIX)
    for (const change of changes.filter(change => !isRow(change))) applyFieldChange(change.fieldId, change.newValue)
    const rowChanges = changes.filter(change => isRow(change) && !isNestedRow(change.fieldId))
    for (const change of rowChanges) applyFieldChange(change.fieldId, change.newValue)
    // Two people can each remove the other's last row. A load gives row 0 then.
    for (const groupId of new Set(rowChanges.map(change => taskIdOfField(change.fieldId)))) {
      if (taskStore.getInstanceIdsForTask(groupId).length === 0) setRow(groupId, 0, true)
    }
    applyNestedRows(rowsBefore, changes, heldBack)
    // The watcher on the rows cannot tell a merged row from one added here, and
    // a merged row is not this tab's to send.
    if (!wasDirty) nextTick(() => { instancesDirty = false })
  }

  function applyNestedRows(rowsBefore: RowsByTask, changes: FieldChange[], heldBack: FieldChange[]) {
    const heldBackIds = new Set(heldBack.map(change => change.fieldId))
    // An answer that is about to change on the server says nothing about its row.
    const answeredRows = Object.keys(answerStore.answers[taskStore.activeNamespace] ?? {})
      .filter(key => !heldBackIds.has(key)).map(groupOfAnswer)

    const groups = nestedGroups(rowsBefore)
    if (groups.length === 0) return

    const namedParents = new Map(changes.flatMap(({ fieldId, newValue }) =>
      fieldId.startsWith(ROW_PREFIX) && typeof newValue === 'number'
        ? [[fieldId.substring(ROW_PREFIX.length), newValue] as const]
        : []))
    const parentOfAnswer = (groupId: string, index: number) =>
      namedParents.get(buildInstanceId(groupId, index)) ?? rowsBefore.get(groupId)!.get(index) ?? savedParentOf(groupId, index)
    const answeredIn = new Map(groups.map(([groupId]) =>
      [groupId, new Set(answeredRows.filter(row => row?.groupId === groupId).map(row => row!.index))]))
    // An answer keeps the rows it is in, up to the top. Under another parent it
    // would say something about the wrong one.
    for (const [groupId] of [...groups].reverse()) {
      const parent = parentOf(definedTasks()[groupId])!
      const sourceId = getMappedGroupId(parent, definedTasks()) ?? parent.id
      for (const index of answeredIn.get(groupId)!) {
        const parentIndex = parentOfAnswer(groupId, index)
        if (answeredIn.has(sourceId)) answeredIn.get(sourceId)!.add(parentIndex)
        else setRow(sourceId, parentIndex, true)
      }
    }

    for (const [groupId, before] of groups) {
      // Its parent rows can follow a group that was rebuilt just now.
      syncInstances.value()
      const parentId = parentOf(definedTasks()[groupId])!.id
      const parentsBefore = rowsBefore.get(parentId)!
      const parents = new Set(taskStore.getInstanceIdsForTask(parentId).map(id => parseInstanceId(id).index!))
      const parentOfRow = new Map(before)

      // A new parent row brings a row of its own index, unless a change says otherwise.
      for (const index of parents) {
        if (!parentsBefore.has(index) && !parentOfRow.has(index)) parentOfRow.set(index, index)
      }
      for (const { fieldId, newValue } of changes) {
        if (!fieldId.startsWith(ROW_PREFIX)) continue
        const { taskId, index } = parseInstanceId(fieldId.substring(ROW_PREFIX.length))
        if (taskId !== groupId) continue
        if (typeof newValue === 'number') parentOfRow.set(index!, newValue)
        else if (newValue === null && parents.has(index!)) parentOfRow.set(index!, index)
        else parentOfRow.delete(index!)
      }

      const answered = answeredIn.get(groupId)!
      for (const index of answered) {
        if (!parentOfRow.has(index)) parentOfRow.set(index, parentOfAnswer(groupId, index))
      }

      rebuildNestedInstances(groupId, parentId, new Map(Array.from(parentOfRow, ([index, parentIndex]) =>
        [index, { parentIndex, isFilled: answered.has(index) }])), taskStore)
    }
    syncInstances.value()
  }

  // Without a marker, a row is under the parent row of its own index.
  function savedParentOf(groupId: string, index: number): number {
    const marker: unknown = lastSavedState?.answers[ROW_PREFIX + buildInstanceId(groupId, index)]
    return typeof marker === 'number' ? marker : index
  }

  // Was this row added in this tab since the last save?
  function isUnsavedRow(groupId: string, index: number): boolean {
    const group = definedTasks()[groupId]
    const mappedGroupId = getMappedGroupId(group, definedTasks())
    if (mappedGroupId) return isUnsavedRow(mappedGroupId, index)
    const marker = pendingChanges.get(ROW_PREFIX + buildInstanceId(groupId, index))?.value
    if (marker === true || typeof marker === 'number') return true
    return isNestedGroup(group) && rowsInStore().get(groupId)!.get(index) === index
      && isUnsavedRow(group.parentId!, index)
  }

  // Two people can add a row with the same index under different parent rows. The
  // one added here moves to a free index, or the two would become one row.
  function makeRoomForRowsOf(serverState: AssessmentState) {
    for (const [groupId, theirs] of nestedGroups(rowsOnServer(serverState))) {
      const mine = rowsInStore().get(groupId)!
      const clashes = Array.from(mine).filter(([index, parentIndex]) =>
        theirs.has(index) && theirs.get(index) !== parentIndex)
      if (clashes.length === 0) continue

      updatePendingChanges()
      let free = Math.max(...mine.keys(), ...theirs.keys()) + 1
      for (const [index] of clashes) {
        if (isUnsavedRow(groupId, index)) renumberRow(groupId, index, free++)
      }
      updatePendingChanges()
    }
  }

  function renumberRow(groupId: string, from: number, to: number) {
    const tasks = definedTasks()
    const rowsByTask = rowsInStore()
    const answers = answerStore.answers[taskStore.activeNamespace]
    for (const key of Object.keys(answers)) {
      const row = groupOfAnswer(key)
      if (row?.groupId !== groupId || row.index !== from) continue
      answers[buildInstanceId(parseInstanceId(key).taskId, to)] = answers[key]
      delete answers[key]
    }

    const rows = rowsByTask.get(groupId)!
    rows.set(to, rows.get(from))
    rows.delete(from)
    for (const [nestedId, nestedRows] of nestedGroups(rowsByTask)) {
      const parentId = tasks[nestedId].parentId!
      // The rows that follow this one take its new index, and keep what is in them.
      const follows = getMappedGroupId(tasks[parentId], tasks) === groupId
      rebuildNestedInstances(nestedId, parentId, new Map(Array.from(nestedRows, ([index, parentIndex]) =>
        [index, { parentIndex: follows && parentIndex === from ? to : parentIndex, isFilled: true }])), taskStore)
    }
    syncInstances.value()
  }

  // The same for edits that the session kept: the rows added here are not in the
  // stores, which hold what the server has.
  function makeRoomForKeptRows(entries: [string, KeptEdit][]): [string, KeptEdit][] {
    const kept = new Map(entries)
    const keep = (key: string, value: unknown) => kept.set(key, { key, value, base: null })
    // Per group the rows that move: the index each one had, and the one it gets.
    const movedIn = new Map<string, Map<number, number>>()

    for (const [groupId, theirs] of nestedGroups(rowsInStore())) {
      const rowKey = (index: number) => ROW_PREFIX + buildInstanceId(groupId, index)
      const parent = parentOf(definedTasks()[groupId])!
      const movedParents = movedIn.get(getMappedGroupId(parent, definedTasks())!) ?? new Map<number, number>()
      const mine = Array.from(kept).filter(([key, { value }]) =>
        typeof value === 'number' && key.startsWith(ROW_PREFIX) && taskIdOfField(key) === groupId)
        .map(([key, { value, base }]) => ({ index: parseInstanceId(key).index!, parentIndex: value as number, base }))
      const taken = new Set([...theirs.keys(), ...mine.map(({ index }) => index)])
      const moved = new Map<number, number>()

      for (const { index, parentIndex: keptParent, base } of mine) {
        const parentIndex = movedParents.get(keptParent) ?? keptParent
        if (parentIndex !== keptParent) keep(rowKey(index), parentIndex)
        // At base it is still the row that this one replaced.
        if (!theirs.has(index) || [parentIndex, base].includes(theirs.get(index))) continue

        const to = Math.max(...taken) + 1
        taken.add(to)
        moved.set(index, to)
        kept.delete(rowKey(index))
        keep(rowKey(to), parentIndex)
        for (const [key, { value }] of Array.from(kept)) {
          const row = groupOfAnswer(key)
          if (row?.groupId !== groupId || row.index !== index) continue
          kept.delete(key)
          keep(buildInstanceId(parseInstanceId(key).taskId, to), value)
        }
      }
      // A parent row gets a row of its own index, unless an edit says otherwise.
      for (const [from, to] of movedParents) {
        if (kept.get(rowKey(from))?.value === false) kept.delete(rowKey(from))
        if (!taken.has(to)) keep(rowKey(to), false)
      }
      movedIn.set(groupId, moved)
    }
    return Array.from(kept)
  }

  function applyRowChanges(diff: Map<string, { newValue: unknown }>) {
    applyFieldChanges(Array.from(diff, ([fieldId, { newValue }]) => ({ fieldId, newValue }))
      .filter(change => change.fieldId.startsWith(ROW_PREFIX)))
  }

  function setRow(groupId: string, index: number, present: boolean) {
    const ns = taskStore.activeNamespace
    const instanceId = buildInstanceId(groupId, index)
    if (present === !!taskStore.taskInstances[ns][instanceId]) return

    if (present) {
      taskStore.addRepeatableTaskInstance(groupId, parentOf(definedTasks()[groupId])?.id, index)
    } else {
      taskStore.removeRepeatableTaskInstance(instanceId)
    }
    syncInstances.value()
  }

  function applyFieldChange(key: string, value: unknown) {
    const ns = taskStore.activeNamespace
    if (key.startsWith('completed.')) {
      const taskId = key.substring('completed.'.length)
      if (value === true) {
        taskStore.completedRootTaskIds[ns]?.add(taskId)
      } else {
        taskStore.completedRootTaskIds[ns]?.delete(taskId)
      }
    } else if (key.startsWith(ROW_PREFIX)) {
      const { taskId: groupId, index } = parseInstanceId(key.substring(ROW_PREFIX.length))
      // Someone else's answer in a removed row keeps the row, or it would be
      // saved without ever being shown.
      const hasAnswers = Object.keys(answerStore.answers[ns]).some(answerKey => {
        const row = rowOfAnswer(answerKey)
        return row?.groupId === groupId && row.index === index
      })
      setRow(groupId, index!, hasAnswers || (value === null ? index === 0 : value === true))
    } else {
      if (!answerStore.answers[ns]) answerStore.answers[ns] = {}
      if (value === null) {
        delete answerStore.answers[ns][key]
      } else {
        answerStore.answers[ns][key] = value as any
        const row = rowOfAnswer(key)
        if (row) setRow(row.groupId, row.index, true)
      }
    }
  }

  // For every merge: called before it writes into the form, and what it returns
  // after it. An answer that hides a question also removes what was filled in
  // there. When that answer does not stand in the merged form, the removal does
  // not either, and the value of the other side stays. A side that shows the
  // question itself left it empty, and that counts.
  function startMerge(
    theirState: AssessmentState,
    mine: Answers = { ...answerStore.answers[taskStore.activeNamespace] },
  ): () => void {
    const theirs = flattenForDiff(theirState).answers as Answers
    return () => {
      const form = answerStore.answers[taskStore.activeNamespace]
      const shownToMe = shownWith(mine, taskStore)
      const shownToThem = shownWith(theirs, taskStore)
      // Again until nothing changes: a value that is back can show the next question.
      let putBack: boolean
      do {
        putBack = false
        const isShown = shownWith({ ...form }, taskStore)
        for (const [id, answer] of Object.entries({ ...theirs, ...mine })) {
          const leftEmpty = id in mine ? shownToThem : shownToMe
          if (id in form || !isShown(id) || leftEmpty(id)) continue
          form[id] = answer
          putBack = true
        }
      } while (putBack)
    }
  }

  /**
   * Normalize a server response to the unified AssessmentState format.
   * Handles old namespace-keyed format and new flat format.
   * Returns answers in their original format (grouped arrays preserved)
   * so that rebuildRepeatableInstances can discover empty instances.
   */
  function normalizeServerResponse(serverData: any): AssessmentState {
    if (!serverData?.metadata) {
      return { metadata: { createdAt: new Date().toISOString() }, answers: {} }
    }

    const schemaStore = useSchemaStore()
    const urnLookup: Record<string, string> = {}
    try { urnLookup[FormType.DPIA] = schemaStore.getUrn(FormType.DPIA) } catch { /* */ }
    try { urnLookup[FormType.PRE_SCAN] = schemaStore.getUrn(FormType.PRE_SCAN) } catch { /* */ }

    const migrated = migrateStateV1toV2(serverData as any, urnLookup)

    const answers = (migrated as any).answers || {}
    const metadata = migrated.metadata
    const ns = taskStore.activeNamespace

    // Old format: answers wrapped in namespace key
    const isNamespaced = answers[FormType.DPIA] || answers[FormType.PRE_SCAN]

    let resolvedAnswers: Record<string, any>
    let completedTasks: string[]

    if (isNamespaced) {
      resolvedAnswers = answers[ns] || {}
      completedTasks = (migrated as any).taskState?.[ns]?.completedRootTaskIds
        || metadata.completedTasks || []
    } else {
      resolvedAnswers = answers
      completedTasks = metadata.completedTasks || []
    }

    return {
      metadata: {
        urn: metadata.urn,
        createdAt: metadata.createdAt,
        ...(completedTasks.length > 0 && { completedTasks }),
      },
      answers: resolvedAnswers,
    }
  }

  function flattenAnswers(answers: AssessmentState['answers']): Record<string, any> {
    return Object.values(answers).some(v => Array.isArray(v))
      ? flattenGroupedAnswers(answers as Record<string, GroupedAnswerValue>)
      : answers
  }

  function rowsOnServer(state: AssessmentState): RowsByTask {
    return rowsOfState(definedTasks(), flattenAnswers(state.answers), state.answers as Record<string, GroupedAnswerValue>)
  }

  /** Flatten grouped answers to flat instance-keyed format, with row markers, for field-level diffing. */
  function flattenForDiff(state: AssessmentState): AssessmentState {
    const answers = state.answers
    const flat = flattenAnswers(answers)

    const tasks = definedTasks()
    const listed = Object.entries(answers).flatMap(([groupId, elements]) =>
      Array.isArray(elements) && isRowGroup(tasks[groupId])
        ? elements.map(element => ({ groupId, index: element._index }))
        : [])
    // A repeatable field keeps its answers outside its list of rows. Without a
    // list a load gives it row 0, whatever index the answers have.
    const answered = Object.keys(flat).flatMap(key => {
      const row = rowOfAnswer(key)
      if (!row) return []
      const isField = tasks[row.groupId].childrenIds.length === 0
      return isField && !Array.isArray(answers[row.groupId]) ? [row, { ...row, index: 0 }] : [row]
    })
    return {
      ...state,
      answers: {
        ...flat,
        ...rowMarkers([...listed, ...answered]),
        ...nestedRowMarkers(rowsOnServer(state)),
      } as AssessmentState['answers'],
    }
  }

  function valuesEqual(a: unknown, b: unknown): boolean {
    const aVal = extractAnswerValue(a)
    const bVal = extractAnswerValue(b)
    return JSON.stringify(aVal) === JSON.stringify(bVal)
  }

  function extractAnswerValue(val: unknown): unknown {
    if (val && typeof val === 'object' && 'value' in (val as any)) {
      return (val as any).value
    }
    return val
  }

  // The task a diff key is about: an answer, a row or a section-complete toggle.
  function taskIdOfField(fieldId: string): string {
    if (fieldId.startsWith('completed.')) return fieldId.substring('completed.'.length)
    return parseInstanceId(fieldId.startsWith(ROW_PREFIX) ? fieldId.substring(ROW_PREFIX.length) : fieldId).taskId
  }

  function getFieldLabel(fieldId: string): string {
    // For section-complete toggles: use the section name as the label. The value (rendered as
    // "Voltooid"/"Niet voltooid" by formatConflictValue) already conveys what changed.
    const taskId = taskIdOfField(fieldId)
    const task = taskStore.getTaskByIdFromNamespace(taskStore.activeNamespace, taskId)

    if (task?.task) {
      const plain = getPlainTextWithoutDefinitions(task.task)
      const label = plain.length > 80 ? plain.substring(0, 77) + '...' : plain
      return task.is_official_id ? `${task.id}. ${label}` : label
    }
    return fieldId
  }

  function formatConflictValue(val: unknown): string {
    if (val === null || val === undefined) return 'Leeg'
    if (typeof val === 'boolean') return val ? 'Ja' : 'Nee'
    if (typeof val === 'object' && 'value' in (val as any)) {
      const v = (val as any).value
      if (typeof v === 'boolean' || v === 'true' || v === 'false') return (v === true || v === 'true') ? 'Ja' : 'Nee'
      if (Array.isArray(v)) {
        if (v.length === 0) return 'Geen selectie'
        return '<ul class="value-list">' + v.map(item => `<li>${escapeHtml(stripHtml(String(item)))}</li>`).join('') + '</ul>'
      }
      return escapeHtml(stripHtml(String(v))).replace(/\n/g, '<br>')
    }
    if (typeof val === 'string') {
      if (val === 'true') return 'Ja'
      if (val === 'false') return 'Nee'
      return escapeHtml(stripHtml(val)).replace(/\n/g, '<br>') || 'Leeg'
    }
    return escapeHtml(JSON.stringify(val))
  }

  // — Remote change handling (collaboration sync) —

  interface FieldChange {
    fieldId: string
    newValue: unknown
  }

  interface RemoteChangeResult {
    backgroundMerged: number
    activeSectionChanges: FieldChange[]
    /** Unieke sectie-labels van achtergrond-wijzigingen (alleen als backgroundMerged > 0) */
    backgroundSectionLabels: string[]
    /** Labels van gewijzigde velden in de actieve sectie */
    activeSectionFieldLabels: string[]
  }

  let deferredServerState: AssessmentState | null = null
  let deferredChanges: FieldChange[] = []
  let deferredVersion: number | undefined
  let deferredUpdatedAt: string | undefined
  // changeId identifies a specific batch of deferred changes so stale toast-action callbacks (from a previous poll)
  // cannot apply to newer data.
  let deferredChangeId = 0
  // Goes up when what was held back is dropped without the user asking for it.
  // The editor's offer to update has nothing left to offer then.
  const heldBackDropped = ref(0)

  function dropHeldBack() {
    if (deferredChanges.length > 0) heldBackDropped.value++
    deferredChanges = []
    deferredServerState = null
  }

  function getRootTaskForField(fieldId: string): string | null {
    const ns = (pinnedNamespace || taskStore.activeNamespace) as FormType
    const flatTasks = taskStore.flatTasks[ns]
    if (!flatTasks) return null

    if (fieldId.startsWith('completed.')) {
      return fieldId.substring('completed.'.length)
    }

    let taskId = taskIdOfField(fieldId)

    // Walk up the parent chain to find the root task
    while (taskId && flatTasks[taskId]?.parentId !== null && flatTasks[taskId]?.parentId !== undefined) {
      taskId = flatTasks[taskId].parentId!
    }

    return taskId || null
  }

  function getSectionLabel(rootTaskId: string): string {
    const ns = (pinnedNamespace || taskStore.activeNamespace) as FormType
    const task = taskStore.getTaskByIdFromNamespace(ns, rootTaskId)
    if (task?.task) {
      const plain = getPlainTextWithoutDefinitions(task.task)
      return plain.length > 60 ? plain.substring(0, 57) + '...' : plain
    }
    return rootTaskId
  }

  async function handleRemoteChange(activeSectionId: string, signal?: AbortSignal): Promise<RemoteChangeResult & { changeId: number }> {
    // Skip while conflict dialog is open — the user is still resolving the previous batch of deferred changes.
    // Overwriting deferredChanges now would invalidate the dialog's state and show a stale [Overnemen] toast
    // alongside the open dialog. The editor does not ask again until the version changes once more, so until
    // then a change that was skipped here is only met by a save of this user, as a conflict.
    if (conflictState.active) {
      return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: deferredChangeId }
    }

    // Pause debounce to prevent new save from starting
    if (debounceTimer) {
      if (debounceWaits) pollHoldsSave.value = true
      clearTimeout(debounceTimer)
      debounceTimer = null
    }

    // Wait for any in-flight save to complete before fetching fresh state — otherwise the GET might return a state
    // from BEFORE our own save landed.
    await waitForSaveComplete()

    let fresh: Awaited<ReturnType<typeof assessments.get>>
    try {
      fresh = await assessments.get(assessmentId)
    } catch (error) {
      resumeSaving(false)
      if (error instanceof SessionExpiredError) return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: deferredChangeId }
      throw error
    }
    // A save can pass this fetch, as that of an export does, and take in what the
    // server had by then. This answer would put older content back over it.
    const overtaken = knownVersion.value !== undefined && fresh.currentVersion < knownVersion.value
    // A dialog that opened during the fetch shows values of the state before it.
    // The choice has to go out against that version, or it overwrites unasked.
    if (disposed || signal?.aborted || conflictState.active || !fresh.state || overtaken) {
      resumeSaving(false)
      return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: deferredChangeId }
    }

    const serverState = normalizeServerResponse(fresh.state)
    makeRoomForRowsOf(serverState)
    const serverDiff = computeFieldDiff(lastSavedState, flattenForDiff(serverState))
    // On a page that did not load the form holds the kept edits, as the user left
    // them there. Read before anything of the server is written into the stores.
    const shown: AssessmentState | undefined = keptEditsWait === 'unread'
      ? JSON.parse(JSON.stringify(buildState()))
      : undefined
    // Those edits are unsent from here on. That has to be known before the
    // version is, or the status passes through saved with them still to send.
    // Where there turns out to be nothing to send, the resume takes it back.
    if (shown) hasUnsavedChanges.value = true

    if (serverDiff.size === 0) {
      // No actual content changes, just sync versions
      // What an earlier poll held back was put back since. The answer of a
      // request that is out is settled against the baseline, and there such a
      // value would count as what the server holds.
      if (saveInProgress) dropHeldBack()
      knownVersion.value = fresh.currentVersion
      knownUpdatedAt.value = fresh.updatedAt
      if (shown) restorePendingFromSession(shown)
      resumeSaving(false)
      return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: deferredChangeId }
    }

    // Split changes by section and collect labels for UI messages
    const backgroundFields: [string, { newValue: unknown }][] = []
    const activeSectionFields: FieldChange[] = []
    const backgroundSectionIds = new Set<string>()
    const activeSectionFieldLabels: string[] = []

    const rowKeyOf = (fieldId: string) => {
      if (fieldId.startsWith(ROW_PREFIX)) return fieldId
      const row = groupOfAnswer(fieldId)
      return row && ROW_PREFIX + buildInstanceId(row.groupId, row.index)
    }
    const rowsWithAnswerChanges = new Set(Array.from(serverDiff.keys())
      .filter(fieldId => !fieldId.startsWith(ROW_PREFIX)).map(rowKeyOf))
    // A new row touches nothing the user is looking at. Holding it back would let
    // a row added here take the same index, and the two would become one.
    const isInNewRow = (fieldId: string) => {
      const rowKey = rowKeyOf(fieldId)
      const marker = rowKey && serverDiff.get(rowKey)?.newValue
      return !!rowKey && (marker === true || typeof marker === 'number')
        && !taskStore.getInstanceById(rowKey.substring(ROW_PREFIX.length))
    }

    for (const [fieldId, change] of serverDiff) {
      const rootTask = getRootTaskForField(fieldId)
      if (rootTask === activeSectionId && !isInNewRow(fieldId)) {
        activeSectionFields.push({ fieldId, newValue: change.newValue })
        // A row and the answers in it are one change to the reader.
        if (!fieldId.startsWith(ROW_PREFIX) || !rowsWithAnswerChanges.has(fieldId)) {
          activeSectionFieldLabels.push(getFieldLabel(fieldId))
        }
      } else {
        backgroundFields.push([fieldId, change])
        if (rootTask) backgroundSectionIds.add(rootTask)
      }
    }
    const backgroundSectionLabels = Array.from(backgroundSectionIds).map(getSectionLabel)

    const backgroundChanges = backgroundFields.map(([fieldId, change]) => ({ fieldId, newValue: change.newValue }))
    const finishMerge = startMerge(serverState)
    applyFieldChanges(backgroundChanges, activeSectionFields)
    finishMerge()

    // Sync version tracking even when changes are deferred — prevents re-triggering on the next poll.
    knownVersion.value = fresh.currentVersion
    knownUpdatedAt.value = fresh.updatedAt
    applyToBaseline(backgroundChanges)

    if (activeSectionFields.length > 0) {
      deferredServerState = serverState
      deferredChanges = activeSectionFields
      deferredVersion = fresh.currentVersion
      deferredUpdatedAt = fresh.updatedAt
      deferredChangeId++
    } else if (saveInProgress) {
      dropHeldBack()
    }

    // The answers that did not load at first are here now.
    if (shown) restorePendingFromSession(shown)
    // After a change of a colleague an unsent edit gets its save whatever else
    // waits: the editor may be left before a retry, and the retry goes with it.
    resumeSaving(true)

    return {
      backgroundMerged: backgroundFields.length,
      activeSectionChanges: activeSectionFields,
      backgroundSectionLabels,
      activeSectionFieldLabels,
      changeId: deferredChangeId,
    }
  }

  // For every place that held a save back: a request that was still under way,
  // and handleRemoteChange, which cancels the debounce before it looks at the
  // server. An edit that waited gets a new save, and the state settles when
  // nothing waited.
  function resumeSaving(asked: boolean) {
    // The save that a poll took away is given back by the first resume after
    // it, which need not be that poll's own.
    const due = asked || pollHoldsSave.value
    pollHoldsSave.value = false
    // The conflict dialog sends the edits itself once the user has chosen.
    if (disposed || conflictState.active) return
    // The baseline only moves when the request is done, so what it leaves behind
    // cannot be told yet. The resume comes back then as what it is now.
    if (saveInProgress) {
      if (due) saveQueued = true
      else resumeQueued = true
      return
    }
    updatePendingChanges()
    if (pendingChanges.size === 0 && !instancesDirty) clearSaveFailure()
    // A save that is due goes out after the debounce. Any other resume leaves
    // it to a retry that is waiting, which sends everything.
    else if (due || !retryTimer) debouncedSave()
  }

  async function applyDeferredChanges(expectedChangeId?: number): Promise<'merged' | 'conflict' | 'stale'> {
    // Ignore stale callbacks — a newer set of deferred changes has arrived
    if (expectedChangeId !== undefined && expectedChangeId !== deferredChangeId) {
      return 'stale'
    }

    // Guard against concurrent invocations (e.g., rapid double-click on [Overnemen])
    if (applyingDeferred) return 'stale'
    // A conflict here would open over the question about kept edits, which then never ends.
    if (keptEditsWait === 'question') return 'stale'
    applyingDeferred = true

    try {
      return await applyDeferredChangesInner()
    } finally {
      applyingDeferred = false
    }
  }

  async function applyDeferredChangesInner(): Promise<'merged' | 'conflict'> {
    if (!deferredServerState || deferredChanges.length === 0) return 'merged'

    updatePendingChanges()
    const finishMerge = startMerge(deferredServerState)

    // A conflict is a field that both the user and the colleague changed to different values.
    const conflictKeys = new Set<string>()
    for (const deferred of deferredChanges) {
      if (pendingChanges.has(deferred.fieldId) && !isNestedRow(deferred.fieldId)) {
        const myVal = pendingChanges.get(deferred.fieldId)!.value
        if (!valuesEqual(myVal, deferred.newValue)) {
          conflictKeys.add(deferred.fieldId)
        }
      }
    }

    if (conflictKeys.size === 0) {
      applyFieldChanges(deferredChanges)
      replayPendingChanges()
      finishMerge()
      knownVersion.value = deferredVersion
      knownUpdatedAt.value = deferredUpdatedAt
      applyToBaseline(deferredChanges)
      deferredChanges = []
      deferredServerState = null
      debouncedSave()
      return 'merged'
    }

    const fields: ConflictField[] = []
    for (const key of conflictKeys) {
      const pending = pendingChanges.get(key)!
      const deferred = deferredChanges.find(c => c.fieldId === key)!
      fields.push({
        fieldId: key,
        label: getFieldLabel(key),
        myValue: pending.value,
        theirValue: deferred.newValue,
        myFormatted: formatConflictValue(pending.value),
        theirFormatted: formatConflictValue(deferred.newValue),
      })
    }

    resolveCallback = async (resolutions: Map<string, 'mine' | 'theirs'>) => {
      // Start from the colleague's values, then overlay the user's non-conflicting changes and the user's
      // explicit 'mine' choices for conflicting fields.
      applyFieldChanges(deferredChanges)
      replayPendingChanges(choicesOf(fields, resolutions))
      finishMerge()

      // A refused save can take the state of the server in behind the dialog.
      // The version is then past the one that was held back.
      if (deferredChanges.length > 0) {
        knownVersion.value = deferredVersion
        knownUpdatedAt.value = deferredUpdatedAt
      }
      applyToBaseline(deferredChanges)
      deferredChanges = []
      deferredServerState = null
      pendingChanges.clear()

      debouncedSave()
      // Last, with the choice counted as unsent: the status would read the end
      // of the question as saved, half a second ahead of the save of the choice.
      conflictState.active = false
    }

    conflictState.active = false
    conflictState.fields = fields
    await nextTick()
    conflictState.active = true
    return 'conflict'
  }

  function applyDeferredOnNavigate() {
    if (deferredChanges.length === 0) return
    // Silently apply deferred changes — user navigated away from the section
    const finishMerge = startMerge(deferredServerState!)
    applyFieldChanges(deferredChanges)
    finishMerge()
    knownVersion.value = deferredVersion
    knownUpdatedAt.value = deferredUpdatedAt
    applyToBaseline(deferredChanges)
    deferredChanges = []
    deferredServerState = null
  }

  function hasDeferredChanges(): boolean {
    return deferredChanges.length > 0
  }

  // Whether this tab has work that the server does not have, or may not have yet.
  function isUnsettled(): boolean {
    updatePendingChanges()
    return saveInProgress || instancesDirty || pendingChanges.size > 0
  }

  // The files walk the rows, so they lack an answer in a row that is not here,
  // and a load builds that row. A colleague's answer can come without its row:
  // in a row inside another row, or in one that this user removed.
  function hasAnswerWithoutRow(): boolean {
    const ns = taskStore.activeNamespace
    return Object.entries(answerStore.answers[ns]).some(([key, answer]) => {
      const { taskId, index } = parseInstanceId(key)
      const task = definedTasks()[taskId]
      const group = task?.repeatable ? task : parentOf(task)
      return index !== undefined && !!group?.repeatable && !hasInstanceMapping(group)
        && !taskStore.taskInstances[ns][key] && hasValue(answer.value)
    })
  }

  // An export may name a version only when the file will hold what that
  // version holds. The caller reads the stores right after this resolves.
  // `signal` aborts when the caller stopped waiting: from then on nothing of a
  // colleague's is taken over any more, and nobody reads the answer.
  // `onTakeOver` runs when a change of a colleague went into the form.
  //
  // Nothing here takes a save off its clock. What is unsent is sent at once,
  // and whatever comes after that waits for its own save as always.
  async function versionForExport(signal: AbortSignal, onTakeOver: () => void): Promise<ExportVersion> {
    // The stores can be another assessment's then, so nothing is read from them.
    const stopped = () => signal.aborted || disposed || !ownsStores()
    let why: 'unsaved' | 'behind' | 'failed' = 'unsaved'
    for (let round = 0; round < EXPORT_ROUNDS; round++) {
      await saveComplete
      // A conflict waits for a choice, and what is unsent waits with it.
      if (stopped() || conflictState.active) break

      // Taken over here and not when it was found: once the rounds run out, that
      // change is not in the form, as the caller is told.
      if (why === 'behind') {
        try {
          const activeSectionId = taskStore.currentRootTaskId[taskStore.activeNamespace]
          if ((await handleRemoteChange(activeSectionId, signal)).backgroundMerged > 0) onTakeOver()
        } catch {
          break
        }
        if (stopped()) break
      }
      // What waits for [Bijwerken] goes in as well, as it does before a save.
      if (deferredChanges.length > 0 && await applyDeferredChanges() === 'merged') onTakeOver()

      // Until the next tick the rows that were taken over count as added here, and
      // a save would send them back.
      await nextTick()
      if (!conflictState.active) await saveAppState()
      if (stopped()) break
      if (isUnsettled()) {
        why = 'unsaved'
        // A save that failed tries again on a clock of its own.
        if (retryTimer) break
        continue
      }
      if (hasAnswerWithoutRow()) return { reason: 'reload' }

      // At the revision of a save of its own the server holds what this tab
      // sent. In every other case the server compares.
      const baseline = lastSavedState
      const revision = knownVersion.value
      const synced = inStep && inStep.revision === revision ? inStep.by : null
      let closed: ClosedVersion
      try {
        closed = await assessments.closeVersion(assessmentId, synced === 'save' ? undefined : buildApiState())
      } catch (error) {
        // Status 0 stands for a request that got no answer at all.
        return { reason: error instanceof ApiError && error.status === 0 ? 'unanswered' : 'failed' }
      }
      if (stopped()) break
      if (isUnsettled()) {
        why = 'unsaved'
      } else if (closed.currentVersion > knownVersion.value! || deferredChanges.length > 0) {
        why = 'behind'
      } else if (closed.currentVersion !== revision || lastSavedState !== baseline) {
        // A save or a poll came through while the call was out.
        why = 'failed'
      } else if (closed.version !== null) {
        return { stamp: { version: closed.version, versionHash: closed.contentHash } }
      } else {
        // What differs is a colleague's, in something that does not come over
        // here, or it is how the content was stored before this tab loaded it.
        // A save stores it as this tab shows it, and a reload changes nothing.
        return { reason: closed.stateMatches === false && !synced ? 'reload' : 'none' }
      }
    }
    return { reason: why }
  }

  function debouncedSave() {
    // Also covers the debounce window itself: an edit made a second before the tab
    // closes is unsaved too, not just one whose save failed.
    hasUnsavedChanges.value = true
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceWaits = true
    debounceTimer = setTimeout(() => {
      debounceWaits = false
      saveAppState()
    }, DEBOUNCE_MS)
  }

  function flushSave() {
    if (debounceTimer) {
      clearTimeout(debounceTimer)
      debounceTimer = null
      saveAppState()
    }
  }

  async function loadAppState(namespace: FormType): Promise<AssessmentState | null> {
    claimStores()
    try {
      // Pin the namespace at first load — all subsequent saves, UI state,
      // and state builds will use this namespace regardless of temporary
      // switches (e.g., prescan reference initialization).
      if (!pinnedNamespace) {
        pinnedNamespace = taskStore.activeNamespace
      }

      const form = await assessments.get(assessmentId)
      knownVersion.value = form.currentVersion
      knownUpdatedAt.value = form.updatedAt

      if (form.state && Object.keys(form.state).length > 0) {
        return normalizeServerResponse(form.state)
      }

      // New/empty assessment
      lastSavedState = { metadata: { createdAt: new Date().toISOString() }, answers: {} }
    } catch (error) {
      console.error('Failed to load form state from API:', error)
    }
    return null
  }

  function applyAppState(state: AssessmentState): void {
    applyStateToStores(state, taskStore, answerStore)
  }

  async function clearSavedState(namespace: FormType): Promise<void> {
    try {
      // Send a schema-conforming empty state: the backend validates saves against
      // assessment-output.v2.schema.json, which requires $schema + urn.
      await assessments.update(assessmentId, {
        $schema: OUTPUT_SCHEMA_URL,
        metadata: { createdAt: new Date().toISOString(), urn: useSchemaStore().getUrn(namespace) },
        answers: {},
      })
      localStorage.removeItem(UI_STORAGE_PREFIX + assessmentId)
    } catch (error) {
      console.error('Failed to clear form state:', error)
    }
  }

  function setupWatchers(): () => void {
    const triggerSave = () => {
      if (taskStore.isInitialized[taskStore.activeNamespace]) {
        debouncedSave()
      }
    }

    // Split into separate watchers so each has a minimal deep-scan target.
    // completedRootTaskIds only holds Sets of task IDs — a shallow-ish deep scan is cheap.
    watch(
      () => taskStore.completedRootTaskIds,
      triggerSave,
      { deep: true },
    )

    // answers must stay deep: values are nested objects ({ value, lastEditedAt, ... })
    // and repeatable groups are arrays of objects, so mutations only trigger via deep watch.
    watch(
      () => answerStore.answers,
      triggerSave,
      { deep: true },
    )

    watch(
      () => taskStore.taskInstances,
      () => {
        if (taskStore.isInitialized[taskStore.activeNamespace]) {
          instancesDirty = true
          debouncedSave()
        }
      },
      { deep: true },
    )

    watch(
      () => taskStore.currentRootTaskId,
      () => saveUiState(),
      { deep: true },
    )

    // A save that finds the session over keeps the edits itself. The token refresh
    // can find it first, with an edit that still waits for its turn or for a retry.
    watch(sessionExpired, () => persistPendingToSession())

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
        saveAppState()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      // The request a choice waits behind left with the version from before the
      // dialog and is refused. What follows it finds the editor gone, so the
      // choice goes out beside it.
      if (choiceWaits && ownsStores()) {
        // With the version of the poll that held a change back, the server would
        // take this request and that change would be gone. So it is taken in
        // first, as on leaving a section.
        applyDeferredOnNavigate()
        // Once the editor is gone the list of pending changes is no longer
        // read from the stores, and it is what a session that is over keeps.
        updatePendingChanges()
        sendState().catch((error) => {
          if (error instanceof SessionExpiredError) persistPendingToSession()
          else console.error('Failed to save the choice on leaving the editor:', error)
        })
      }
      disposed = true
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
    }
  }

  function persistPendingToSession() {
    if (keptEditsWait) return
    try {
      // This runs after a request. The editor may have closed meanwhile, and the
      // stores may be empty or hold another assessment: the list from before the
      // request is then the last that is known of this one.
      if (!disposed && ownsStores()) {
        updatePendingChanges()
        // A row under the parent row of its own index has no marker. After the
        // login nothing else tells that it was added here.
        for (const [groupId, rows] of nestedGroups(rowsInStore())) {
          for (const [index, parentIndex] of rows) {
            const key = ROW_PREFIX + buildInstanceId(groupId, index)
            if (parentIndex === index && isUnsavedRow(groupId, index)) pendingChanges.set(key, { key, value: index, base: null })
          }
        }
      }
      // A list that is there by then is of a later visit, with newer edits.
      else if (sessionStorage.getItem(keptEditsKey) !== null) return
      // Out first: where the new list does not fit, an older one must not pass for it.
      sessionStorage.removeItem(keptEditsKey)
      if (pendingChanges.size === 0) return
      const keep = (kept: KeptEdits) =>
        sessionStorage.setItem(keptEditsKey, JSON.stringify({ userId: user.value?.id, ...kept }))
      const entries = Array.from(pendingChanges.entries())
      const behind = answersBehindPending()
      try {
        keep({ entries, ...(Object.keys(behind).length > 0 && { behind }) })
      } catch {
        // No room. Without the value it was typed over, a large answer is asked
        // about after the login, which beats keeping nothing at all.
        keep({ entries: entries.map(([fieldId, { key, value, base }]) =>
          [fieldId, JSON.stringify(base).length > LARGE_ANSWER_CHARS ? { key, value } : { key, value, base }]) })
      }
    } catch { /* sessionStorage may be unavailable */ }
  }

  // The answers without an edit of their own that are shown because of one.
  function answersBehindPending(): Answers {
    const unedited = { ...lastSavedState!.answers } as Answers
    for (const key of pendingChanges.keys()) delete unedited[key]
    const edits = Array.from(pendingChanges, ([key, { value }]) => [key, value])
    const isShown = shownWith({ ...unedited, ...Object.fromEntries(edits) }, taskStore)
    const isShownAnyway = shownWith(unedited, taskStore)
    return Object.fromEntries(Object.entries(unedited).filter(([id]) => isShown(id) && !isShownAnyway(id)))
  }

  function forgetKeptEdits() {
    if (keptEditsWait) return
    try {
      sessionStorage.removeItem(keptEditsKey)
    } catch { /* sessionStorage may be unavailable */ }
  }

  // The list lives from the moment the session is found over until its edits are
  // back in a form that has its answers, which is here or at the user's choice.
  // From then on they are unsent edits like any other.
  function restorePendingFromSession(shown?: AssessmentState) {
    try {
      keptEditsWait = null
      const raw = sessionStorage.getItem(keptEditsKey)
      if (!raw) return
      const kept = readKeptEdits(raw, user.value?.id)
      // Without a version nothing can be saved, and the stores do not hold what the
      // server has. The edits show in the form, and the list waits for a state that
      // does load: only then can they be held against what a colleague did.
      if (knownVersion.value === undefined) {
        keptEditsWait = 'unread'
        applyFieldChanges((kept?.entries ?? []).map(([fieldId, change]) => ({ fieldId, newValue: change.value })))
        return
      }
      if (!kept) {
        forgetKeptEdits()
        return
      }

      const valueIn = (state: AssessmentState, fieldId: string) => fieldId.startsWith('completed.')
        ? (state.metadata.completedTasks ?? []).includes(fieldId.substring('completed.'.length))
        : (state.answers as Record<string, unknown>)[fieldId] ?? null
      // The baseline is what the server holds now. Where that is no longer what an
      // edit was typed over, a colleague changed the field while this user was
      // signed out, and sending the edit would overwrite that unseen.
      const baseline = lastSavedState!
      // On a page that did not load, the form shows the edits under the index they had.
      const edits = shown ? kept.entries : makeRoomForKeptRows(kept.entries)
      // After a load that failed, a poll can hold the server's value of a field back
      // for [Bijwerken], outside the baseline. An edit to such a field stays in the
      // form as it is: taking that value in asks about it before anything is sent.
      const heldBack = (fieldId: string) => deferredChanges.some(change => change.fieldId === fieldId)
      const fields: ConflictField[] = []
      const changes: FieldChange[] = []
      const mine = { ...baseline.answers, ...kept.behind } as Record<string, unknown>
      let restored = false
      for (const [fieldId, change] of edits) {
        // Shown on a page that did not load, the edit is what the form held when the
        // answers came: the user may have typed over it there, or emptied the field.
        const myValue = shown ? valueIn(shown, fieldId) : change.value
        if (myValue === null) delete mine[fieldId]
        else mine[fieldId] = myValue
        const theirValue = valueIn(baseline, fieldId)
        if (heldBack(fieldId) || isNestedRow(fieldId) || valuesEqual(theirValue, change.base)) {
          changes.push({ fieldId, newValue: myValue })
          // A tick taken back or an answer removed can be what the baseline holds
          // already, and then there is nothing to send.
          if (!valuesEqual(myValue, theirValue)) restored = true
        } else if (!valuesEqual(theirValue, myValue)) {
          // Behind the question the form holds the server's value, as on a page that loaded.
          if (shown) changes.push({ fieldId, newValue: theirValue })
          fields.push({
            fieldId,
            label: getFieldLabel(fieldId),
            myValue,
            theirValue,
            myFormatted: formatConflictValue(myValue),
            theirFormatted: formatConflictValue(theirValue),
          })
        }
      }
      applyFieldChanges(changes)

      if (fields.length > 0) {
        // The list stays until the choice, so a page that goes away with the
        // question open asks again. Nothing is sent before it, also not the edits
        // put back above.
        keptEditsWait = 'question'
        const finishMerge = startMerge(baseline, mine as Answers)
        resolveCallback = (resolutions) => {
          applyFieldChanges(choicesOf(fields, resolutions))
          finishMerge()
          conflictState.active = false
          keptEditsWait = null
          forgetKeptEdits()
          saveAppState()
        }
        hasUnsavedChanges.value = true
        conflictState.fields = fields
        conflictState.active = true
        return
      }
      forgetKeptEdits()
      if (restored) {
        hasUnsavedChanges.value = true
        // At once, not after the debounce: nobody is typing, and the watchers that
        // would ask for this save may not be set up yet.
        saveAppState()
      }
    } catch { /* sessionStorage may be unavailable */ }
  }

  const persistence: PersistenceProvider = {
    hasVersionHistory: true,
    saveAppState,
    loadAppState,
    applyAppState,
    clearSavedState,
    setupWatchers,
    flushSave,
    restoreUiState,
    snapshotBaseline: () => {
      claimStores()
      pinnedNamespace = taskStore.activeNamespace
      lastSavedState = JSON.parse(JSON.stringify(buildState()))
      inStep = { by: 'load', revision: knownVersion.value }
      instancesDirty = false
      restorePendingFromSession()
    },
    saveStatus,
  }

  const sync = {
    knownVersion,
    knownUpdatedAt,
    handleRemoteChange,
    applyDeferredChanges,
    applyDeferredOnNavigate,
    hasDeferredChanges,
    heldBackDropped,
    saveFailing,
    hasUnsavedChanges,
    retrySaveNow,
    versionForExport,
    ownsStores,
  }

  return { ...persistence, conflictState, sync }
}
