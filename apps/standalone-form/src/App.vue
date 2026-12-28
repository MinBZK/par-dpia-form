<script setup lang="ts">
import { computed, provide, ref, watchEffect } from 'vue'
import {
  FormType,
  getPlainTextWithoutDefinitions,
  ViewState,
  Form,
  useTaskStore,
  useAnswerStore,
  useSchemaStore,
  applyPreScanSource,
  PERSISTENCE_KEY,
  STEP_HEADING_ID,
  type NavigationFunctions,
} from '@overheid-assessment/core'
import LandingView from './components/LandingView.vue'
import { createLocalPersistence } from './LocalPersistence'

import '@nldd/design-system/styles'
import '@nldd/design-system/shell'
import '@nldd/design-system/page'
import '@nldd/design-system/skip-link'

// Provide persistence (localStorage) to Form.vue
const persistence = createLocalPersistence()
provide(PERSISTENCE_KEY, persistence)

const taskStore = useTaskStore()
const answerStore = useAnswerStore()
const schemaStore = useSchemaStore()

const currentView = ref<ViewState>(ViewState.Landing)

// Which assessments have saved progress in localStorage. Recomputed whenever
// the landing page is shown, since localStorage is not reactive.
const cachedTypes = ref<FormType[]>([])
const refreshCachedTypes = () => {
  cachedTypes.value = [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA].filter((type) =>
    persistence.hasSavedState(type),
  )
}
refreshCachedTypes()

// Until the form is started it shows its start page, not a step.
const formStarted = ref(false)

const navigateTo = (view: ViewState) => {
  if (view === ViewState.Landing) refreshCachedTypes()
  formStarted.value = false
  currentView.value = view
}

// Answers of the other forms are cleared first: left in the store, they would
// prefill this form through its references (a pre-scan you filled in earlier
// ending up in a new DPIA). A DPIA then gets back only the pre-scan that was
// uploaded for it, which it keeps with its own saved state. The form's own
// answers stay, in case saving them failed.
const openForm = (namespace: FormType, view: ViewState) => {
  for (const other of [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA]) {
    if (other !== namespace) answerStore.answers[other] = {}
  }
  // The pre-scan answers in memory may be the DPIA's uploaded source rather than
  // the user's own pre-scan: then the pre-scan form starts from its own saved
  // state, so that source never becomes the user's pre-scan.
  if (namespace === FormType.PRE_SCAN && persistence.loadPrescanSource()) {
    answerStore.answers[FormType.PRE_SCAN] = {}
  }
  const source = namespace === FormType.DPIA ? persistence.loadPrescanSource() : null
  if (source) {
    taskStore.setActiveNamespace(FormType.DPIA)
    applyPreScanSource(source, schemaStore.getSchema(FormType.PRE_SCAN)!.tasks, taskStore, answerStore)
  }
  taskStore.setActiveNamespace(namespace)
  answerStore.setActiveNamespace(namespace)
  taskStore.isInitialized[namespace] = false
  navigateTo(view)
}

const navigationFunctions: NavigationFunctions = {
  goToLanding: () => navigateTo(ViewState.Landing),
  goToDPIA: () => openForm(FormType.DPIA, ViewState.DPIA),
  goToPreScanDPIA: () => openForm(FormType.PRE_SCAN, ViewState.PreScanDPIA),
  goToIAMA: () => openForm(FormType.IAMA, ViewState.IAMA),
}

// "Nieuwe starten": discard the saved session, then open a fresh form.
const goByType: Record<FormType, () => void> = {
  [FormType.PRE_SCAN]: () => navigationFunctions.goToPreScanDPIA(),
  [FormType.DPIA]: () => navigationFunctions.goToDPIA(),
  [FormType.IAMA]: () => navigationFunctions.goToIAMA!(),
}
const startFresh = (type: FormType) => {
  persistence.clearSavedState(type)
  answerStore.answers[type] = {}
  goByType[type]()
}

// Wiping every namespace at once, for someone leaving a shared computer.
const clearAll = () => {
  // Also what is still in memory: the next person on this computer must not see
  // it. The task store first, so the save watcher sees no open form and does not
  // write the emptied state straight back.
  taskStore.reset()
  answerStore.reset()
  ;[FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA].forEach((type) => persistence.clearSavedState(type))
  refreshCachedTypes()
}

// Resuming (saved state present) jumps straight into the form; a fresh start
// shows the intro/upload page. clearSavedState() runs before navigation, so
// this reflects the right intent at mount time.
const isResume = (type: FormType) => persistence.hasSavedState(type)

const SITE_NAME = 'Invulhulpen'
const VIEW_NAMES: Record<ViewState, string> = {
  [ViewState.Landing]: 'Overzicht',
  [ViewState.PreScanDPIA]: 'Pre-scan',
  [ViewState.DPIA]: 'DPIA',
  [ViewState.IAMA]: 'IAMA',
}

const currentStepTitle = computed(() => {
  const namespace = taskStore.activeNamespace
  const task = taskStore.flatTasks[namespace][taskStore.currentRootTaskId[namespace]]
  return task ? getPlainTextWithoutDefinitions(task.task).trim() : ''
})

// Page name first, site name last: a tab strip and a screen reader's window
// list cut the end off.
const pageTitle = computed(() => {
  const step = formStarted.value ? currentStepTitle.value : ''
  return [step, VIEW_NAMES[currentView.value], SITE_NAME].filter(Boolean).join(' - ')
})
watchEffect(() => {
  document.title = pageTitle.value
})

// The banner sits inside each view, so the skip link aims past it: at the
// landing page's h1, or at the heading of the form's start page or step.
const skipTarget = computed(() =>
  currentView.value === ViewState.Landing ? '#main-content' : `#${STEP_HEADING_ID}`)
</script>

<template>
  <nldd-shell>
    <!-- nldd-page renders the main landmark itself, around its default slot. -->
    <nldd-page>
      <nldd-skip-link slot="header" text="Naar hoofdinhoud" :href="skipTarget"></nldd-skip-link>

      <!-- Landing page -->
      <LandingView
        v-if="currentView === ViewState.Landing"
        :navigation="navigationFunctions"
        :cached-types="cachedTypes"
        @start-fresh="startFresh"
        @clear-all="clearAll"
      />

      <!-- DPIA Form -->
      <Form
        v-if="currentView === ViewState.DPIA"
        :navigation="navigationFunctions"
        :namespace="FormType.DPIA"
        :validData="schemaStore.getSchema(FormType.DPIA)"
        :autoStart="isResume(FormType.DPIA)"
        bannerTitle="Invulhulpen"
        @started="formStarted = true"
      />

      <!-- Pre Scan DPIA Form -->
      <Form
        v-if="currentView === ViewState.PreScanDPIA"
        :navigation="navigationFunctions"
        :namespace="FormType.PRE_SCAN"
        :validData="schemaStore.getSchema(FormType.PRE_SCAN)"
        :autoStart="isResume(FormType.PRE_SCAN)"
        bannerTitle="Invulhulpen"
        @started="formStarted = true"
      />

      <!-- IAMA Form -->
      <Form
        v-if="currentView === ViewState.IAMA"
        :navigation="navigationFunctions"
        :namespace="FormType.IAMA"
        :validData="schemaStore.getSchema(FormType.IAMA)"
        :autoStart="isResume(FormType.IAMA)"
        bannerTitle="Invulhulpen"
        @started="formStarted = true"
      />
    </nldd-page>
  </nldd-shell>
</template>
