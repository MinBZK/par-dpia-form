<script setup lang="ts">
import Banner from './AppBanner.vue'
import ConfirmDeleteDialog from './ConfirmDeleteDialog.vue'
import ProgressTracker from './ProgressTracker.vue'
import ExportPdfInfo from './ExportPdfInfo.vue'
import ExportMenu from './ExportMenu.vue'
import TaskSection from './task/TaskSection.vue'
import FileUploadPage from './FileUploadPage.vue'
import LiveResults from './LiveResults.vue'
import SaveStatusIndicator from './SaveStatusIndicator.vue'
import { useTaskDependencies } from '../composables/useTaskDependencies'
import { STEP_HEADING_ID, focusStepHeading, useTaskNavigation } from '../composables/useTaskNavigation'
import { useConditionalHideReconcile } from '../composables/useConditionalHideReconcile'
import { useDefinitionTerms } from '../composables/useDefinitionTerms'
import { useNotification } from '../composables/useNotification'
import { DPIA, FormType } from '../models/dpia'
import type { AssessmentState } from '../models/assessmentState'
import type { NavigationFunctions } from '../models/navigation'
import { useAnswerStore } from '../stores/answers'
import { useTaskStore, taskIsOfTaskType } from '../stores/tasks'
import { useCalculationStore } from '../stores/calculations'
import { exportToJson } from '../utils/jsonExport'
import { exportToMarkdown } from '../utils/markdownExport'
import { exportToPdf } from '../utils/pdfExport'
import { rebuildRepeatableInstances } from '../utils/applyState'
import { namespaceFromUrn } from '../utils/importDetect'
import { PERSISTENCE_KEY, type ExportFormat, type PreparedExport, type SaveStatus } from '../persistence'
import { ANSWER_QUESTION_KEY, CONTENT_READONLY_KEY, HEADING_LEVEL_KEY } from '../injectionKeys'
import * as t from 'io-ts'
import { computed, effectScope, inject, onMounted, onBeforeUnmount, provide, ref, toRef, watch } from 'vue'
import '@nldd/design-system/button'
import '@nldd/design-system/checkbox-field'
import '@nldd/design-system/container'
import '@nldd/design-system/divider'
import '@nldd/design-system/toolbar'
import '@nldd/design-system/modal-dialog'
import '@nldd/design-system/sidebar-section'
import '@nldd/design-system/inline-dialog'
import '@nldd/design-system/spacer'
import '@nldd/design-system/title'

const props = withDefaults(defineProps<{
  navigation: NavigationFunctions
  namespace: FormType
  validData: t.TypeOf<typeof DPIA> | null
  showBanner?: boolean
  showNavHeader?: boolean
  showFileActions?: boolean
  // Off in a host that shows the status in its own header, from the slot.
  showSaveStatus?: boolean
  autoStart?: boolean
  bannerTitle?: string
  commentedRootTaskIds?: string[]
  // Read-only role: the questions accept no input, the rest of the page does.
  contentInert?: boolean
  // 2 when the host page has an h1 of its own above the form.
  headingLevel?: 1 | 2
}>(), {
  contentInert: false,
  headingLevel: 1,
  showBanner: true,
  showNavHeader: true,
  showFileActions: true,
  showSaveStatus: true,
  autoStart: false,
  bannerTitle: '',
  commentedRootTaskIds: () => [],
})

// Turns the generated term markup into nldd-terms with their explanation.
useDefinitionTerms()

// Inert on the whole question block would take the terms with it: an inert
// subtree cannot be clicked or focused. The flag travels
// down to the individual inputs instead.
provide(CONTENT_READONLY_KEY, toRef(props, 'contentInert'))
// The host page names itself after the step, which only shows once started.
const emit = defineEmits<{ started: [] }>()

provide(HEADING_LEVEL_KEY, toRef(props, 'headingLevel'))

// State
const error = ref<string | null>(null)
const isLoading = ref(true)
const formStarted = ref(false)

// Store setup
const taskStore = useTaskStore()
const answerStore = useAnswerStore()
const calculationStore = useCalculationStore()

const { syncInstances } = useTaskDependencies()

// Inject persistence provider
const persistence = inject(PERSISTENCE_KEY)!

