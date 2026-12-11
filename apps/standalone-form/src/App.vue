<script setup lang="ts">
import { computed, provide, ref } from 'vue'
import {
  FormType,
  ViewState,
  Form,
  useTaskStore,
  useAnswerStore,
  useSchemaStore,
  applySourceForm,
  PERSISTENCE_KEY,
  FOLLOW_UP_KEY,
  type NavigationFunctions,
  type FollowUpAction,
} from '@overheid-assessment/core'
import LandingView from './components/LandingView.vue'
import { createLocalPersistence } from './LocalPersistence'

import '@nl-rvo/assets/fonts/index.css'
import '@nl-rvo/assets/icons/index.css'
import '@nl-rvo/assets/images/index.css'
import '@nl-rvo/component-library-css/dist/index.css'
import '@nl-rvo/design-tokens/dist/index.css'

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
// A form started from the pre-scan but left without an answer: a later start
// from the landing page is a fresh form, without the pre-scan. Checked whenever
// the landing page shows, also after a reload.
const dropUnstartedLinks = () => {
  ;[FormType.DPIA, FormType.IAMA].forEach((type) => {
    if (!cachedTypes.value.includes(type)) persistence.unlinkPrescan(type)
  })
}
refreshCachedTypes()
dropUnstartedLinks()

// Also refreshed on the way to a form: the buttons in the outcome of the
// pre-scan say whether a DPIA or IAMA is already saved.
const navigateTo = (view: ViewState) => {
  refreshCachedTypes()
  currentView.value = view
}

// The DPIA and the IAMA in this browser belong together: each shows the other's
// saved answers where the two overlap (pre-view references in sources/*.yaml).
const loadCounterpart = (counterpart: FormType) => {
  const state = persistence.loadAppState(counterpart)
  if (state) {
    try {
      applySourceForm(state, counterpart, schemaStore.getSchema(counterpart)!.tasks, taskStore, answerStore)
    } catch (e) {
      // Only a preview: a damaged saved form must not keep this one from opening.
      console.warn('Saved counterpart not loaded:', e)
      answerStore.answers[counterpart] = {}
    }
  } else {
    // Nothing saved (any more, e.g. after "alles wissen"): what is still in
    // memory must not show up as its answers.
    answerStore.answers[counterpart] = {}
  }
}

// The pre-scan is a source only for a form started from its outcome (see
// goFollowUp): it prefills empty DPIA fields, which nobody should get unasked.
// Otherwise its answers, still in memory after filling it in, are cleared.
const loadPrescanIfLinked = (namespace: FormType) => {
  if (persistence.isPrescanLinked(namespace)) {
    loadCounterpart(FormType.PRE_SCAN)
  } else {
    answerStore.answers[FormType.PRE_SCAN] = {}
  }
}

const navigationFunctions: NavigationFunctions = {
  goToLanding: () => {
    navigateTo(ViewState.Landing)
    dropUnstartedLinks()
  },
  goToDPIA: () => {
    taskStore.setActiveNamespace(FormType.DPIA)
    answerStore.setActiveNamespace(FormType.DPIA)
    taskStore.isInitialized[FormType.DPIA] = false
    loadCounterpart(FormType.IAMA)
    loadPrescanIfLinked(FormType.DPIA)
    navigateTo(ViewState.DPIA)
  },
  goToPreScanDPIA: () => {
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    answerStore.setActiveNamespace(FormType.PRE_SCAN)
    taskStore.isInitialized[FormType.PRE_SCAN] = false
    navigateTo(ViewState.PreScanDPIA)
  },
  goToIAMA: () => {
    taskStore.setActiveNamespace(FormType.IAMA)
    answerStore.setActiveNamespace(FormType.IAMA)
    taskStore.isInitialized[FormType.IAMA] = false
    loadCounterpart(FormType.DPIA)
    loadPrescanIfLinked(FormType.IAMA)
    navigateTo(ViewState.IAMA)
  },
}

// "Nieuwe starten": discard the saved session, then open a fresh form.
const goByType: Record<FormType, () => void> = {
  [FormType.PRE_SCAN]: () => navigationFunctions.goToPreScanDPIA(),
  [FormType.DPIA]: () => navigationFunctions.goToDPIA(),
  [FormType.IAMA]: () => navigationFunctions.goToIAMA!(),
}
const startFresh = (type: FormType) => {
  persistence.clearSavedState(type)
  goByType[type]()
}

// From the outcome of the pre-scan you start the DPIA or the IAMA in this
// browser, which from then on shows the pre-scan as its source. Going on with
// one saved before leaves it as it was: the pre-scan would otherwise prefill
// its empty fields unasked.
const FOLLOW_UP_LABELS = { [FormType.DPIA]: 'DPIA', [FormType.IAMA]: 'IAMA' } as const
const followUpActions = computed<FollowUpAction[]>(() =>
  ([FormType.DPIA, FormType.IAMA] as const).map((type) => ({
    type,
    label: `${cachedTypes.value.includes(type) ? 'Ga verder met' : 'Start'} ${FOLLOW_UP_LABELS[type]}`,
  })),
)
const goFollowUp = (type: FollowUpAction['type']) => {
  if (!cachedTypes.value.includes(type)) persistence.linkPrescan(type)
  goByType[type]()
}
provide(FOLLOW_UP_KEY, { actions: followUpActions, busy: ref(false), error: ref(null), go: goFollowUp })

// Wiping every namespace at once, for someone leaving a shared computer.
const clearAll = () => {
  ;[FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA].forEach((type) => persistence.clearSavedState(type))
  refreshCachedTypes()
}

// Resuming (saved state present) jumps straight into the form; a fresh start
// shows the intro/upload page. clearSavedState() runs before navigation, so
// this reflects the right intent at mount time.
const isResume = (type: FormType) => persistence.hasSavedState(type)
</script>

<template>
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
  />

  <!-- Pre Scan DPIA Form -->
  <Form
    v-if="currentView === ViewState.PreScanDPIA"
    :navigation="navigationFunctions"
    :namespace="FormType.PRE_SCAN"
    :validData="schemaStore.getSchema(FormType.PRE_SCAN)"
    :autoStart="isResume(FormType.PRE_SCAN)"
    bannerTitle="Invulhulpen"
  />

  <!-- IAMA Form -->
  <Form
    v-if="currentView === ViewState.IAMA"
    :navigation="navigationFunctions"
    :namespace="FormType.IAMA"
    :validData="schemaStore.getSchema(FormType.IAMA)"
    :autoStart="isResume(FormType.IAMA)"
    bannerTitle="Invulhulpen"
  />
</template>
