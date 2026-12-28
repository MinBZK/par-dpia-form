<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  Form,
  FormType,
  useSchemaStore,
  useTaskStore,
  useAnswerStore,
  useCalculationStore,
  sanitizeAnswers,
  migrateOptionValueAnswers,
  type NavigationFunctions,
  getPlainTextWithoutDefinitions,
  focusWhenReady,
  useNotification,
  parseInstanceId,
  shouldShowTask,
  hasValue,
  taskIsOfTaskType,
  type ExportFormat,
  type PreparedExport,
} from '@overheid-assessment/core'
import { ApiError, assessments as assessmentsApi, type AssessmentInstance } from '../api'
import { createApiPersistence } from '../ApiPersistence'
import { leaveKeptWork, openDocument, type DocPersistence } from '../documents'
import type { ExportVersion } from '../exportVersion'
// The form in core draws presence with the avatar, the group, the badge and
// the cell, and leaves registering them to the host that switches it on.
import '@nldd/design-system/avatar'
import '@nldd/design-system/avatar-group'
import '@nldd/design-system/badge'
import '@nldd/design-system/cell'
import '@nldd/design-system/button'
import '@nldd/design-system/list'
import '@nldd/design-system/list-item'
import '@nldd/design-system/spacer-cell'
import '@nldd/design-system/text'
import '@nldd/design-system/text-cell'
import '@nldd/design-system/container'
import '@nldd/design-system/top-title-bar'
import '@nldd/design-system/page'
import '@nldd/design-system/simple-section'
import '@nldd/design-system/text-field'
import '@nldd/design-system/modal-dialog'
import '@nldd/design-system/banner'
import '@nldd/design-system/spacer'
import '@nldd/design-system/menu'
import '@nldd/design-system/toolbar'
import '@nldd/design-system/title'
import '@nldd/design-system/form-field'
import '@nldd/design-system/button-group'
import '@nldd/design-system/popover'
import ConflictResolutionDialog from '../components/ConflictResolutionDialog.vue'
import CommentCard from '../components/CommentCard.vue'
import FormSaving from '../components/FormSaving.vue'
import { useCollaborationStore } from '../stores/collaboration'
import { useBackLink } from '../composables/useBackLink'
import { usePageTitle } from '../composables/usePageTitle'
import { useFieldCommentIndicators } from '../composables/useFieldCommentIndicators'
import { pendingAnchor, useCommentAnchors } from '../composables/useCommentAnchors'
import { useAssessmentAccess } from '../composables/useAssessmentAccess'
import { useOtherAnswers } from '../composables/useOtherAnswers'
import { useLostFocus } from '../composables/useLostFocus'
import { useAnswersToCheck } from '../composables/useAnswersToCheck'
import { useLeftAnswers } from '../documents/leftAnswers'
import { clearCommentDrafts } from '../commentDrafts'
import { holdPage, reloadPage } from '../leavingPage'
import { useLivePresence } from '../live/useLivePresence'
import { summarizeNames } from '../live/presence'
import { useLiveRefresh } from '../live/useLiveRefresh'

const props = defineProps<{
  assessmentId: string
}>()

const router = useRouter()
const schemaStore = useSchemaStore()
const taskStore = useTaskStore()
const answerStore = useAnswerStore()
const calculationStore = useCalculationStore()

const assessment = ref<(AssessmentInstance & { role?: string }) | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
const canEdit = computed(() => assessment.value?.role === 'owner' || assessment.value?.role === 'editor')

// Comment system
const collaborationStore = useCollaborationStore()
const formContainerRef = ref<HTMLElement | null>(null)

const canComment = computed(() =>
  assessment.value?.role === 'commenter' || assessment.value?.role === 'editor' || assessment.value?.role === 'owner',
)

const live = useLivePresence(props.assessmentId, computed(() => !canEdit.value))
const { people: colleagues, presentInRootTasks, announcement: presenceAnnouncement } = live
const colleagueNames = computed(() => summarizeNames(colleagues.value.map((person) => person.name)))
// The control that names them stays while the reader is in it or has its list
// open: going with the last colleague, it would take the focus along.
const colleaguesFocused = ref(false)
const colleaguesListOpen = ref(false)
// Leaving the window is not leaving the control: the focus is there on return.
function onColleaguesFocusOut() {
  colleaguesFocused.value = !document.hasFocus()
}

// Root task ids that have unresolved comments, so the table of contents can
// flag them.
const commentedRootTaskIds = computed(() => {
  const roots = new Set<string>()
  for (const [fieldId, count] of collaborationStore.unresolvedCountByField) {
    if (count > 0) roots.add(taskStore.getRootTaskId(fieldId))
  }
  return [...roots]
})

// A question can drop out of view while it has comments: another answer hides
// it, or its instance of a repeating group was removed. Its button goes with
// it, so this step lists those questions where the comments stay reachable.
function isShown(instanceId: string): boolean {
  const instance = taskStore.getInstanceById(instanceId)
  return !!instance && shouldShowTask(instance.taskId, instance.id, taskStore, answerStore)
}

const hiddenCommentFields = computed(() => {
  const step = taskStore.currentRootTaskId[taskStore.activeNamespace]
  return [...collaborationStore.threadsByField.keys()]
    .filter((fieldId) => taskStore.getRootTaskId(fieldId) === step && !isShown(fieldId))
    .map((fieldId) => ({
      fieldId,
      // A schema update can drop a question that still has comments.
      question: getPlainTextWithoutDefinitions(
        taskStore.getTaskByIdFromNamespace(taskStore.activeNamespace, parseInstanceId(fieldId).taskId)?.task ?? fieldId),
    }))
})