const { answerQuestion, pendingChoice, impact, confirmChoice, cancelChoice } = useConditionalHideReconcile()
provide(ANSWER_QUESTION_KEY, answerQuestion)

// A read-only role has nothing to save, whatever the provider reports.
const saveStatus = computed<SaveStatus | undefined>(() =>
  props.contentInert ? undefined : persistence.saveStatus?.value)

// Code after the await in onMounted runs without an active component instance:
// a lifecycle hook registered there is dropped and a watcher created there is
// never stopped, so it would keep saving the next assessment's stores into this one.
const persistenceScope = effectScope()
let teardownPersistence: (() => void) | void
let unmounted = false

// Initialize tasks on component mount
onMounted(async () => {
  try {
    taskStore.setActiveNamespace(props.namespace)
    answerStore.setActiveNamespace(props.namespace)

    // Step 1: Initialize tasks from DPIA.json.
    if (!props.validData) {
      error.value = `Geen geldige schemadata beschikbaar voor ${props.namespace}`
      isLoading.value = false
      return
    }

    // Step 2: Load saved state from persistence provider.
    const savedState = await persistence.loadAppState(props.namespace)
    if (unmounted) return

    // Step 3: Initialize task structure.
    taskStore.init(props.validData.tasks)

    // Step 4: Apply saved state if it is available.
    if (savedState) {
      persistence.applyAppState(savedState)
      // Rebuild repeatable task instances from answer keys and grouped arrays
      rebuildRepeatableInstances(taskStore, answerStore, savedState.answers)
    }

    // Step 4b: Restore UI state (e.g. last viewed section) after task init,
    // because init resets currentRootTaskId to the first section.
    if (persistence.restoreUiState) {
      persistence.restoreUiState()
    }

    // Auto-start: skip FileUploadPage (used by boekhouding where data comes from API)
    if (props.autoStart) {
      formStarted.value = true
      emit('started')
    }

    // Step 5: Sync task instances based on their dependencies.
    syncInstances.value()

    // Step 6: Snapshot baseline AFTER full initialization so that
    // initialization-related changes (syncInstances, etc.) are not
    // treated as user changes in the diff.
    if (persistence.snapshotBaseline) {
      persistence.snapshotBaseline()
    }

    // Step 7: Set up watchers for automatic saving (after snapshot).
    teardownPersistence = persistenceScope.run(() => persistence.setupWatchers())

  } catch (e: unknown) {
    if (e instanceof Error) {
      error.value = e.message
    } else {
      error.value = 'Er is een onbekende fout opgetreden'
    }
  } finally {
    isLoading.value = false
  }
})

onBeforeUnmount(() => {
  formStarted.value = false
  if (persistence.flushSave) persistence.flushSave()
  unmounted = true
  persistenceScope.stop()
  teardownPersistence?.()
})

// Sync instances whenever answers change, and when a row is added: a load
// makes the rows that follow it, so they have to be in what is saved as well.
watch(
  [() => answerStore.answers, () => taskStore.taskInstances],
  () => syncInstances.value(),
  { deep: true },
)

const { currentRootTaskId, goToNext: rawGoToNext, goToPrevious: rawGoToPrevious, isFirstTask, isLastTask } = useTaskNavigation()

const flushBeforeNavigate = () => {
  if (persistence.flushSave) persistence.flushSave()
}

const goToNext = () => {
  flushBeforeNavigate()
  rawGoToNext()
}

const goToPrevious = () => {
  flushBeforeNavigate()
  rawGoToPrevious()
}

const EXPORT_LABELS = { pdf: 'PDF', json: 'JSON', markdown: 'Markdown' }

const exportNotification = useNotification()

// True while the version an export names is being looked up.
const exportWaiting = ref(false)

