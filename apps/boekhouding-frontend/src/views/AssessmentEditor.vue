<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import {
  Form,
  FormType,
  useSchemaStore,
  useTaskStore,
  useAnswerStore,
  useCalculationStore,
  exportToJson,
  exportToMarkdown,
  exportToPdf,
  PERSISTENCE_KEY,
  FOLLOW_UP_KEY,
  applySourceForm,
  migrateStateV1toV2,
  normalizeToState,
  type AssessmentState,
  type NavigationFunctions,
  type FollowUpAction,
} from '@overheid-assessment/core'
import { assessments as assessmentsApi, type AssessmentInstance, type AssessmentLink } from '../api'
import { startLinked } from '../utils/startLinked'
import { createApiPersistence } from '../ApiPersistence'
import { IconArrowLeft, IconDotsVertical } from '@tabler/icons-vue'
import AppHeader from '../components/AppHeader.vue'
import LinkAssessmentsDialog from '../components/LinkAssessmentsDialog.vue'
import ConflictResolutionDialog from '../components/ConflictResolutionDialog.vue'
import CommentBadge from '../components/CommentBadge.vue'
import CommentPanel from '../components/CommentPanel.vue'
import { useCollaborationStore } from '../stores/collaboration'
import { useFieldCommentIndicators } from '../composables/useFieldCommentIndicators'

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
const isReadonly = computed(() => !canEdit.value)

// Comment system
const collaborationStore = useCollaborationStore()
const commentPanelOpen = ref(false)
const activeCommentFieldId = ref<string | null>(null)
const formContainerRef = ref<HTMLElement | null>(null)

const canComment = computed(() =>
  assessment.value?.role === 'commenter' || assessment.value?.role === 'editor' || assessment.value?.role === 'owner',
)

useFieldCommentIndicators(formContainerRef, (fieldId) => {
  activeCommentFieldId.value = fieldId
  commentPanelOpen.value = true
}, canComment)

function toggleCommentPanel() {
  commentPanelOpen.value = !commentPanelOpen.value
  if (!commentPanelOpen.value) {
    activeCommentFieldId.value = null
  }
}

// Sync toast state
interface SyncToast {
  message: string
  action?: () => void
  actionLabel?: string
  // Failure toasts describe a state that persists, so they stay up until it
  // clears instead of vanishing after three seconds.
  kind?: 'failure'
}
const syncToast = ref<SyncToast | null>(null)
let syncToastTimer: ReturnType<typeof setTimeout> | null = null

function showSyncToast(message: string, action?: () => void, options: Omit<SyncToast, 'message' | 'action'> = {}) {
  if (syncToastTimer) clearTimeout(syncToastTimer)
  syncToast.value = { message, action, ...options }
  if (!action && !options.kind) {
    syncToastTimer = setTimeout(() => { syncToast.value = null }, 3000)
  }
}