// The comments of one question open as a card at that question, so what is
// said and what it is about stay in one glance.
type PopoverElement = HTMLElement & { show?: () => void; hide?: () => void }

const commentCard = ref<PopoverElement | null>(null)
const cardFieldId = ref<string | null>(null)
const cardAnchor = ref<HTMLElement | null>(null)
const cardQuestion = ref('')
// Every card names the question it belongs to, so two of them do not sound
// alike to a screen reader.
const cardLabel = computed(() =>
  cardQuestion.value ? `Opmerkingen bij: ${cardQuestion.value}` : 'Opmerkingen')

function questionOf(fieldId: string): string {
  const label = formContainerRef.value?.querySelector<HTMLElement>(
    `[id^="label-"][id$="-${CSS.escape(fieldId)}"]`,
  )
  return label ? getPlainTextWithoutDefinitions(label.innerHTML).replace(/\s+/g, ' ').trim() : ''
}

async function openCommentCard(fieldId: string, button: HTMLElement, question = questionOf(fieldId)) {
  commentCard.value?.hide?.()
  cardFieldId.value = fieldId
  cardAnchor.value = button
  cardQuestion.value = question
  const selection = canComment.value ? selectionIn(fieldId) : null
  pendingAnchor.value = selection && { fieldId, anchor: selection }
  await nextTick()
  commentCard.value?.show?.()
}

function closeCommentCard() {
  commentCard.value?.hide?.()
}

// Straight to writing, where the role allows it. A frame later, because an
// editor that was just clicked out of takes focus back first.
function onCommentCardOpen() {
  requestAnimationFrame(() => {
    commentCard.value
      ?.querySelector<HTMLElement>('.comment-inline-form nldd-multi-line-text-field')
      ?.focus()
  })
}

function onCommentCardClose() {
  cardFieldId.value = null
  pendingAnchor.value = null
}

const { buttonFor } = useFieldCommentIndicators(formContainerRef, openCommentCard, canComment, questionOf)

// A click on a mark in the text opens the same card as the button under it.
const { selectionIn } = useCommentAnchors(formContainerRef, (fieldId) => {
  const button = buttonFor(fieldId)
  if (button) openCommentCard(fieldId, button)
})

// Sync toast state. A plain notice leaves on the notification's own clock,
// which pauses while it is hovered or focused. A failure describes a state that
// persists, so it stays up until that state clears.
interface SyncToast {
  message: string
  action?: () => void
  actionLabel?: string
  kind?: 'failure' | 'offer'
  staysUp?: boolean
}
let unmounted = false
const syncToast = ref<SyncToast | null>(null)
const syncNotification = useNotification(() => { syncToast.value = null })
// A notice lies on top of the title of that list, and of what closes it.
const { isShown: isListShown } = useLeftAnswers()
watch(isListShown, (isShown) => { if (isShown && syncToast.value?.staysUp) dismissSyncToast() })

function showSyncToast(message: string, action?: () => void, options: Omit<SyncToast, 'message' | 'action'> = {}) {
  syncToast.value = { message, action, ...options }
  const failure = options.kind === 'failure'
  syncNotification.show({
    text: message,
    variant: failure ? 'critical' : 'accent',
    duration: action || failure || options.staysUp ? 0 : 3000,
    actions: action ? [{ text: options.actionLabel ?? 'Bijwerken', onClick: action }] : undefined,
    keepOpen: failure,
  })
}

function dismissSyncToast() {
  syncToast.value = null
  syncNotification.dismiss()
}

function formatActiveSectionMessage(fieldLabels: string[]): string {
  if (fieldLabels.length === 1) {
    return `Een collega heeft een wijziging gemaakt in '${fieldLabels[0]}'`
  }
  return `Een collega heeft ${fieldLabels.length} wijzigingen gemaakt in deze sectie`
}

function formatBackgroundMessage(sectionLabels: string[]): string {
  if (sectionLabels.length === 0) {
    return 'Bijgewerkt door een collega'
  }
  if (sectionLabels.length === 1) {
    return `Sectie '${sectionLabels[0]}' bijgewerkt door een collega`
  }
  if (sectionLabels.length === 2) {
    return `Secties '${sectionLabels[0]}' en '${sectionLabels[1]}' bijgewerkt door een collega`
  }
  return `${sectionLabels.length} secties bijgewerkt door een collega`
}

// Inline name editing
const editingName = ref(false)
const editName = ref('')
// focus() on the host delegates to the inner input (public NLDD API); select()
// has no host equivalent, so it reaches into the shadow root defensively.
const nameInput = ref<HTMLElement | null>(null)
const nameHeading = ref<HTMLElement | null>(null)
const NAME_SAVE_FAILED = 'De naam is niet opgeslagen. Probeer het opnieuw.'

function onEditNameInput(event: Event) {
  editName.value = (event as CustomEvent).detail?.value ?? (event.target as HTMLInputElement).value
}

// Delete confirmation modal
const deleteModalOpen = ref(false)
const deleteConfirmInput = ref('')

function onDeleteConfirmInput(event: Event) {
  deleteConfirmInput.value = (event as CustomEvent).detail?.value ?? (event.target as HTMLInputElement).value
}

// show/hide are optional: they only exist once the custom element is upgraded
// (not in jsdom unit tests).
type ModalDialogElement = HTMLElement & { show?: () => void; hide?: () => void }
const deleteDialogRef = ref<ModalDialogElement | null>(null)

