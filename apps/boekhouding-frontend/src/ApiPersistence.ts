import { nextTick, reactive, ref, watch } from 'vue'
import {
  useAnswerStore,
  useTaskStore,
  useSchemaStore,
  useTaskDependencies,
  FormType,
  OUTPUT_SCHEMA_URL,
  type PersistenceProvider,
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
  rebuildNestedInstances,
  rowsOfState,
  type FlatTask,
  type GroupedAnswerValue,
  type RowsByTask,
} from '@overheid-assessment/core'
import { assessments, ApiError, SessionExpiredError } from './api'
import { computeFieldDiff } from './utils/fieldDiff'
import { escapeHtml, stripHtml } from './utils/html'
import { PENDING_STORAGE_PREFIX, UI_STORAGE_PREFIX } from './storageKeys'
import type { ConflictField } from './components/ConflictResolutionDialog.vue'

const DEBOUNCE_MS = 500
const RETRY_DELAYS_MS = [5_000, 15_000, 45_000]
const ROW_PREFIX = 'row.'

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
  const claimStores = () => storeOwners.set(answerStore, assessmentId)
  const ownsStores = () => (storeOwners.get(answerStore) ?? assessmentId) === assessmentId

  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let failedSaves = 0
  // Surfaced to the editor: saveFailing only after a retry has also failed, so a
  // single blip stays invisible; hasUnsavedChanges drives the unload guard.
  const saveFailing = ref(false)
  const hasUnsavedChanges = ref(false)
  const knownVersion = ref<number | undefined>()
  const knownUpdatedAt = ref<string | undefined>()

  // Requests in flight are not cancelled on teardown. Their continuations run
  // against whatever the stores hold by then, which is the next assessment.
  let disposed = false

  // Concurrency guards for collaboration sync
  let saveInProgress = false
  let saveQueued = false
  let applyingDeferred = false
  let saveComplete: Promise<void> = Promise.resolve()

  let lastSavedState: AssessmentState | null = null
  const pendingChanges = new Map<string, { key: string; value: unknown }>()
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
    return !!task?.repeatable && !!parentOf(task)?.repeatable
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
      pendingChanges.set(key, { key, value: change.newValue })
    }
  }

  async function saveAppState(): Promise<void> {
    if (disposed || !ownsStores()) return

    // One PUT at a time. Two saves in flight carry the same expectedVersion, so
    // the second always loses the optimistic lock: a 409 against the user's own
    // previous save, an extra version, and a conflict dialog with themselves if
    // they kept typing in between.
    if (saveInProgress) {
      saveQueued = true
      return
    }

    let resolveSave: () => void
    saveComplete = new Promise<void>(resolve => { resolveSave = resolve })
    saveInProgress = true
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
        return
      }
      if (knownVersion.value === undefined) {
        return
      }

      const apiState = buildApiState()
      // Snapshot what actually goes out, before the await. Taking it afterwards
      // would count anything typed during the request as saved, and the queued
      // save would find nothing left to send.
      const sentState = JSON.parse(JSON.stringify(buildState()))
      const updated = await assessments.update(assessmentId, apiState, {
        expectedVersion: knownVersion.value,
      })
      if (updated?.currentVersion) {
        knownVersion.value = updated.currentVersion
        knownUpdatedAt.value = new Date().toISOString()
      }
      lastSavedState = sentState
      pendingChanges.clear()
      instancesDirty = false
      clearSaveFailure()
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
      saveInProgress = false
      resolveSave!()
      if (saveQueued) {
        saveQueued = false
        debouncedSave()
      }
    }
  }

  function clearSaveFailure() {
    failedSaves = 0
    saveFailing.value = false
    hasUnsavedChanges.value = false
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
      if (error instanceof SessionExpiredError) return
      throw error
    }
    if (disposed || !ownsStores() || !fresh.state) return

    // Normalize server state (keeps grouped format for instance rebuild)
    const serverState = normalizeServerResponse(fresh.state)
    makeRoomForRowsOf(serverState)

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
      applyAppState(serverState)
      applyRowChanges(serverDiff)
      replayPendingChanges()
      knownVersion.value = fresh.currentVersion

      try {
        const mergedState = buildApiState()
        const sentState = JSON.parse(JSON.stringify(buildState()))
        const updated = await assessments.update(assessmentId, mergedState, {
          expectedVersion: knownVersion.value,
        })
        if (updated?.currentVersion) {
          knownVersion.value = updated.currentVersion
        }
        lastSavedState = sentState
        pendingChanges.clear()
        instancesDirty = false
        clearSaveFailure()
      } catch (retryError) {
        if (retryError instanceof SessionExpiredError) return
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
      applyAppState(serverState)
      applyRowChanges(serverDiff)
      replayPendingChanges(fieldsGivenUp(conflictKeys, resolutions))

      knownVersion.value = fresh.currentVersion
      conflictState.active = false

      try {
        const resolvedState = buildApiState()
        const sentState = JSON.parse(JSON.stringify(buildState()))
        const updated = await assessments.update(assessmentId, resolvedState, {
          expectedVersion: knownVersion.value,
        })
        if (updated?.currentVersion) {
          knownVersion.value = updated.currentVersion
        }
        lastSavedState = sentState
        pendingChanges.clear()
        instancesDirty = false
        clearSaveFailure()
      } catch (retryError) {
        if (retryError instanceof SessionExpiredError) return
        if (retryError instanceof ApiError && retryError.status === 409) {
          await handleConflict()
        } else {
          console.error('Failed to save resolved state:', retryError)
          registerSaveFailure(retryError)
        }
      }
    }

    conflictState.active = false
    conflictState.fields = fields
    await nextTick()
    conflictState.active = true
  }

  function replayPendingChanges(excludeKeys?: Set<string>) {
    applyFieldChanges(Array.from(pendingChanges.values())
      .filter(change => !excludeKeys?.has(change.key))
      .map(change => ({ fieldId: change.key, newValue: change.value })))
  }

  function fieldsGivenUp(conflictKeys: Set<string>, resolutions: Map<string, 'mine' | 'theirs'>): Set<string> {
    return new Set([...conflictKeys].filter(key => resolutions.get(key) !== 'mine'))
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
    // The rows that follow this one take its new index, and keep what is in them.
    const followers = Object.values(tasks).filter(task => getMappedGroupId(task, tasks) === groupId)
    for (const [nestedId, nestedRows] of nestedGroups(rowsByTask)) {
      if (!followers.some(task => task.id === tasks[nestedId].parentId)) continue
      for (const [index, parentIndex] of nestedRows) if (parentIndex === from) nestedRows.set(index, to)
    }

    for (const [nestedId, nestedRows] of nestedGroups(rowsByTask)) {
      rebuildNestedInstances(nestedId, tasks[nestedId].parentId!, new Map(Array.from(nestedRows, ([index, parentIndex]) =>
        [index, { parentIndex, isFilled: true }])), taskStore)
    }
    syncInstances.value()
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

  async function handleRemoteChange(activeSectionId: string): Promise<RemoteChangeResult & { changeId: number }> {
    // Skip while conflict dialog is open — the user is still resolving the previous batch of deferred changes.
    // Overwriting deferredChanges now would invalidate the dialog's state and show a stale [Overnemen] toast
    // alongside the open dialog. New remote changes are picked up at the next poll after resolution.
    if (conflictState.active) {
      return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: deferredChangeId }
    }

    // Pause debounce to prevent new save from starting
    if (debounceTimer) {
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
      if (error instanceof SessionExpiredError) return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: deferredChangeId }
      throw error
    }
    if (disposed || !fresh.state) return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: deferredChangeId }

    const serverState = normalizeServerResponse(fresh.state)
    makeRoomForRowsOf(serverState)
    const serverDiff = computeFieldDiff(lastSavedState, flattenForDiff(serverState))

    if (serverDiff.size === 0) {
      // No actual content changes, just sync versions
      knownVersion.value = fresh.currentVersion
      knownUpdatedAt.value = fresh.updatedAt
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
    applyFieldChanges(backgroundChanges, activeSectionFields)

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
    }

    // The debounce was cancelled above, so an edit made just before this poll needs a new save.
    updatePendingChanges()
    if (pendingChanges.size > 0 || instancesDirty) debouncedSave()

    return {
      backgroundMerged: backgroundFields.length,
      activeSectionChanges: activeSectionFields,
      backgroundSectionLabels,
      activeSectionFieldLabels,
      changeId: deferredChangeId,
    }
  }

  async function applyDeferredChanges(expectedChangeId?: number): Promise<'merged' | 'conflict' | 'stale'> {
    // Ignore stale callbacks — a newer set of deferred changes has arrived
    if (expectedChangeId !== undefined && expectedChangeId !== deferredChangeId) {
      return 'stale'
    }

    // Guard against concurrent invocations (e.g., rapid double-click on [Overnemen])
    if (applyingDeferred) return 'stale'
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
      replayPendingChanges(fieldsGivenUp(conflictKeys, resolutions))

      knownVersion.value = deferredVersion
      knownUpdatedAt.value = deferredUpdatedAt
      conflictState.active = false
      applyToBaseline(deferredChanges)
      deferredChanges = []
      deferredServerState = null
      pendingChanges.clear()

      debouncedSave()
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
    applyFieldChanges(deferredChanges)
    knownVersion.value = deferredVersion
    knownUpdatedAt.value = deferredUpdatedAt
    applyToBaseline(deferredChanges)
    deferredChanges = []
    deferredServerState = null
  }

  function hasDeferredChanges(): boolean {
    return deferredChanges.length > 0
  }

  function debouncedSave() {
    // Also covers the debounce window itself: an edit made a second before the tab
    // closes is unsaved too, not just one whose save failed.
    hasUnsavedChanges.value = true
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => saveAppState(), DEBOUNCE_MS)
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

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
        saveAppState()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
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
    try {
      updatePendingChanges()
      if (pendingChanges.size === 0) return
      const entries = Array.from(pendingChanges.entries())
      sessionStorage.setItem(PENDING_STORAGE_PREFIX + assessmentId, JSON.stringify(entries))
    } catch { /* sessionStorage may be unavailable */ }
  }

  function restorePendingFromSession() {
    try {
      const raw = sessionStorage.getItem(PENDING_STORAGE_PREFIX + assessmentId)
      if (!raw) return
      sessionStorage.removeItem(PENDING_STORAGE_PREFIX + assessmentId)
      const entries: [string, { key: string; value: unknown }][] = JSON.parse(raw)
      applyFieldChanges(entries.map(([, change]) => ({ fieldId: change.key, newValue: change.value })))
    } catch { /* ignore parse errors */ }
  }

  const persistence: PersistenceProvider = {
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
      instancesDirty = false
      restorePendingFromSession()
    },
  }

  const sync = {
    knownVersion,
    knownUpdatedAt,
    handleRemoteChange,
    applyDeferredChanges,
    applyDeferredOnNavigate,
    hasDeferredChanges,
    saveFailing,
    hasUnsavedChanges,
    retrySaveNow,
  }

  return { ...persistence, conflictState, sync }
}
