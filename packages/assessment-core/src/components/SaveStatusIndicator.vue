<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { SaveState, SaveStatus } from '../persistence'
import '@nldd/design-system/badge'
import '@nldd/design-system/container'
import '@nldd/design-system/text'

const props = defineProps<{ status: SaveStatus }>()

const LABELS: Record<SaveState, string> = {
  saved: 'Opgeslagen',
  savedInBrowser: 'Opgeslagen in deze browser',
  saving: 'Wordt opgeslagen...',
  unsaved: 'Nog niet opgeslagen',
  readonly: 'Alleen lezen',
}

const DOT_COLORS: Record<SaveState, string> = {
  saved: 'success',
  savedInBrowser: 'success',
  saving: 'neutral',
  unsaved: 'critical',
  readonly: 'neutral',
}

// Most saves are over before anyone could read that one is under way, so
// "Wordt opgeslagen..." only shows for a save that takes this long. Once it
// shows it stays for a while, or a save that ends a moment later would make it
// blink the other way.
const SHOW_SAVING_AFTER_MS = 1000
const KEEP_SAVING_FOR_MS = 1000
const ANNOUNCEMENT_STAYS_MS = 5000
const ANNOUNCE_AFTER_MOUNT_MS = 1000

const timeFormat = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit' })

const shown = shallowRef(props.status)
let savingShownAt = performance.now()
let timer: ReturnType<typeof setTimeout> | undefined

function show() {
  timer = undefined
  if (props.status.state === 'saving' && shown.value.state !== 'saving') savingShownAt = performance.now()
  shown.value = props.status
}

watch(() => props.status, (status) => {
  const isSaving = status.state === 'saving'
  if (isSaving === (shown.value.state === 'saving')) {
    clearTimeout(timer)
    show()
  } else if (timer === undefined) {
    // A status that arrives while this waits does not move the moment: the
    // line then shows the last one.
    const wait = isSaving
      ? SHOW_SAVING_AFTER_MS
      : savingShownAt + KEEP_SAVING_FOR_MS - performance.now()
    if (wait > 0) timer = setTimeout(show, wait)
    else show()
  }
})

const label = computed(() => {
  const { state, savedAt } = shown.value
  return state === 'saved' && savedAt
    ? `${LABELS.saved} om ${timeFormat.format(savedAt)}`
    : LABELS[state]
})

// Said out loud only when the state at rest changes. Saving comes and goes with
// every edit, and a later time on the same "Opgeslagen" is not news. Mounted
// while a save is under way, the state at rest is not known yet: its first
// outcome is then only news when it is a failure.
const announcement = ref('')
let announcementTimer: ReturnType<typeof setTimeout> | undefined
let resting = props.status.state === 'saving' ? undefined : props.status.state

function announce(state: SaveState) {
  announcement.value = LABELS[state]
  // Left in place, a screen reader finds it later as text that may no longer be true.
  clearTimeout(announcementTimer)
  announcementTimer = setTimeout(() => { announcement.value = '' }, ANNOUNCEMENT_STAYS_MS)
}

watch(() => props.status.state, (state) => {
  if (state === 'saving') return
  if (state !== resting && (resting !== undefined || state === 'unsaved')) announce(state)
  resting = state
})

// A failure that is there from the start has no change to be announced by. A
// status region that holds its text when it enters the page is usually not
// read out, so the words come a moment later, unless other news comes first.
onMounted(() => {
  if (props.status.state === 'unsaved') {
    announcementTimer = setTimeout(() => announce('unsaved'), ANNOUNCE_AFTER_MOUNT_MS)
  }
})

onBeforeUnmount(() => {
  clearTimeout(timer)
  clearTimeout(announcementTimer)
})
</script>

<template>
  <!-- The word carries the meaning, the dot only helps to spot it. -->
  <nldd-container layout="row" gap="8" vertical-alignment="center">
    <nldd-badge decorative size="sm" :color="DOT_COLORS[shown.state]"></nldd-badge>
    <nldd-text size="sm"><p>{{ label }}</p></nldd-text>
  </nldd-container>
  <p class="sr-only" role="status" aria-live="polite">{{ announcement }}</p>
</template>