watch(deleteModalOpen, (open) => {
  if (open) {
    deleteDialogRef.value?.show?.()
  } else {
    deleteDialogRef.value?.hide?.()
  }
})

// The ordinary save, or the document that everybody writes in where there is
// one. That is decided before the form is on screen, and the form keeps it.
const ordinarySave = createApiPersistence(props.assessmentId)
const sharedDocument = shallowRef<DocPersistence>()
const saving = computed(() => sharedDocument.value ?? ordinarySave)
const sync = computed(() => saving.value.sync)
const conflictState = computed(() => saving.value.conflictState)
/** Gives the ordinary save what an earlier page of this tab did not get into the document. */
let handOver: (() => void) | undefined
const formPersistence = computed(() => ({
  ...saving.value,
  prepareExport,
  snapshotBaseline() {
    handOver?.()
    saving.value.snapshotBaseline!()
  },
}))

const { mayWrite, closed, close, refused: onForbidden } = useAssessmentAccess({
  assessmentId: props.assessmentId,
  assessment,
  live,
  isPollFailing: () => collaborationStore.syncFailing,
  isFollowed: () => sharedDocument.value !== undefined,
  tell: (message) => showSyncToast(message, undefined, { staysUp: true }),
  onAllowed: () => sharedDocument.value!.reopen(),
  onClosed: (isDeleted) => {
    sharedDocument.value!.giveUp(isDeleted)
    collaborationStore.stopPolling()
    dismissSyncToast()
  },
})
const closedHeading = ref<HTMLElement | null>(null)
// The section has to draw it first.
watch(closedHeading, async (heading) => {
  await nextTick()
  heading?.focus()
})
const isReadonly = computed(() => (sharedDocument.value ? !mayWrite.value : !canEdit.value))
useLiveRefresh(live, computed(() => sync.value.knownVersion.value), () => sync.value.waitForSaveComplete())

const { changed: onOtherAnswer, announcement: otherAnswerAnnouncement } = useOtherAnswers({
  namesAt: (instanceId) => live.peopleAt(instanceId).map((person) => person.name),
  placeOf: (instanceId) => buttonFor(instanceId)?.parentElement,
  questionOf,
  isText: (instanceId) =>
    taskIsOfTaskType(taskStore.taskById(parseInstanceId(instanceId).taskId), 'open_text'),
})

useLostFocus({
  containerRef: formContainerRef,
  isShared: () => sharedDocument.value !== undefined,
  isReadonly: () => isReadonly.value,
})

const hasStarted = ref(false)
function onStarted() {
  live.formStarted()
  hasStarted.value = true
}

const NOTHING: ReadonlySet<string> = new Set()
useAnswersToCheck({
  containerRef: formContainerRef,
  toCheck: computed(() => {
    // Before the form has started no question has a name.
    if (!hasStarted.value || !sharedDocument.value) return NOTHING
    // A question that is hidden gets its mark once it shows again.
    const shown = [...sharedDocument.value.toCheck.value]
      .filter((instanceId) => shouldShowTask(parseInstanceId(instanceId).taskId, instanceId, taskStore, answerStore))
    return shown.length > 0 ? new Set(shown) : NOTHING
  }),
  lineOf: (instanceId) => buttonFor(instanceId)?.closest('.form-field__footer, .comment-field-row'),
  questionOf,
  stepOf: (instanceId) => getPlainTextWithoutDefinitions(
    taskStore.getTaskByIdFromNamespace(taskStore.activeNamespace, taskStore.getRootTaskId(instanceId))?.task ?? ''),
  isCovered: isListShown,
  onChecked: (instanceId) => sharedDocument.value?.checked(instanceId),
})

async function openSharedDocument(loaded: AssessmentInstance, form: FormType) {
  const opened = await openDocument({
    assessmentId: props.assessmentId,
    form,
    live,
    loaded,
    tell: showSyncToast,
    onOtherAnswer,
    mayWrite: () => mayWrite.value,
    onForbidden,
  })
  if (!opened) return
  if (opened.persistence === null) {
    handOver = opened.handOver
    if (opened.reason === 'reload') offerReload(NEW_VERSION, true)
    else if (opened.reason && !['forbidden', 'session'].includes(opened.reason)) showSyncToast(NOT_TOGETHER, undefined, { staysUp: true })
  } else if (unmounted) {
    opened.persistence.close()
  } else {
    sharedDocument.value = opened.persistence
  }
}

const NEW_VERSION = 'Er is een nieuwe versie van Invulhulpen.'
const NOT_TOGETHER = 'Samen in hetzelfde antwoord typen kan nu niet in dit assessment. Je antwoorden worden wel opgeslagen.'
const NO_ROOM = 'Je browser heeft geen ruimte om je tekst te bewaren.'

function offerReload(why: string, isKept: boolean) {
  const what = isKept
    ? 'Laad de pagina opnieuw, je tekst blijft bewaard.'
    : `${NO_ROOM} Kopieer eerst wat je wilt bewaren en laad daarna de pagina opnieuw.`
  showSyncToast(`${why} ${what}`, () => reloadPage(isKept), { actionLabel: 'Opnieuw laden', kind: 'failure' })
}

/** The document does not take anything any more, and a new page finds another way. */
const documentStop = computed(() => {
  const stopped = sharedDocument.value?.status.value.stopped
  return stopped === 'reload' || stopped === 'document-unavailable' ? stopped : null
})
const keepsText = computed(() => sharedDocument.value?.status.value.kept !== false)