function dismissSyncToast() {
  if (syncToastTimer) clearTimeout(syncToastTimer)
  syncToast.value = null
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
const nameInput = ref<HTMLInputElement | null>(null)

// Kebab menu
const menuOpen = ref(false)

// Delete confirmation modal
const deleteModalOpen = ref(false)
const deleteConfirmInput = ref('')
const deleteDialogRef = ref<HTMLDialogElement | null>(null)

watch(deleteModalOpen, (open) => {
  if (open) {
    deleteDialogRef.value?.showModal()
  } else {
    deleteDialogRef.value?.close()
  }
})

// Provide API persistence for this assessment
const { conflictState, sync, ...persistence } = createApiPersistence(props.assessmentId)
provide(PERSISTENCE_KEY, persistence)

function handleConflictResolve(resolutions: Map<string, 'mine' | 'theirs'>) {
  conflictState.resolve(resolutions)
}

// Guard against the remote-change watcher firing during initial load, before knownVersion is populated from the
// server. Otherwise the first poll would falsely detect a "remote change" and trigger a merge cycle.
const syncReady = ref(false)

// Dismiss any lingering sync-toast when the conflict dialog opens — prevents showing the [Overnemen] prompt
// alongside the dialog, which is confusing (both ask the user to act on overlapping data).
watch(() => conflictState.active, (active) => {
  if (active) dismissSyncToast()
})

// Watch for remote changes via sync polling
watch(
  [() => collaborationStore.assessmentVersion, () => collaborationStore.assessmentUpdatedAt],
  async ([polledVersion, polledUpdatedAt]) => {
    if (!syncReady.value) return
    if (!polledVersion || !assessment.value) return
    if (polledVersion === sync.knownVersion.value && polledUpdatedAt === sync.knownUpdatedAt.value) return

    // "Self" means this account, not this tab: a newer version can come from another
    // tab or device and has to be fetched like a colleague's, or the next save here
    // overwrites it while passing the version check.
    const alreadyHeld = sync.knownVersion.value !== undefined && polledVersion <= sync.knownVersion.value
    if (collaborationStore.lastModifiedBySelf && alreadyHeld) {
      if (polledUpdatedAt) {
        sync.knownUpdatedAt.value = polledUpdatedAt
      }
      return
    }

    const ns = taskStore.activeNamespace
    const activeSectionId = taskStore.currentRootTaskId[ns]
    const result = await sync.handleRemoteChange(activeSectionId)

    if (result.activeSectionChanges.length > 0) {
      // Capture changeId so this closure ignores stale clicks after newer deferred changes arrive
      const changeId = result.changeId
      const message = formatActiveSectionMessage(result.activeSectionFieldLabels)
      showSyncToast(message, async () => {
        const outcome = await sync.applyDeferredChanges(changeId)
        dismissSyncToast()
        if (outcome === 'merged') {
          showSyncToast('Informatie bijgewerkt')
        }
        // 'conflict' outcome opens ConflictResolutionDialog automatically; 'stale' is silently ignored.
      })
    } else if (result.backgroundMerged > 0) {
      showSyncToast(formatBackgroundMessage(result.backgroundSectionLabels))
    }
  },
)

// Apply deferred changes when navigating away from the active section
watch(
  () => taskStore.currentRootTaskId[taskStore.activeNamespace],
  () => {
    if (sync.hasDeferredChanges()) {
      sync.applyDeferredOnNavigate()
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

// Navigation: back goes to project detail
const navigationFunctions: NavigationFunctions = {
  goToLanding: () => {
    if (assessment.value) router.push(`/project/${assessment.value.projectId}`)
  },
  goToPreScanDPIA: () => {},
  goToDPIA: () => {},
}

// Linked assessments of the project show their answers next to this one where
// the sources link their questions (pre-view and pre-fill references in
// sources/*.yaml): a pre-scan inside a DPIA, a DPIA inside an IAMA and the
// other way round. Per form type the most recently edited link counts; a link to
// the same type is ignored, so a source never overwrites the open form. A DPIA
// from before links existed carries its pre-scan as a copy (_prescanAnswers, or
// answers.prescan in the oldest format), used when no pre-scan is linked.
// Only a preview: the form works the same without it.
let unmounted = false

const loadLinkedForms = async (current: AssessmentInstance) => {
  // A pre-scan shows no answers of other forms (it is only ever a source).
  if (current.assessmentType === 'prescan') return
  const sources = new Map<FormType, AssessmentState>()
  try {
    const { links } = await assessmentsApi.links(current.id)
    const chosen = new Map<FormType, string>()
    for (const link of links) {
      const sourceNamespace = assessmentTypeMap[link.assessmentType]
      if (link.assessmentType !== current.assessmentType && !chosen.has(sourceNamespace)) {
        chosen.set(sourceNamespace, link.assessmentId)
      }
    }
    // One source that fails to load (deleted meanwhile, a network blip) must not
    // hide the others.
    const loaded = await Promise.allSettled([...chosen.values()].map((id) => assessmentsApi.get(id)))
    for (const result of loaded) {
      if (result.status === 'rejected') {
        console.warn('Linked assessment not loaded:', result.reason)
        continue
      }
      const source = result.value
      if (!source.state) continue
      const migrated = migrateStateV1toV2(source.state as AssessmentState, {}) as unknown as Record<string, unknown>
      sources.set(assessmentTypeMap[source.assessmentType], normalizeToState(migrated, source.assessmentType))
    }
  } catch (e) {
    console.warn('Linked assessment not loaded:', e)
  }

  const state = current.state as Record<string, unknown> | undefined
  const legacyPrescan = (state?._prescanAnswers
    ?? (state?.answers as Record<string, unknown> | undefined)?.[FormType.PRE_SCAN]) as AssessmentState['answers'] | undefined
  if (current.assessmentType === 'dpia' && !sources.has(FormType.PRE_SCAN) && legacyPrescan && Object.keys(legacyPrescan).length > 0) {
    sources.set(FormType.PRE_SCAN, { metadata: { createdAt: '' }, answers: legacyPrescan })
  }

  // The stores belong to whichever assessment is open now; a slow lookup for
  // one that was left behind must not write into them.
  if (unmounted || assessment.value?.id !== current.id) return
  // Start from empty sources, so a link removed via "Koppelen aan…" disappears.
  for (const namespace of Object.values(assessmentTypeMap)) {
    if (namespace !== assessmentTypeMap[current.assessmentType]) answerStore.answers[namespace] = {}
  }
  for (const [sourceNamespace, sourceState] of sources) {
    try {
      applySourceForm(sourceState, sourceNamespace, schemaStore.getSchema(sourceNamespace)!.tasks, taskStore, answerStore)
    } catch (e) {
      console.warn('Linked assessment not loaded:', e)
    }
  }
}

// From the outcome of a pre-scan you go on with a DPIA or an IAMA: the one
// already linked to this pre-scan, or a new one in its group (see startLinked).
// Starting one takes the right to edit; opening a linked one only to read.
const FOLLOW_UPS = [
  { type: FormType.DPIA, assessmentType: 'dpia', label: 'DPIA' },
  { type: FormType.IAMA, assessmentType: 'iama', label: 'IAMA' },
] as const
const prescanLinks = ref<AssessmentLink[]>([])
const followUpBusy = ref(false)
const followUpError = ref<string | null>(null)

const loadPrescanLinks = async (current: AssessmentInstance) => {
  if (current.assessmentType !== 'prescan') return
  try {
    prescanLinks.value = (await assessmentsApi.links(current.id)).links
  } catch (e) {
    // Without the links every button reads "Start"; goFollowUp looks again.
    console.warn('Links of the pre-scan not loaded:', e)
  }
}

// Links come newest first, so this is the most recently edited one.
const linkedFollowUp = (assessmentType: string) =>
  prescanLinks.value.find((link) => link.assessmentType === assessmentType)

const followUpActions = computed<FollowUpAction[]>(() => {
  if (assessment.value?.assessmentType !== 'prescan') return []
  return FOLLOW_UPS
    .filter(({ assessmentType }) => canEdit.value || linkedFollowUp(assessmentType))
    .map(({ type, assessmentType, label }) => ({
      type,
      label: linkedFollowUp(assessmentType) ? `Open gekoppelde ${label}` : `Start ${label}`,
    }))
})

const goFollowUp = async (type: FollowUpAction['type']) => {
  if (followUpBusy.value) return
  const { assessmentType, label } = FOLLOW_UPS.find((followUp) => followUp.type === type)!
  const current = assessment.value!
  followUpBusy.value = true
  followUpError.value = null
  try {
    // The DPIA or IAMA reads this pre-scan as soon as it opens. A reader has
    // nothing to save.
    if (canEdit.value && !(await sync.saveNow())) {
      followUpError.value = 'De pre-scan is nog niet opgeslagen. Probeer het zo opnieuw.'
      return
    }
    // A colleague may have linked one since this page loaded, or removed one.
    prescanLinks.value = (await assessmentsApi.links(current.id)).links
    const linked = linkedFollowUp(assessmentType)
    if (!linked && !canEdit.value) {
      followUpError.value = `Er is geen gekoppelde ${label} meer.`
      return
    }
    const targetId = linked
      ? linked.assessmentId
      : (await startLinked(current.projectId, assessmentType, current.id)).id
    await router.push(`/assessment/${targetId}`)
  } catch (e) {
    console.error('Follow-up from the pre-scan failed:', e)
    followUpError.value = `De ${label} kon niet worden geopend of gestart. Probeer het later opnieuw.`
  } finally {
    followUpBusy.value = false
  }
}

provide(FOLLOW_UP_KEY, { actions: followUpActions, busy: followUpBusy, error: followUpError, go: goFollowUp })

onMounted(async () => {
  try {
    // Reset stores to clear state from any previously opened assessment
    taskStore.reset()
    answerStore.reset()
    calculationStore.reset()

    assessment.value = await assessmentsApi.get(props.assessmentId)

    if (!schemaStore.isInitialized) {
      const [preScanModule, dpiaModule, iamaModule] = await Promise.all([
        import('../../../../sources/generated/PreScanDPIA.json'),
        import('../../../../sources/generated/DPIA.json'),
        import('../../../../sources/generated/IAMA.json'),
      ])
      schemaStore.init({ preScan: preScanModule.default, dpia: dpiaModule.default, iama: iamaModule.default })
    }

    const namespace = assessmentTypeMap[assessment.value.assessmentType] || FormType.DPIA
    taskStore.setActiveNamespace(namespace)
    answerStore.setActiveNamespace(namespace)

    await Promise.all([loadLinkedForms(assessment.value), loadPrescanLinks(assessment.value)])
    // Load comments and sync state
    await collaborationStore.load(props.assessmentId)
    // Now that knownVersion is populated, it's safe to enable the remote-change watcher
    syncReady.value = true
    collaborationStore.startPolling()
  } catch (e: any) {
    error.value = e.message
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
    () => sync.saveFailing.value,
    () => collaborationStore.syncFailing,
    () => collaborationStore.commentActionError,
  ],
  ([saveFailing, syncFailing, commentActionError]) => {
    if (saveFailing) {
      showSyncToast(
        'Geen verbinding met de server. Opslaan lukt even niet, we proberen het opnieuw.',
        () => { sync.retrySaveNow() },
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

function handleBeforeUnload(event: BeforeUnloadEvent) {
  if (!sync.hasUnsavedChanges.value) return
  event.preventDefault()
  // Some browsers still only honour the legacy returnValue.
  event.returnValue = ''
}
window.addEventListener('beforeunload', handleBeforeUnload)

onUnmounted(() => {
  unmounted = true
  window.removeEventListener('beforeunload', handleBeforeUnload)
  collaborationStore.reset()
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
  if (!canEdit.value) return
  editName.value = customNamePart.value
  editingName.value = true
  await nextTick()
  nameInput.value?.focus()
  nameInput.value?.select()
}

const cancelName = () => {
  editingName.value = false
}

const saveName = async () => {
  const trimmed = editName.value.trim()
  // Build full name: type label + optional custom part
  const newName = trimmed ? `${assessmentTypeLabel.value}: ${trimmed}` : assessmentTypeLabel.value
  if (newName === assessment.value!.name) {
    editingName.value = false
    return
  }
  const updated = await assessmentsApi.rename(props.assessmentId, newName)
  assessment.value = { ...assessment.value!, ...updated }
  editingName.value = false
}

// Kebab menu actions
const toggleMenu = () => {
  menuOpen.value = !menuOpen.value
}

const closeMenu = () => {
  menuOpen.value = false
}

const handleVersionHistory = () => {
  menuOpen.value = false
  router.push(`/assessment/${props.assessmentId}/versies`)
}

const handleDownloadPdf = async () => {
  menuOpen.value = false
  await exportToPdf(taskStore, answerStore, calculationStore)
}

const handleDownloadJson = async () => {
  menuOpen.value = false
  await exportToJson(taskStore, answerStore)
}

const handleDownloadMarkdown = async () => {
  menuOpen.value = false
  await exportToMarkdown(taskStore, answerStore)
}

const isOwner = computed(() => assessment.value?.role === 'owner')

const linkDialogOpen = ref(false)

const openLinkDialog = () => {
  menuOpen.value = false
  linkDialogOpen.value = true
}

const openDeleteModal = () => {
  menuOpen.value = false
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
  <div v-if="loading" class="rvo-max-width-layout rvo-max-width-layout--md">
    <p>Assessment laden...</p>
  </div>

  <div v-else-if="error" class="rvo-max-width-layout rvo-max-width-layout--md" role="alert">
    <h2 class="utrecht-heading-2">Foutmelding</h2>
    <p>{{ error }}</p>
    <button class="rvo-button rvo-button--tertiary rvo-button--size-xs rvo-button--icon-before" @click="assessment ? router.push(`/project/${assessment.projectId}`) : router.push('/projecten')">
      <IconArrowLeft :size="16" /> Terug naar project
    </button>
  </div>

  <template v-else-if="assessment">
    <div class="rvo-max-width-layout rvo-max-width-layout--lg rvo-max-width-layout-inline-padding--md">
      <!-- Row 1: Back + user/logout -->
      <div class="form-header">
        <AppHeader backLabel="Terug naar project" :backRoute="`/project/${assessment.projectId}`" />
      </div>

      <!-- Row 2: Form name + versiegeschiedenis + download -->
      <div class="form-header form-subheader">
        <div class="form-subheader__left">
          <h1
            v-if="!editingName"
            class="utrecht-heading-1 rvo-heading--no-margins form-name"
            :class="{ 'form-name--editable': canEdit }"
            :role="canEdit ? 'button' : undefined"
            :tabindex="canEdit ? 0 : undefined"
            :aria-label="canEdit ? 'Klik om naam te bewerken' : undefined"
            @click="startEditName"
            @keydown.enter="startEditName"
          >{{ displayName }}</h1>
          <div v-else class="form-name-edit">
            <span class="form-name-prefix">{{ assessmentTypeLabel }}:</span>
            <input
              ref="nameInput"
              v-model="editName"
              class="utrecht-textbox utrecht-textbox--html-input form-name-input"
              aria-label="Naam"
              @keydown.enter="saveName"
              @keydown.escape="cancelName"
            />
            <button class="rvo-button rvo-button--primary rvo-button--size-xs" @click="saveName">Opslaan</button>
            <button class="rvo-button rvo-button--tertiary rvo-button--size-xs" @click="cancelName">Annuleer</button>
          </div>
        </div>
        <div class="form-subheader__right">
          <CommentBadge :open="commentPanelOpen" @toggle="toggleCommentPanel" />
          <div class="kebab-menu" @focusout="closeMenu">
            <button
              class="kebab-menu__trigger"
              aria-haspopup="true"
              :aria-expanded="menuOpen"
              aria-label="Acties"
              @click="toggleMenu"
            >
              <IconDotsVertical :size="20" />
            </button>
            <div v-if="menuOpen" class="kebab-menu__dropdown" role="menu">
              <button class="kebab-menu__item" role="menuitem" @mousedown="handleVersionHistory">Versiegeschiedenis</button>
              <button v-if="canEdit" class="kebab-menu__item" role="menuitem" @mousedown="openLinkDialog">Koppelen aan…</button>
              <div class="kebab-menu__divider"></div>
              <button class="kebab-menu__item" role="menuitem" @mousedown="handleDownloadPdf">Download als PDF</button>
              <button class="kebab-menu__item" role="menuitem" @mousedown="handleDownloadJson">Download als JSON</button>
              <button class="kebab-menu__item" role="menuitem" @mousedown="handleDownloadMarkdown">Download als Markdown</button>
              <template v-if="isOwner">
                <div class="kebab-menu__divider"></div>
                <button class="kebab-menu__item kebab-menu__item--danger" role="menuitem" @mousedown="openDeleteModal">Assessment verwijderen</button>
              </template>
            </div>
          </div>
        </div>
      </div>

      <div v-if="assessment.role === 'viewer'" class="rvo-alert rvo-alert--info rvo-alert--padding-sm rvo-margin-block-end--md" role="status">
        Je hebt alleen leesrechten op deze assessment.
      </div>
      <div v-else-if="assessment.role === 'commenter'" class="rvo-alert rvo-alert--info rvo-alert--padding-sm rvo-margin-block-end--md" role="status">
        Je kunt opmerkingen plaatsen maar niet het formulier bewerken.
      </div>

    </div>

    <div class="assessment-editor__content" :class="{ 'assessment-editor__content--panel-open': commentPanelOpen }">
      <div ref="formContainerRef" :inert="isReadonly || undefined" class="assessment-editor__form" :class="{ 'form-readonly': isReadonly }">
        <Form
          :navigation="navigationFunctions"
          :namespace="namespace"
          :validData="schemaStore.getSchema(namespace)"
          :showBanner="false"
          :showNavHeader="false"
          :showFileActions="false"
          :autoStart="true"
        />
      </div>

      <CommentPanel
        v-if="commentPanelOpen"
        :role="assessment.role || 'viewer'"
        :activeFieldId="activeCommentFieldId"
        :formContainerRef="formContainerRef"
        @close="commentPanelOpen = false; activeCommentFieldId = null"
        @deactivate-field="activeCommentFieldId = null"
      />
    </div>
  </template>

  <!-- Conflict resolution modal -->
  <ConflictResolutionDialog
    :active="conflictState.active"
    :fields="conflictState.fields"
    @resolve="handleConflictResolve"
  />

  <!-- Delete confirmation modal -->
  <LinkAssessmentsDialog
    v-if="assessment"
    :open="linkDialogOpen"
    :assessment="assessment"
    @close="linkDialogOpen = false"
    @saved="loadLinkedForms(assessment); loadPrescanLinks(assessment)"
  />

  <dialog ref="deleteDialogRef" class="confirm-dialog" @close="deleteModalOpen = false; deleteConfirmInput = ''">
    <div class="confirm-dialog__content">
      <h2 class="utrecht-heading-2">Weet je zeker dat je deze assessment wilt verwijderen?</h2>
      <p>De assessment <strong>{{ displayName }}</strong> wordt permanent verwijderd. Alle ingevulde antwoorden en versiegeschiedenis gaan verloren. Deze actie kan niet ongedaan worden gemaakt.</p>
      <label class="confirm-dialog__label">
        Typ <strong>VERWIJDEREN</strong> om te bevestigen
        <input
          v-model="deleteConfirmInput"
          class="utrecht-textbox utrecht-textbox--html-input confirm-dialog__input"
        />
      </label>
      <div class="confirm-dialog__actions">
        <button
          class="rvo-button rvo-button--size-md confirm-dialog__delete"
          :class="deleteConfirmInput === 'VERWIJDEREN' ? 'rvo-button--primary' : 'confirm-dialog__delete--disabled'"
          :disabled="deleteConfirmInput !== 'VERWIJDEREN'"
          @click="confirmDelete"
        >
          Assessment verwijderen
        </button>
        <button class="rvo-button rvo-button--secondary rvo-button--size-md" @click="deleteModalOpen = false; deleteConfirmInput = ''">
          Annuleer
        </button>
      </div>
    </div>
  </dialog>

  <!-- Sync toast -->
  <Transition name="sync-toast">
    <div
      v-if="syncToast"
      class="sync-toast rvo-alert--padding-sm"
      :class="{ 'sync-toast--raised': commentPanelOpen }"
      role="status"
    >
      <span>{{ syncToast.message }}</span>
      <button v-if="syncToast.action" class="sync-toast__action" @click="syncToast.action">{{ syncToast.actionLabel ?? 'Bijwerken' }}</button>
    </div>
  </Transition>
  </div>
</template>