const handleExport = async (format: ExportFormat) => {
  if (exportWaiting.value) return
  exportNotification.dismiss()
  try {
    let prepared: PreparedExport | null = {}
    if (persistence.prepareExport) {
      exportWaiting.value = true
      prepared = await persistence.prepareExport(format).finally(() => { exportWaiting.value = false })
      if (!prepared) return
    }
    const { stamp, report } = prepared
    if (format === 'pdf') {
      await exportToPdf(taskStore, answerStore, calculationStore, undefined, stamp)
    } else if (format === 'json') {
      exportToJson(taskStore, answerStore, undefined, stamp)
    } else {
      await exportToMarkdown(taskStore, answerStore, undefined, stamp)
    }
    if (!unmounted) report?.()
  } catch (error) {
    console.error(`Failed to export ${format}:`, error)
    exportNotification.show({
      text: `Exporteren als ${EXPORT_LABELS[format]} is niet gelukt`,
      supportingText: 'Probeer het opnieuw.',
      variant: 'critical',
    })
  }
}

const handleStart = (fileData?: AssessmentState) => {
  if (fileData) {
    // A pre-scan does not answer the DPIA: the questions of the DPIA refer to it.
    const state: AssessmentState =
      props.namespace === FormType.DPIA && namespaceFromUrn(fileData.metadata.urn) === FormType.PRE_SCAN
        ? { metadata: { createdAt: fileData.metadata.createdAt }, answers: {}, _prescanAnswers: fileData.answers }
        : fileData
    persistence.applyAppState(state)

    // Rebuild repeatable instances from answer keys/grouped arrays and sync dependencies
    rebuildRepeatableInstances(taskStore, answerStore, state.answers)
    syncInstances.value()
  }
  // Start the form regardless
  formStarted.value = true
  emit('started')
  void focusStepHeading()
}

const resetOpen = ref(false)

const resetLabel = computed(() =>
  taskStore.activeNamespace === FormType.DPIA ? 'DPIA'
  : taskStore.activeNamespace === FormType.IAMA ? 'IAMA'
  : 'Pre-scan')

// Counted from the store rather than storage: this is what the user is about to
// lose, phrased in the thing they recognise.
const filledAnswerCount = computed(() =>
  Object.keys(answerStore.answers[taskStore.activeNamespace]).length)

const handleReset = () => {
  resetOpen.value = false
  // 1. Clear persistence
  persistence.clearSavedState(taskStore.activeNamespace)

  // 2. Reset answer store. A new DPIA also starts without the pre-scan it was
  // built on; otherwise that pre-scan would prefill it again.
  answerStore.answers[taskStore.activeNamespace] = {}
  if (taskStore.activeNamespace === FormType.DPIA) answerStore.answers[FormType.PRE_SCAN] = {}

  // 3. Reset task store state
  taskStore.taskInstances[taskStore.activeNamespace] = {}
  taskStore.completedRootTaskIds[taskStore.activeNamespace] = new Set()
  taskStore.currentRootTaskId[taskStore.activeNamespace] = taskStore.rootTaskIds[taskStore.activeNamespace][0] || "0"

  // 4. Force re-initialization
  taskStore.isInitialized[taskStore.activeNamespace] = false
  if (props.validData) {
    taskStore.init(props.validData.tasks, true)
  }

  // 5. Reset UI state
  formStarted.value = false
}

// nldd-modal-dialog exposes show()/hide(); they only exist once the custom
// element is upgraded (not in jsdom unit tests), hence the optional calls.
type ModalDialogElement = HTMLElement & { show?: () => void; hide?: () => void }

const resetDialog = ref<ModalDialogElement | null>(null)

// nldd-sidebar-section folds the table of contents into a sheet once it is
// narrower than the design system's lg breakpoint, but leaves the trigger to the
// consumer: without one the contents are collapsed with no way back. It measures
// its own width, not the viewport, so this also fires on a wide screen when the
// comment panel takes part of the row.
type SidebarSectionElement = HTMLElement & { toggle?: () => void; hide?: () => void }

const tocSection = ref<SidebarSectionElement | null>(null)
const tocCollapsed = ref(false)

// Beside the actions while there is room, and above the questions otherwise.
const statusInBanner = computed(() =>
  props.showSaveStatus && props.showBanner && props.showNavHeader && props.showFileActions && !tocCollapsed.value)

const onTocCollapseChange = (event: Event) => {
  tocCollapsed.value = (event as CustomEvent<{ collapsed?: boolean }>).detail?.collapsed ?? false
}