// An export names the version it was made from. Finding that version saves,
// closes and may fetch, and an export must not wait on a server that is slow
// to answer: after this long it goes out without a version.
const EXPORT_VERSION_TIMEOUT_MS = 5_000
const WHY_NO_VERSION: Record<Extract<ExportVersion, { reason: string }>['reason'], string> = {
  unsaved: 'Je laatste wijzigingen zijn nog niet opgeslagen. Ze staan wel in de export.',
  unanswered: 'De server gaf niet op tijd antwoord. Probeer het later opnieuw.',
  failed: 'Het versienummer kon niet worden opgehaald. Probeer het later opnieuw.',
  behind: 'Dit assessment is intussen ergens anders gewijzigd. Die wijziging staat niet in de export.',
  reload: 'Dit assessment is ergens anders gewijzigd. Je ziet dat pas als je de pagina opnieuw laadt. Exporteer daarna nog een keer.',
  changed: 'Er wordt nu veel gewijzigd in dit assessment. Probeer het straks opnieuw.',
  none: 'Er is nog geen versie met precies deze inhoud. Na de volgende wijziging in dit assessment staat het versienummer er wel in.',
}
const exportNotification = useNotification()

// The version holds everything that is stored, and no file has the answer to
// a question that is not shown. Only the JSON file keeps an answer that has no
// place in the form at all.
function leavesOutAnswers(format: ExportFormat): boolean {
  return Object.entries(answerStore.answers[taskStore.activeNamespace]).some(([fieldId, answer]) =>
    hasValue(answer.value) && !isShown(fieldId) && (format !== 'json' || !!taskStore.getInstanceById(fieldId)))
}

// A button shows that it is busy, and an item of a menu that has closed again
// cannot. Most exports are done before this.
const SHOW_WAITING_AFTER_MS = 1_000
let waitingNotice: ReturnType<typeof setTimeout> | undefined

function stopWaitingNotice() {
  clearTimeout(waitingNotice)
  waitingNotice = undefined
}

function download(format: ExportFormat, exportAs: (format: ExportFormat) => Promise<void>) {
  waitingNotice ??= setTimeout(
    () => exportNotification.show({ text: 'Export wordt voorbereid', duration: 0 }),
    SHOW_WAITING_AFTER_MS,
  )
  void exportAs(format)
}

// There is no file for a reader who has left by the time the version is found,
// because the stores then hold the page they went to.
async function prepareExport(format: ExportFormat): Promise<PreparedExport | null> {
  exportNotification.dismiss()
  const search = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const found = await Promise.race([
    sync.value.versionForExport(
      search.signal,
      // A message about a failure stays up for as long as the failure does.
      () => { if (syncToast.value?.kind !== 'failure') showSyncToast('Informatie bijgewerkt') },
    ).catch((): ExportVersion => ({ reason: 'failed' })),
    new Promise<ExportVersion>((resolve) => {
      timer = setTimeout(() => resolve({ reason: 'unanswered' }), EXPORT_VERSION_TIMEOUT_MS)
    }),
  ])
  clearTimeout(timer!)
  search.abort()
  stopWaitingNotice()
  exportNotification.dismiss()
  if (unmounted || !sync.value.ownsStores()) return null
  if ('reason' in found) {
    return {
      report: () => exportNotification.show({
        text: 'Deze export heeft geen versienummer',
        supportingText: WHY_NO_VERSION[found.reason],
        variant: 'warning',
      }),
    }
  }
  const { stamp } = found
  if (!leavesOutAnswers(format)) return { stamp }
  return {
    stamp,
    report: () => exportNotification.show({
      text: `Niet alles uit versie ${stamp.version} staat in de export`,
      supportingText: 'Deze versie bevat ook antwoorden op vragen die niet meer getoond worden. Die staan niet in de export.',
      variant: 'accent',
    }),
  }
}

function handleConflictResolve(resolutions: Map<string, 'mine' | 'theirs'>) {
  conflictState.value.resolve(resolutions)
}

// Guard against the remote-change watcher firing during initial load, before knownVersion is populated from the
// server. Otherwise the first poll would falsely detect a "remote change" and trigger a merge cycle.
const syncReady = ref(false)

// Dismiss any lingering sync-toast when the conflict dialog opens — prevents showing the [Overnemen] prompt
// alongside the dialog, which is confusing (both ask the user to act on overlapping data).
watch(() => conflictState.value.active, (active) => {
  if (active) dismissSyncToast()
})

// The offer to update goes with what it held back. A save can drop that without
// the button being used: a refused one takes the whole state of the server in.
watch(() => sync.value.heldBackDropped.value, () => {
  if (syncToast.value?.kind === 'offer') dismissSyncToast()
})

// Watch for remote changes via sync polling
watch(
  [() => collaborationStore.assessmentVersion, () => collaborationStore.assessmentUpdatedAt],
  async ([polledVersion, polledUpdatedAt]) => {
    if (!syncReady.value) return
    if (!polledVersion || !assessment.value) return
    const { knownVersion, knownUpdatedAt } = sync.value
    if (polledVersion === knownVersion.value && polledUpdatedAt === knownUpdatedAt.value) return

    // "Self" means this account, not this tab: a newer version can come from another
    // tab or device and has to be fetched like a colleague's, or the next save here
    // overwrites it while passing the version check.
    const alreadyHeld = knownVersion.value !== undefined && polledVersion <= knownVersion.value
    if (alreadyHeld && (collaborationStore.lastModifiedBySelf || sharedDocument.value)) {
      if (polledUpdatedAt) {
        knownUpdatedAt.value = polledUpdatedAt
      }
      return
    }

    const ns = taskStore.activeNamespace
    const activeSectionId = taskStore.currentRootTaskId[ns]
    const result = await sync.value.handleRemoteChange(activeSectionId)

    if (result.activeSectionChanges.length > 0) {
      // Capture changeId so this closure ignores stale clicks after newer deferred changes arrive
      const changeId = result.changeId
      const message = formatActiveSectionMessage(result.activeSectionFieldLabels)
      showSyncToast(message, async () => {
        const outcome = await sync.value.applyDeferredChanges(changeId)
        dismissSyncToast()
        if (outcome === 'merged') {
          showSyncToast('Informatie bijgewerkt')
        }
        // 'conflict' outcome opens ConflictResolutionDialog automatically; 'stale' is silently ignored.
      }, { kind: 'offer' })
    } else if (result.backgroundMerged > 0) {
      showSyncToast(formatBackgroundMessage(result.backgroundSectionLabels))
    }
  },
)

