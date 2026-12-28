import { computed, nextTick, reactive, readonly, ref, watch } from 'vue'
import { editFieldKey, stateFromDoc, type AssessmentState as DocState, type KeptEntry, type ReadOptions, type StopReason, type Unplaced } from '@overheid-assessment/sync'
import {
  applyStateToStores,
  parseInstanceId,
  useAnswerStore,
  useSchemaStore,
  useTaskStore,
  type AssessmentState,
  type FormType,
  type HostWrites,
  type PersistenceProvider,
  type SaveStatus,
} from '@overheid-assessment/core'
import type { ConflictState, createApiPersistence } from '../ApiPersistence'
import { useEditorStores } from '../editorStores'
import { EXPORT_ROUNDS, findVersion, type ExportVersion } from '../exportVersion'
import { PENDING_STORAGE_PREFIX, UI_STORAGE_PREFIX } from '../storageKeys'
import { createChecks } from './checks'
import { createDescriber, WHY, type LeftOut } from './describeLeft'
import type { MissingRow } from './formRows'
import { createFormSync } from './formSync'
import { editsForOrdinarySave } from './handOver'
import { createHostWrites } from './hostWrites'
import { registerForm } from './inUse'
import { useLeftAnswers } from './leftAnswers'
import type { DocumentConnection } from './road'
import { createDocumentSession } from './session'

export interface DocumentOptions {
  assessmentId: string
  userId: string
  form: FormType
  live: DocumentConnection
  /** The assessment as it was loaded: what the document does not hold, such as when an answer was given. */
  loaded: { name: string; state?: unknown; updatedAt?: string }
  /** Says something to the person about what they just did. */
  tell: (message: string) => void
  /** A colleague changed an answer, or this person did in another tab. For a text that is at every letter. */
  onOtherAnswer: (instanceId: string) => void
  /** Whether this person may change answers now. */
  mayWrite: () => boolean
  /** The server refuses what this person does, or the whole document. */
  onForbidden: () => void
}

/** Why a form has to save the ordinary way: the server says so or does not answer, or the form cannot write in what is there. */
export type NoDocument = StopReason | 'no-answer' | 'unreadable'

/** Without the document for this long the form does not wait for it. */
const OPEN_LIMIT_MS = 10_000
/** The wait before the server is asked again for a row that the form needs. */
const ROW_RETRY_MS = 15_000
/** How often a row of which the number was used before can be gone again. */
const ROW_ATTEMPTS = 3

type Sync = ReturnType<typeof createApiPersistence>['sync']

/** The same id for everybody who asks for the same first row, so that there is one. */
async function firstRowId({ group, parent }: MissingRow, attempt: number): Promise<string> {
  const text = new TextEncoder().encode(`${group} ${parent} ${attempt}`)
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', text)).slice(0, 16)
  // A UUID of version 8, which is for ids like this one.
  bytes[6] = (bytes[6]! & 0x0f) | 0x80
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
}

/**
 * Saves a form through the document that everybody who has the assessment open
 * writes in. Gives what `createApiPersistence` gives, and what a form that
 * uses the document needs next to that. `open` comes before everything else.
 */