// collapse-change only fires when the state flips, and the component seeds its
// first value with announce=false. Loading straight into a narrow window would
// therefore leave the contents folded away with no trigger, so the initial state
// is read off the reflected attribute instead. An observer rather than a single
// read: the attribute appears when the element upgrades, which is after this
// runs, and it keeps the two in step if an event is ever missed.
// The observer only runs while it is observing one element, so it reads that
// element rather than the ref.
const collapsedObserver = new MutationObserver((records) => {
  tocCollapsed.value = (records[0].target as HTMLElement).hasAttribute('collapsed')
})

// The section only renders once the tasks are in, so the ref is still empty at
// mount; watching it picks the element up the moment it appears.
watch(tocSection, (el) => {
  collapsedObserver.disconnect()
  if (!el) return
  tocCollapsed.value = el.hasAttribute('collapsed')
  collapsedObserver.observe(el, { attributes: true, attributeFilter: ['collapsed'] })
}, { immediate: true })

onBeforeUnmount(() => collapsedObserver.disconnect())

// A table of contents taller than the screen would get a scroll area of its own
// under the section's height cap. A top inset of (scroller - height - bottom
// inset) lets it scroll along until its foot is in view and stick there, and
// makes the cap equal to its height; min() keeps the default when it fits.
const tocNav = ref<HTMLElement | null>(null)
const tocHeight = ref(0)
const tocResizeObserver = typeof ResizeObserver === 'undefined'
  ? null
  : new ResizeObserver(([entry]) => { tocHeight.value = entry.target.getBoundingClientRect().height })
watch(tocNav, (el) => {
  tocResizeObserver?.disconnect()
  if (el) tocResizeObserver?.observe(el)
}, { immediate: true })
onBeforeUnmount(() => tocResizeObserver?.disconnect())
const tocStickyTop = computed(() => tocHeight.value
  ? `min(calc(var(--context-inset-top, 0px) + var(--primitives-space-24)), calc(var(--context-scroller-height, 100dvh) - ${tocHeight.value}px - var(--context-inset-bottom, 0px) - var(--primitives-space-24)))`
  : undefined)

// toggle() only exists once the custom element is upgraded (not in jsdom).
const toggleToc = () => tocSection.value?.toggle?.()

const tocSheetOpen = ref(false)

// open and close of an overlay inside the section bubble up to it as well.
const onTocSheetToggle = (event: Event) => {
  if (event.target !== event.currentTarget) return
  tocSheetOpen.value = event.type === 'open'
  if (event.type === 'close' && focusAfterSheet) {
    focusAfterSheet = false
    // The sheet hands focus back to its trigger as it closes; take it on from
    // there to the step that was chosen.
    requestAnimationFrame(() => { void focusStepHeading() })
  }
}

// A step chosen in the sheet: the step behind it is inert until the sheet
// closes, so the focus move waits for that.
let focusAfterSheet = false
watch(currentRootTaskId, () => {
  if (!tocSheetOpen.value) return
  focusAfterSheet = true
  tocSection.value?.hide?.()
})

const resetSupportingText = computed(() => {
  const lost = filledAnswerCount.value > 0
    ? `Je ${resetLabel.value} met ${filledAnswerCount.value} ingevuld${filledAnswerCount.value === 1 ? '' : 'e'} antwoord${filledAnswerCount.value === 1 ? '' : 'en'} wordt definitief gewist.`
    : `De opgeslagen ${resetLabel.value} wordt definitief gewist.`
  return `${lost} Dit kan niet ongedaan worden gemaakt. Exporteer eerst als je de antwoorden wilt bewaren.`
})

watch(resetOpen, (open) => {
  if (open) resetDialog.value?.show?.()
  else resetDialog.value?.hide?.()
})

// The modal closes itself on Esc; route that back through the state so the
// watch performs the single hide() instead of a hide loop.
const onResetClose = () => {
  resetOpen.value = false
}

const isSigningTask = computed(() => {
  const task = taskStore.taskById(currentRootTaskId.value)
  return taskIsOfTaskType(task, 'signing')
})

const isInformationalStep = computed(() => {
  const task = taskStore.taskById(currentRootTaskId.value)
  return taskIsOfTaskType(task, 'informational')
})