// Apply deferred changes when navigating away from the active section
watch(
  () => taskStore.currentRootTaskId[taskStore.activeNamespace],
  () => {
    if (sync.value.hasDeferredChanges()) {
      sync.value.applyDeferredOnNavigate()
      dismissSyncToast()
    }
  },
)

// Map assessment_type to FormType enum
const assessmentTypeMap: Record<string, FormType> = {
  prescan: FormType.PRE_SCAN,
  dpia: FormType.DPIA,
  iama: FormType.IAMA,
}

/** The document got answers that this form cannot show. A new page finds another way to save. */
const isReplaced = computed(() => sharedDocument.value?.isUnfit.value === true)
const replacedHeading = ref<HTMLElement | null>(null)
watch(isReplaced, async () => {
  collaborationStore.stopPolling()
  await nextTick()
  replacedHeading.value?.focus()
})

// Navigation: back goes to project detail
const navigationFunctions: NavigationFunctions = {
  goToLanding: () => {
    if (assessment.value) router.push(`/project/${assessment.value.projectId}`)
  },
  goToPreScanDPIA: () => {},
  goToDPIA: () => {},
}

async function loadQuestions() {
  if (schemaStore.isInitialized) return
  const [preScanModule, dpiaModule, iamaModule] = await Promise.all([
    import('../../../../sources/generated/PreScanDPIA.json'),
    import('../../../../sources/generated/DPIA.json'),
    import('../../../../sources/generated/IAMA.json'),
  ])
  schemaStore.init({ preScan: preScanModule.default, dpia: dpiaModule.default, iama: iamaModule.default })
}

/** Nobody can store what this tab kept of an assessment that this person does not get any more. */
async function leaveWhatIsKept(e: unknown) {
  const status = e instanceof ApiError ? e.status : undefined
  if (status !== 403 && status !== 404) return
  const isListed = await leaveKeptWork(
    { assessmentId: props.assessmentId, live, tell: showSyncToast, onOtherAnswer, onForbidden },
    status === 404 ? 'deleted' : 'forbidden',
    async () => {
      await loadQuestions()
      // The stores can be of another form by then.
      return !unmounted
    },
  ).catch((error) => console.error('Failed to list what this tab kept:', error))
  if (isListed) close(status)
}

onMounted(async () => {
  try {
    // Reset stores to clear state from any previously opened assessment
    taskStore.reset()
    answerStore.reset()
    calculationStore.reset()

    assessment.value = await assessmentsApi.get(props.assessmentId)
    // By now the reader may have left for another page, which must not get
    // this view's back link or its polling.
    if (unmounted) return
    // The back target is only known once the assessment (and its projectId) loads.
    useBackLink().set({ text: 'Project', to: `/project/${assessment.value.projectId}` })

    await loadQuestions()

    const namespace = assessmentTypeMap[assessment.value.assessmentType] || FormType.DPIA
    taskStore.setActiveNamespace(namespace)
    answerStore.setActiveNamespace(namespace)

    // If this is a DPIA with embedded pre-scan answers, initialize the PRE_SCAN
    // task structure and load answers so usePreScanReferences can work.
    if (namespace === FormType.DPIA && assessment.value.state) {
      const loadedState = assessment.value.state as Record<string, unknown>
      // Support both new `_prescanAnswers` field and old `answers.prescan` format
      const prescanAnswers = (loadedState._prescanAnswers
        ?? (loadedState.answers as Record<string, unknown>)?.[FormType.PRE_SCAN]) as Record<string, unknown> | undefined
      if (prescanAnswers && Object.keys(prescanAnswers).length > 0) {
        const preScanSchema = schemaStore.getSchema(FormType.PRE_SCAN)
        if (preScanSchema && !taskStore.isInitialized[FormType.PRE_SCAN]) {
          const prevNamespace = taskStore.activeNamespace
          taskStore.setActiveNamespace(FormType.PRE_SCAN)
          answerStore.setActiveNamespace(FormType.PRE_SCAN)
          taskStore.init(preScanSchema.tasks)
          // These bypass applyStateToStores, so they need the same key and
          // image check and option values every other loaded answer gets.
          answerStore.answers[FormType.PRE_SCAN] = migrateOptionValueAnswers(
            sanitizeAnswers(prescanAnswers).answers as any,
            taskStore.flatTasks[FormType.PRE_SCAN],
          )
          taskStore.setActiveNamespace(prevNamespace)
          answerStore.setActiveNamespace(prevNamespace)
        }
      }
    }
    // Load comments and sync state
    await Promise.all([
      collaborationStore.load(props.assessmentId),
      openSharedDocument(assessment.value, namespace),
    ])
    if (unmounted) return
    // Now that knownVersion is populated, it's safe to enable the remote-change watcher
    syncReady.value = true
    collaborationStore.startPolling()
    void live.connect()
  } catch (e: any) {
    if (!assessment.value) await leaveWhatIsKept(e)
    if (!closed.value) error.value = e.message
  } finally {
    loading.value = false
  }
})