export function createDocPersistence({ assessmentId, userId, form, live, loaded, tell, onOtherAnswer, mayWrite, onForbidden }: DocumentOptions) {
  const taskStore = useTaskStore()
  const stores = useEditorStores(assessmentId, form)
  const list = useLeftAnswers()
  const { describe, storedNow, noteRows } = createDescriber(form, { id: assessmentId, name: loaded.name })
  const leaveOut = (work: readonly KeptEntry[], reason: LeftOut['reason']) =>
    list.add(work.flatMap((entry) => describe({ id: crypto.getRandomValues(new Uint32Array(1))[0]!, entry, stored: null, reason })))
  const hasLeftAnswers = computed(() => list.items.value.some((item) => item.assessmentId === assessmentId))
  const checks = createChecks(userId, assessmentId)
  let whenOpen: (() => void) | undefined
  /** What came before the form had its questions, without which nothing can be said about it. */
  let waiting: readonly Unplaced[] = []
  let hasQuestions = false

  function moveToList(items: readonly Unplaced[]): void {
    // The client tells this in the middle of a step.
    if (list.add(items.map(formSync.withWholeText).flatMap(describe))) queueMicrotask(() => items.forEach(({ id }) => client.dismiss(id)))
  }

  /** Whoever hid a question can show it again, with the text that was in it. */
  function clearList(): void {
    // Nothing goes from under the eyes of somebody who reads the list.
    if (list.isShown.value) return
    list.items.value.filter(({ id }) => formSync.isBack(id)).forEach(({ id }) => list.remove(id))
  }

  /** Moves on with everything that changes in the document, whoever did it. */
  let changeCount = 0

  const session = createDocumentSession({
    assessmentId,
    assessmentName: loaded.name,
    form,
    userId,
    live,
    host: {
      changed: (changes, origin) => {
        changeCount++
        if (changes.instances.size > 0) noteRows()
        formSync.changed(changes, origin)
        clearList()
      },
      replaced: () => {
        changeCount++
        whenOpen?.()
        noteRows()
        formSync.replaced()
        clearList()
      },
      check: (addresses) => {
        formSync.noteMixed(addresses)
        checks.add(addresses.map(editFieldKey))
      },
      unplaced: (items) => {
        if (!hasQuestions) {
          waiting = items
          return
        }
        moveToList(items)
        if (!session.isOver && items.some(({ reason }) => reason === 'forbidden')) onForbidden()
      },
      forbidden: onForbidden,
      heard: () => formSync.heard(),
    },
  })
  const { client, status } = session
  /** The answers were replaced by some that this form cannot show. A new one finds another way to save. */
  const isUnfit = ref(false)
  const formSync = createFormSync({
    client,
    stores,
    isOver: () => session.isOver,
    onUnfit: () => { isUnfit.value = true },
    mayWrite,
    onMissingRows: (rows) => { if (mayWrite()) rows.forEach((row) => void requestFirstRow(row)) },
    onOtherAnswer: (instanceId) => {
      if (host.isFilling(instanceId)) return
      if (session.interruptions.isPutTogether(formSync.addressOf(instanceId))) checks.add([instanceId])
      onOtherAnswer(instanceId)
    },
    onOvertaken: (instanceId, mine) => host.keepAside(instanceId, mine),
    onRowGone: (instanceId, mine) => leaveOut([{ kind: 'answer', address: formSync.addressOf(instanceId), since: Date.now(), mine }], 'gone'),
    onOwnAnswer: (instanceId) => {
      session.interruptions.edited(formSync.addressOf(instanceId))
      checks.edited(instanceId)
    },
  })
  const host = createHostWrites({ form, session, formSync, addRow, leaveOut, mayWrite, tell })

  /** Fetch the document. Null when it is there, or else why the form has to do without. */
  function open(): Promise<NoDocument | null> {
    return new Promise((resolve) => {
      const finish = (outcome: NoDocument | null) => {
        whenOpen = undefined
        clearTimeout(timer)
        stopWatching()
        resolve(outcome)
      }
      whenOpen = () => finish(formSync.fits() ? null : 'unreadable')
      const timer = setTimeout(() => finish('no-answer'), OPEN_LIMIT_MS)
      const stopWatching = watch(status, ({ stopped, failures }) => {
        if (stopped !== null) finish(stopped)
        else if (failures > 0) finish('no-answer')
      }, { flush: 'sync' })
      client.open()
    })
  }

  function readState(): DocState {
    const stamp = () => ({ lastEditedAt: new Date().toISOString() })
    const read = (options: ReadOptions) => stateFromDoc(client.doc, { stamp, ...options })
    try {
      return read({ previous: loaded.state as DocState })
    } catch {
      // The state that was loaded has another form, or is of another version of the questions.
      return read({})
    }
  }

  // ---- Rows

  const attempts = new Map<string, number>()
  /** The first rows that were asked for, and whether the form went on missing them since. */
  const asked = new Map<string, { isMissing: boolean }>()
  const retries = new Set<ReturnType<typeof setTimeout>>()

  async function addFirstRow(place: string, row: MissingRow): Promise<void> {
    for (let tries = 0; tries < ROW_ATTEMPTS; tries++) {
      const attempt = attempts.get(place) ?? 0
      if (await session.addRow({ requestId: await firstRowId(row, attempt), ...row }) !== null) return
      // A row was made for this id before, and is gone.
      attempts.set(place, attempt + 1)
    }
  }

  /** The first row in a row, where a load would make up a number that is taken. */
  async function requestFirstRow(row: MissingRow): Promise<void> {
    const place = `${row.group} ${row.parent}`
    const earlier = asked.get(place)
    if (earlier) {
      earlier.isMissing = true
      return
    }
    const request = { isMissing: false }
    asked.set(place, request)
    await addFirstRow(place, row).catch(() => {})
    request.isMissing = false
    formSync.complete()
    if (!request.isMissing) {
      asked.delete(place)
      return
    }
    // There was no answer, or the document does not have the row yet.
    const timer = setTimeout(() => {
      retries.delete(timer)
      asked.delete(place)
      formSync.complete()
    }, ROW_RETRY_MS)
    retries.add(timer)
  }

  const rowIds = new Map<string, string>()

  /**
   * Add a row that somebody asks for. Gives the number that it has in the form,
   * and null when the row around it is gone. Rejects when the server did not
   * say, and asking once more then gives that same row.
   */
  async function addRow(group: string, parentInstanceId?: string): Promise<number | null> {
    const place = `${group} ${parentInstanceId}`
    const requestId = rowIds.get(place) ?? crypto.randomUUID()
    rowIds.set(place, requestId)
    const parent = parseInstanceId(parentInstanceId ?? '').index
    const index = await session.addRow({ requestId, group, ...(parent !== undefined && { parent }) })
    rowIds.delete(place)
    formSync.complete()
    return index
  }

  // ---- What the form asks

  /** Whether there is text that the document does not hold: it is coming back, or somebody still types it. */
  const isBusy = () => host.isBusy() || formSync.isAhead()
  const stopWaiting = registerForm({ isSaved: () => !isBusy(), close() {} })
  // The page can go in the middle of a word.
  window.addEventListener('pagehide', formSync.stopTyping)
  const stopFollowing = list.follow({
    assessmentId,
    storedNow,
    unsent: () => notStored().flatMap((entry, at) => describe({ id: -1 - at, entry, stored: null, reason: 'unsent' })),
  })

  const notStored = () => [...client.unsentWork(), ...host.busyWith()]

  /** The person has no access any more: what is not stored goes on the list, as nobody can store it later. */
  function giveUp(isDeleted = false): void {
    formSync.stopTyping()
    leaveOut(notStored(), isDeleted ? 'deleted' : 'forbidden')
    session.discard()
    // The document only heard that this person has no access.
    if (isDeleted) list.explain(assessmentId, WHY.forbidden, WHY.deleted)
  }

  /**
   * There is a form, and it saves the ordinary way. What this tab did not get
   * into the document goes to that save, which looks for it next, or on the
   * list. Call it after `close`, once the form has its answers.
   */
  function handOver(refused: 'forbidden' | 'deleted' = 'forbidden'): void {
    hasQuestions = true
    const work = client.unsentWork()
    moveToList(waiting)
    session.forgetKept()
    if (!mayWrite()) {
      leaveOut(work, refused)
      return
    }
    const { edits, left } = editsForOrdinarySave(work, form)
    left.forEach(({ entry, reason }) => leaveOut([entry], reason))
    if (edits.length === 0) return
    try {
      sessionStorage.setItem(PENDING_STORAGE_PREFIX + assessmentId, JSON.stringify({ userId, entries: edits.map((edit) => [edit.key, edit]) }))
    } catch {
      leaveOut(work.filter((entry) => !left.some((item) => item.entry === entry)), 'unsent')
    }
  }

  /** The person has access after all, or again. */
  function reopen(): void {
    if (status.value.stopped === 'forbidden') client.open()
  }

  function close(): void {
    formSync.stopTyping()
    window.removeEventListener('pagehide', formSync.stopTyping)
    // The storage has no room, so after this form the text is nowhere else.
    if (!status.value.kept) leaveOut(notStored(), 'unsent')
    retries.forEach(clearTimeout)
    host.stop()
    stopFollowing()
    stopWaiting()
    session.close()
  }

  const saveStatus = computed<SaveStatus>(() => {
    const { failures, stopped } = status.value
    const saved = status.value.saved && !isBusy()
    if (stopped !== null || hasLeftAnswers.value || (!saved && failures > 1)) return { state: 'unsaved' }
    return saved ? { state: 'saved', savedAt: session.savedAt.value } : { state: 'saving' }
  })

  const persistence = {
    removesHiddenAnswers: true,
    saveStatus,
    saveAppState: () => client.retry(),
    loadAppState() {
      stores.claimStores()
      // The editor puts the pre-scan next to the form itself.
      const { _prescanAnswers, ...state } = readState()
      return state as unknown as AssessmentState
    },
    applyAppState: (state) => applyStateToStores(state, taskStore, useAnswerStore()),
    restoreUiState: stores.restoreUiState,
    snapshotBaseline() {
      stores.claimStores()
      formSync.start()
      hasQuestions = true
      moveToList(waiting)
    },
    setupWatchers() {
      formSync.watchForm()
      watch(() => taskStore.currentRootTaskId, stores.saveUiState, { deep: true })
      watch(() => status.value.stopped, (stopped) => { if (stopped === 'forbidden') onForbidden() })
      return close
    },
    clearSavedState() {
      formSync.clear()
      localStorage.removeItem(UI_STORAGE_PREFIX + assessmentId)
    },
  } satisfies PersistenceProvider

  // ---- The version of an export

  // An export may name a version only when the file will hold what that version
  // holds. Colleagues' changes show in the form at once, so there is none to
  // take over first, but one that comes in during the request is not in the version.
  async function versionForExport(signal: AbortSignal): Promise<ExportVersion> {
    // After a stop the form can still show what the server refused.
    const isStored = () => session.isSaved() && status.value.stopped === null
    const stopped = () => signal.aborted || session.isOver || !stores.ownsStores()
    const aborted = new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }) })
    let why: 'unsaved' | 'behind' | 'changed' = 'unsaved'
    let comparedWith: number | undefined
    for (let round = 0; round < EXPORT_ROUNDS && !stopped(); round++) {
      if (why === 'behind') await Promise.race([session.pull(), aborted])
      await nextTick()
      if (stopped()) break
      formSync.complete(why === 'behind')

      if (!await session.becomesStored(aborted) || !isStored()) return { reason: 'unsaved' }

      const asked = changeCount
      const found = await findVersion(assessmentId, formSync.withoutWaitingRows(stores.buildApiState()), ({ stateMatches, currentVersion }) => {
        if (stopped()) return 'stopped'
        if (!isStored()) return 'unsaved'
        const isOther = stateMatches === false && currentVersion !== comparedWith
        comparedWith = currentVersion
        if (isOther) return 'behind'
        return changeCount !== asked || (stateMatches === false && session.othersWrite()) ? 'changed' : null
      })
      // What still differs is in something that no form shows, and a reload changes nothing about that.
      if (!('overtaken' in found)) return 'reason' in found && found.reason === 'reload' ? { reason: 'none' } : found
      if (found.overtaken === 'stopped') break
      why = found.overtaken
    }
    return { reason: why === 'unsaved' ? 'unsaved' : 'changed' }
  }

  const sync: Sync = {
    knownVersion: session.revision,
    knownUpdatedAt: ref(loaded.updatedAt),
    // A change of a colleague shows by itself, and is never held back.
    async handleRemoteChange() {
      client.pull()
      return { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: 0 }
    },
    applyDeferredChanges: async () => 'stale',
    applyDeferredOnNavigate() {},
    hasDeferredChanges: () => false,
    heldBackDropped: ref(0),
    saveFailing: computed(() => !status.value.saved && status.value.failures > 1),
    hasUnsavedChanges: computed(() => !session.isSaved() || isBusy()),
    retrySaveNow: async () => client.retry(),
    versionForExport,
    ownsStores: stores.ownsStores,
    waitForSaveComplete: () => session.caughtUp(),
  }

  return {
    ...persistence,
    sync,
    conflictState: reactive<ConflictState>({ active: false, fields: [], resolve() {} }),
    open,
    reopen,
    giveUp,
    handOver,
    close,
    /** Nobody is in a field of the form any more. */
    leftField: formSync.stopTyping,
    /** The document of this moment. Read it here each time: it can be replaced. */
    get doc() { return client.doc },
    status,
    isUnfit: readonly(isUnfit),
    toCheck: checks.toCheck,
    checked: checks.checked,
    hostWrites: host.hostWrites as HostWrites,
  }
}

/**
 * The server does not give this person the assessment any more. What an earlier
 * page of this tab kept goes on the list, with the questions of its form.
 */
export function leaveKept(options: Omit<DocumentOptions, 'mayWrite'>, refused: 'forbidden' | 'deleted'): void {
  const taskStore = useTaskStore()
  taskStore.setActiveNamespace(options.form)
  taskStore.init(useSchemaStore().getSchema(options.form)!.tasks, true)
  // Without the answers nothing can be said about what is stored.
  taskStore.taskInstances[options.form] = {}
  const persistence = createDocPersistence({ ...options, mayWrite: () => false })
  persistence.close()
  persistence.handOver(refused)
}

export type DocPersistence = ReturnType<typeof createDocPersistence>