const stepCompleted = computed(() => taskStore.isRootTaskCompleted(currentRootTaskId.value))

// Set the state from the event instead of toggling, so a repeated change is a
// no-op rather than an undo.
const handleCompleteChange = (event: Event) => {
  const checked = (event as CustomEvent<{ checked?: boolean }>).detail?.checked
  if (checked === undefined || checked === stepCompleted.value) return
  taskStore.toggleCompleteForTaskId(currentRootTaskId.value)
  flushBeforeNavigate()
}

const completeAnnouncement = computed(() => {
  if (!formStarted.value || isLastTask.value || isInformationalStep.value) return ''
  if (!stepCompleted.value) return ''
  return `${taskStore.taskById(currentRootTaskId.value).task} is afgerond`
})
</script>

<template>
  <!-- The document actions live in the utility menu bar of the top navigation,
       so the page below carries content only. -->
  <Banner v-if="showBanner" :title="bannerTitle"
    back-text="Overzicht" @back="navigation.goToLanding">
    <template v-if="showNavHeader && formStarted && showFileActions" #utility>
      <nldd-container v-if="saveStatus && statusInBanner" slot="utility" width="11.5rem" min-width="11.5rem"
        min-height="2.125rem" padding-right="16" vertical-alignment="center">
        <SaveStatusIndicator :status="saveStatus" align="right" />
      </nldd-container>
      <!-- A toolbar of buttons: they keep their labels while there is room and
           move into the overflow menu whole once there is not, rather than
           shedding their text first. -->
      <nldd-toolbar slot="utility" size="sm" accessible-label="Acties voor dit formulier">
        <!-- Only while the contents are folded away: with the sidebar in view
             this would open what is already open. -->
        <nldd-toolbar-item v-if="tocCollapsed" slot="start" priority="2">
          <nldd-button appearance="accent-transparent" size="sm" start-icon="bullet-list"
            text="Stappen" popup-type="dialog" :expanded="tocSheetOpen || undefined"
            @click="toggleToc"></nldd-button>
          <nldd-menu-item slot="overflow" icon="bullet-list" text="Stappen"
            @select="toggleToc"></nldd-menu-item>
        </nldd-toolbar-item>
        <nldd-toolbar-item slot="end">
          <nldd-button appearance="accent-transparent" size="sm" start-icon="arrow-clockwise"
            :text="`Begin nieuwe ${resetLabel}`" @click="resetOpen = true"></nldd-button>
          <nldd-menu-item slot="overflow" icon="arrow-clockwise"
            :text="`Begin nieuwe ${resetLabel}`" @select="resetOpen = true"></nldd-menu-item>
        </nldd-toolbar-item>
        <ExportMenu toolbar :waiting="exportWaiting" @export="handleExport" />
      </nldd-toolbar>
    </template>
  </Banner>
  <nldd-inline-dialog v-if="isLoading" variant="loading" text="Ophalen van taken..."></nldd-inline-dialog>

  <!-- Show decoding error if decoding has failed. -->
  <div v-else-if="error" role="alert" aria-live="assertive">
    <nldd-title size="display-2">
      <component :is="`h${headingLevel}`">Foutmelding</component>
    </nldd-title>
    <p>Er is iets mis gegaan bij het inlezen van de vragen.</p>
    <pre>{{ error }}</pre>
  </div>

  <!-- If all is well, render the tasks. The sidebar section collapses the
       table of contents into a sheet on narrow screens. -->
  <template v-else>
    <nldd-sidebar-section ref="tocSection" sidebar-label="Stappen navigatie" padding-top="24"
      :sticky-top="tocStickyTop"
      @collapse-change="onTocCollapseChange" @open="onTocSheetToggle" @close="onTocSheetToggle">
      <!-- Page header inside the section, so a consumer's title bar lines up
           with the two columns instead of with its own container. -->
      <div v-if="$slots.header" slot="header">
        <!-- A consumer that hides the banner (and with it the toolbar above) has
             nowhere else to put the trigger for the collapsed contents, so it
             gets the state and the toggle to place one itself. -->
        <slot name="header" :tocCollapsed="tocCollapsed" :tocOpen="tocSheetOpen" :toggleToc="toggleToc" :exportAs="handleExport"
          :saveStatus="formStarted ? saveStatus : undefined" />
      </div>

      <nav ref="tocNav" slot="sidebar" aria-label="Stappen navigatie">
        <ProgressTracker :disabled="!formStarted" :navigable="namespace === FormType.DPIA || namespace ===
          FormType.PRE_SCAN || namespace === FormType.IAMA" :commentedTaskIds="props.commentedRootTaskIds" />
      </nav>

      <div class="form-content" role="form" :aria-labelledby="STEP_HEADING_ID">
        <FileUploadPage v-if="!formStarted" @start="handleStart" />

        <template v-else>
          <template v-if="saveStatus && showSaveStatus && !statusInBanner">
            <SaveStatusIndicator :status="saveStatus" />
            <nldd-spacer size="16"></nldd-spacer>
          </template>
          <TaskSection :taskId="currentRootTaskId" />

          <!-- A rule closes off the questions: without it the checkbox and the
               two step buttons float loose under the last answer. -->
          <nldd-spacer size="32"></nldd-spacer>
          <nldd-divider></nldd-divider>
          <nldd-spacer size="24"></nldd-spacer>
          <!-- The checkbox is a control, not an action, so it sits on its own
               line above the two actions at every width. -->
          <nldd-container gap="16">
            <nldd-checkbox-field v-if="!isLastTask && !isInformationalStep"
              class="step-complete" name="step_completed" label="Markeer deze stap als afgerond"
              :checked="stepCompleted || undefined" :disabled="contentInert || undefined"
              @change="handleCompleteChange"></nldd-checkbox-field>
            <!-- The label changes on screen; this says the same thing out loud,
                 naming the step so it still makes sense out of context. -->
            <p class="sr-only" role="status" aria-live="polite">{{ completeAnnouncement }}</p>
            <div class="step-actions" role="group" aria-label="Formulier navigatie">
              <nldd-button v-if="!isFirstTask" appearance="secondary" start-icon="arrow-left"
                text="Vorige stap" @click="goToPrevious"></nldd-button>
              <nldd-button v-if="!isLastTask" appearance="primary" end-icon="arrow-right"
                text="Volgende stap" @click="goToNext"></nldd-button>
              <ExportMenu v-if="isLastTask" split :waiting="exportWaiting" @export="handleExport" />
            </div>
          </nldd-container>
          <template v-if="isLastTask">
            <nldd-spacer size="32"></nldd-spacer>
            <ExportPdfInfo />
          </template>
        </template>

        <template v-if="formStarted && namespace === FormType.PRE_SCAN && !isSigningTask">
          <nldd-spacer size="32"></nldd-spacer>
          <LiveResults />
        </template>
      </div>
    </nldd-sidebar-section>
  </template>

  <!-- "Begin nieuwe X" confirmation. The safe way out is the primary action,
       the destructive one the destructive variant (NLDD design guideline). -->
  <nldd-modal-dialog ref="resetDialog" variant="alert"
    :text="`Nieuwe ${resetLabel} beginnen?`" :supporting-text="resetSupportingText"
    @close="onResetClose">
    <nldd-button slot="actions" appearance="primary" text="Annuleer"
      @click="resetOpen = false"></nldd-button>
    <nldd-button slot="actions" appearance="destructive" :text="`Ja, begin nieuwe ${resetLabel}`"
      @click="handleReset"></nldd-button>
  </nldd-modal-dialog>

  <!-- An answer that hides other questions also removes what was filled in there.
       The dialog stays in the DOM after closing: it gives the focus back then. -->
  <ConfirmDeleteDialog v-if="impact" :open="!!pendingChoice && !contentInert"
    question="Weet je zeker dat je dit antwoord wilt wijzigen?" confirm-text="Ja, wijzig en verwijder"
    :summary="impact" @confirm="confirmChoice" @cancel="cancelChoice">
    <p v-if="persistence.hasVersionHistory">Een eigenaar kan ze later terugzetten via de versiegeschiedenis.</p>
    <p v-else>Je kunt ze daarna niet meer terughalen.</p>
  </ConfirmDeleteDialog>
</template>