// A failed save and a stalled sync are both states, not events: report them only
// once they persist (the thresholds live in ApiPersistence and the collaboration
// store), and clear the message the moment they resolve. Saving wins, because
// unsaved work outranks missing updates.
watch(
  [
    () => sync.value.saveFailing.value,
    () => collaborationStore.syncFailing,
    () => collaborationStore.commentActionError,
    documentStop,
    keepsText,
  ],
  ([saveFailing, syncFailing, commentActionError, stopped, isKept]) => {
    if (stopped) {
      offerReload(stopped === 'reload' ? NEW_VERSION : 'Opslaan lukt nu niet.', isKept)
    } else if (saveFailing) {
      showSyncToast(
        `Geen verbinding met de server. Opslaan lukt even niet, we proberen het opnieuw.${isKept ? '' : ` ${NO_ROOM} Sluit dit tabblad niet.`}`,
        () => { sync.value.retrySaveNow() },
        { actionLabel: 'Opnieuw proberen', kind: 'failure' },
      )
    } else if (commentActionError) {
      // A comment action is something the user just clicked, so it outranks the passive
      // "you may be missing updates" notice below.
      showSyncToast(
        commentActionError.message,
        commentActionError.retryable ? () => { collaborationStore.retryCommentAction() } : undefined,
        { actionLabel: 'Opnieuw proberen', kind: 'failure' },
      )
    } else if (syncFailing) {
      showSyncToast(
        'Geen verbinding met de server. Je ziet mogelijk niet de laatste wijzigingen van anderen.',
        undefined,
        { kind: 'failure' },
      )
    } else if (syncToast.value?.kind === 'failure') {
      dismissSyncToast()
    }
  },
)

const releasePage = holdPage(() => sync.value.hasUnsavedChanges.value)

onUnmounted(() => {
  unmounted = true
  sharedDocument.value?.close()
  stopWaitingNotice()
  releasePage()
  collaborationStore.reset()
  clearCommentDrafts()
})

const namespace = computed(() =>
  assessment.value ? assessmentTypeMap[assessment.value.assessmentType] || FormType.DPIA : FormType.DPIA,
)

const assessmentTypeLabel = computed(() =>
  assessment.value?.assessmentType === 'dpia' ? 'DPIA'
    : assessment.value?.assessmentType === 'iama' ? 'IAMA'
    : 'Pre-scan DPIA'
)

const displayName = computed(() => {
  if (!assessment.value) return ''
  const name = assessment.value.name
  const label = assessmentTypeLabel.value
  // If name already starts with the type label, show as-is
  if (name.startsWith(label)) return name
  return `${label}: ${name}`
})

usePageTitle(displayName)

// Name editing
// Extract the custom part of the name (without type prefix)
const customNamePart = computed(() => {
  if (!assessment.value) return ''
  const name = assessment.value.name
  const label = assessmentTypeLabel.value
  // Strip the type prefix if present
  if (name.startsWith(label)) {
    const rest = name.slice(label.length).replace(/^[\s:]+/, '')
    return rest
  }
  return name
})

const startEditName = async () => {
  editName.value = customNamePart.value
  editingName.value = true
  await nextTick()
  await focusWhenReady(nameInput.value)
  nameInput.value?.shadowRoot?.querySelector('input')?.select()
}

// The menu item that started the edit sits in the toolbar's own overflow menu,
// out of reach, so focus goes to the heading that shows the name.
async function stopEditName() {
  editingName.value = false
  if (syncToast.value?.message === NAME_SAVE_FAILED) dismissSyncToast()
  await nextTick()
  nameHeading.value?.focus()
}

const cancelName = () => stopEditName()

const saveName = async () => {
  const trimmed = editName.value.trim()
  // Build full name: type label + optional custom part
  const newName = trimmed ? `${assessmentTypeLabel.value}: ${trimmed}` : assessmentTypeLabel.value
  if (newName === assessment.value!.name) {
    await stopEditName()
    return
  }
  try {
    const updated = await assessmentsApi.rename(props.assessmentId, newName)
    assessment.value = { ...assessment.value!, ...updated }
  } catch {
    // The field stays open with what was typed, so saving again is one press away.
    showSyncToast(NAME_SAVE_FAILED, undefined, { kind: 'failure' })
    return
  }
  await stopEditName()
}

// Overflow-menu actions (nldd-menu closes itself on item activation)
const handleVersionHistory = () => {
  router.push(`/assessment/${props.assessmentId}/versies`)
}

const isOwner = computed(() => assessment.value?.role === 'owner')

const openDeleteModal = () => {
  deleteModalOpen.value = true
}

const confirmDelete = async () => {
  if (!assessment.value) return
  await assessmentsApi.delete(props.assessmentId)
  deleteModalOpen.value = false
  router.push(`/project/${assessment.value.projectId}`)
}
</script>

<template>
  <div class="assessment-editor">
  <nldd-simple-section v-if="loading">
    <p role="status">Assessment laden...</p>
  </nldd-simple-section>

  <nldd-simple-section v-else-if="error"  role="alert">
    <h1>Foutmelding</h1>
    <p>{{ error }}</p>
    <nldd-button
      appearance="accent-transparent"
      size="xs"
      start-icon="arrow-left"
      text="Terug naar project"
      @click="assessment ? router.push(`/project/${assessment.projectId}`) : router.push('/projecten')"
    ></nldd-button>
  </nldd-simple-section>

  <nldd-simple-section v-else-if="closed">
    <h1 ref="closedHeading" tabindex="-1">{{ closed.title }}</h1>
    <p>{{ closed.text }}</p>
    <nldd-button appearance="primary" text="Naar je projecten" @click="router.push('/projecten')"></nldd-button>
  </nldd-simple-section>

  <nldd-simple-section v-else-if="isReplaced">
    <h1 ref="replacedHeading" tabindex="-1">De antwoorden zijn vervangen</h1>
    <p>
      De antwoorden in dit assessment zijn vervangen, bijvoorbeeld door een eerdere versie. Laad de pagina opnieuw om ze te zien.
      <template v-if="keepsText">Wat je nog niet had opgeslagen, blijft bewaard.</template>
    </p>
    <nldd-button appearance="primary" text="Opnieuw laden" @click="reloadPage(keepsText)"></nldd-button>
  </nldd-simple-section>

  <template v-else-if="assessment">
    <div ref="formContainerRef" class="assessment-editor__form" @focusout="sharedDocument?.leftField()">
      <FormSaving :persistence="formPersistence" :hostWrites="sharedDocument?.hostWrites">
        <Form
          :navigation="navigationFunctions"
          :contentInert="isReadonly"
          :namespace="namespace"
          :validData="schemaStore.getSchema(namespace)"
          :showBanner="false"
          :showNavHeader="false"
          :showFileActions="false"
          :autoStart="true"
          :commentedRootTaskIds="commentedRootTaskIds"
          :presentInRootTasks="live.enabled ? presentInRootTasks : undefined"
          :headingLevel="2"
          @started="onStarted"
        >
          <template #header="{ tocCollapsed, tocOpen, toggleToc, exportAs }">
          <!-- The toolbar is the one thing at the end of the title line; its
               overflow menu holds the assessment actions, so there is no kebab
               of our own beside it. -->
          <nldd-title v-if="!editingName" size="display-3">
            <h1 ref="nameHeading" tabindex="-1">{{ displayName }}</h1>
            <nldd-toolbar slot="end" size="sm" accessible-label="Assessmentacties">
              <!-- Only while the contents are folded into their sheet is there
                   something to open; with the sidebar in view this would open
                   what is already open. The item is mounted as a whole or not at
                   all, so the toolbar can move it into the overflow menu when the
                   row runs out of room. Lowest priority: first to give up its
                   place in the row. -->
              <nldd-toolbar-item v-if="tocCollapsed" slot="end" priority="1">
                <nldd-button
                  appearance="accent-transparent"
                  size="sm"
                  start-icon="bullet-list"
                  text="Stappen"
                  popup-type="dialog"
                  :expanded="tocOpen || undefined"
                  @click="toggleToc"
                ></nldd-button>
                <nldd-menu-item slot="overflow" icon="bullet-list" text="Stappen"
                  @select="toggleToc"></nldd-menu-item>
              </nldd-toolbar-item>
              <template v-if="canEdit">
                <nldd-menu-item slot="overflow" text="Naam bewerken" icon="pencil" @select="startEditName"></nldd-menu-item>
                <nldd-menu-divider slot="overflow"></nldd-menu-divider>
              </template>
              <nldd-menu-item slot="overflow" text="Versiegeschiedenis" @select="handleVersionHistory"></nldd-menu-item>
              <nldd-menu-divider slot="overflow"></nldd-menu-divider>
              <nldd-menu-item slot="overflow" text="Download als PDF" @select="download('pdf', exportAs)"></nldd-menu-item>
              <nldd-menu-item slot="overflow" text="Download als JSON" @select="download('json', exportAs)"></nldd-menu-item>
              <nldd-menu-item slot="overflow" text="Download als Markdown" @select="download('markdown', exportAs)"></nldd-menu-item>
              <template v-if="isOwner">
                <nldd-menu-divider slot="overflow"></nldd-menu-divider>
                <nldd-menu-item slot="overflow" text="Assessment verwijderen" destructive @select="openDeleteModal"></nldd-menu-item>
              </template>
            </nldd-toolbar>
          </nldd-title>
          <div v-else>
            <nldd-form-field :label="`Naam van deze ${assessmentTypeLabel}`">
              <nldd-text-field
                ref="nameInput"
                :value="editName"
                @input="onEditNameInput"
                @keydown.enter="saveName"
                @keydown.escape.stop="cancelName"
              ></nldd-text-field>
            </nldd-form-field>
            <nldd-spacer size="12"></nldd-spacer>
            <nldd-button-group>
              <nldd-button appearance="primary" text="Opslaan" @click="saveName"></nldd-button>
              <nldd-button appearance="accent-transparent" text="Annuleer" @click="cancelName"></nldd-button>
            </nldd-button-group>
          </div>
          <nldd-spacer size="16"></nldd-spacer>

          <!-- Who else has this assessment open. The row keeps its place
               while live samenwerken is on, with or without colleagues: one
               who arrives cannot move the field you are typing in. Names as
               text, and the whole list behind the button: an avatar gives its
               name to a mouse only. -->
          <template v-if="live.enabled">
            <!-- min-height: what the button takes, in rem because the button
                 grows with the text size. -->
            <nldd-container min-height="2.125rem" vertical-alignment="center" horizontal-alignment="left">
              <nldd-button v-if="colleagues.length > 0 || colleaguesFocused || colleaguesListOpen"
                appearance="neutral-transparent" size="sm"
                start-icon="person-2" single-line max-width="100%" popup-type="dialog"
                :text="`Ook aanwezig: ${colleagueNames || 'niemand'}`"
                @focusin="colleaguesFocused = true" @focusout="onColleaguesFocusOut">
                <!-- Built as the list behind the "+N" of an avatar group, so
                     the two read as one thing. -->
                <nldd-popover slot="popup" accessible-label="Ook aanwezig"
                  @open="colleaguesListOpen = true" @close="colleaguesListOpen = false">
                  <nldd-page landmarks="region" sticky-header>
                    <nldd-top-title-bar slot="header" text="Ook aanwezig" heading-level="2"
                      dismiss-text="Sluit"></nldd-top-title-bar>
                    <nldd-container padding-inline="16" padding-block="8">
                      <nldd-text v-if="colleagues.length === 0"><p>Er is nu niemand anders aanwezig.</p></nldd-text>
                      <nldd-list v-else dividers="never">
                        <nldd-list-item v-for="person in colleagues" :key="person.id" size="sm">
                          <nldd-cell width="fit-content">
                            <nldd-avatar size="32" decorative :name.attr="person.name"></nldd-avatar>
                          </nldd-cell>
                          <nldd-spacer-cell size="8"></nldd-spacer-cell>
                          <!-- In the slot: the attribute would read ** in a
                               name as bold. -->
                          <nldd-text-cell width="full"><p>{{ person.name }}</p></nldd-text-cell>
                        </nldd-list-item>
                      </nldd-list>
                    </nldd-container>
                  </nldd-page>
                </nldd-popover>
              </nldd-button>
            </nldd-container>
            <nldd-spacer size="16"></nldd-spacer>
          </template>
          <p v-if="live.enabled" class="sr-only" role="status" aria-live="polite">{{ presenceAnnouncement }}</p>
          <p v-if="sharedDocument" class="sr-only" role="status" aria-live="polite">{{ otherAnswerAnnouncement }}</p>

          <template v-if="assessment.role === 'viewer' || assessment.role === 'commenter'">
            <nldd-banner
              variant="accent"
              :text="assessment.role === 'viewer'
                ? 'Je hebt alleen leesrechten op deze assessment.'
                : 'Je kunt opmerkingen plaatsen maar niet het formulier bewerken.'"
            ></nldd-banner>
            <nldd-spacer size="16"></nldd-spacer>
          </template>

          <template v-if="hiddenCommentFields.length > 0">
            <nldd-banner
              variant="accent"
              icon="comment"
              text="Opmerkingen bij vragen die nu niet getoond worden"
              supporting-text="Een ander antwoord verbergt deze vragen, of ze hoorden bij een onderdeel dat is verwijderd."
            >
              <nldd-button-group slot="actions">
                <nldd-button
                  v-for="field in hiddenCommentFields"
                  :key="field.fieldId"
                  appearance="neutral-tinted"
                  size="sm"
                  start-icon="comment"
                  :text="field.question"
                  :accessible-label="`Opmerkingen bij: ${field.question}`"
                  @click="openCommentCard(field.fieldId, $event.currentTarget, field.question)"
                ></nldd-button>
              </nldd-button-group>
            </nldd-banner>
            <nldd-spacer size="16"></nldd-spacer>
          </template>

          </template>
        </Form>
      </FormSaving>
    </div>

    <!-- anchorElement, not `anchor`: the element an `anchor` id names becomes a
         toggle for the popover, which would close the card the button opens. -->
    <Teleport to="body">
      <nldd-popover ref="commentCard" class="comment-card" :anchorElement.prop="cardAnchor"
        placement="bottom-end" width="var(--primitives-area-480)" :accessible-label="cardLabel"
        @open="onCommentCardOpen" @close="onCommentCardClose">
        <!-- Keyed: going straight from one question to the next must not carry
             a draft or the resolved filter along. -->
        <CommentCard
          v-if="cardFieldId"
          :key="cardFieldId"
          :role="assessment.role || 'viewer'"
          :fieldId="cardFieldId"
          :question="cardQuestion"
          @close="closeCommentCard"
        />
      </nldd-popover>
    </Teleport>
  </template>

  <!-- Conflict resolution modal -->
  <ConflictResolutionDialog
    :active="conflictState.active"
    :fields="conflictState.fields"
    @resolve="handleConflictResolve"
  />

  <!-- Delete confirmation modal -->
  <nldd-modal-dialog
    ref="deleteDialogRef"
    variant="alert"
    text="Weet je zeker dat je deze assessment wilt verwijderen?"
    @close="deleteModalOpen = false; deleteConfirmInput = ''"
  >
    <!-- The safe way out is the primary action; the destructive action is the
         secondary one (NLDD design guideline). -->
    <nldd-button slot="actions" appearance="primary" text="Annuleer"
      @click="deleteModalOpen = false; deleteConfirmInput = ''"></nldd-button>
    <nldd-button slot="actions" appearance="destructive" text="Assessment verwijderen"
      :disabled="deleteConfirmInput !== 'VERWIJDEREN' || undefined"
      @click="confirmDelete"></nldd-button>
    <p>De assessment <strong>{{ displayName }}</strong> wordt permanent verwijderd. Alle ingevulde antwoorden en versiegeschiedenis gaan verloren. Deze actie kan niet ongedaan worden gemaakt.</p>
    <p>Typ <strong>VERWIJDEREN</strong> om te bevestigen</p>
    <nldd-text-field
      accessible-label="Typ VERWIJDEREN om te bevestigen"
      :value="deleteConfirmInput"
      @input="onDeleteConfirmInput"
    ></nldd-text-field>
  </nldd-modal-dialog>
  </div>
</template>
