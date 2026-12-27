<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useNotification } from '@overheid-assessment/core'
import '@nldd/design-system/banner'
import '@nldd/design-system/button'
import '@nldd/design-system/button-group'
import '@nldd/design-system/page'
import '@nldd/design-system/sheet'
import '@nldd/design-system/simple-section'
import '@nldd/design-system/top-title-bar'
import { useLeftAnswers } from '../documents/leftAnswers'
import { holdPage } from '../leavingPage'
import LeftAnswerList from './LeftAnswerList.vue'

/** `emptied`: what had the focus is gone with the last answer. */
const emit = defineEmits<{ emptied: [] }>()

const { items, isShown: isOpen, happened, openForm, remove } = useLeftAnswers()
const router = useRouter()
const listRef = ref<HTMLElement | null>(null)
/** Whether somebody still has to hear that something came on the list. */
const isNew = ref(false)
const notification = useNotification(clear)

const howMany = computed(() =>
  items.value.length === 1 ? 'Er is 1 antwoord niet opgeslagen.' : `Er zijn ${items.value.length} antwoorden niet opgeslagen.`)

watch(items, (now, before) => {
  if (now.length === 0) isNew.value = false
  // One can take the place of another, and then there are no more than before.
  else if (!isOpen.value && now.some(({ id }) => !before.some((item) => item.id === id))) isNew.value = true
})

const unsaved = computed(() => {
  if (!isNew.value) return null
  return items.value.length === 1 ? 'Een antwoord is niet opgeslagen' : 'Er zijn antwoorden niet opgeslagen'
})

// One notification for both: a second one lies on top of the first.
watch([happened, unsaved], ([what, left]) => {
  if (left !== null) {
    notification.show({
      text: what?.text ?? left,
      supportingText: what === null ? undefined : `${left}.`,
      variant: 'warning',
      duration: 0,
      actions: [{ text: 'Bekijk', onClick: () => { isOpen.value = true } }],
    })
  } else if (what !== null) {
    notification.show({
      text: what.text,
      supportingText: what.inHistory ?? undefined,
      variant: 'accent',
      duration: 0,
      actions: what.inHistory === null ? undefined : [{ text: 'Versiegeschiedenis', onClick: openHistory }],
    })
  } else {
    notification.dismiss()
  }
})

function openHistory() {
  void router.push({ name: 'version-history', params: { assessmentId: openForm.value!.assessmentId } })
}

function clear() {
  isNew.value = false
  happened.value = null
}

// The list ends with the tab.
onUnmounted(holdPage(() => items.value.length > 0))
onUnmounted(() => { isOpen.value = false })

watch(isOpen, (open) => { if (open) clear() })

async function removeItem(id: number) {
  const at = items.value.findIndex((item) => item.id === id)
  remove(id)
  await nextTick()
  const next = items.value[Math.min(at, items.value.length - 1)]
  if (next) listRef.value!.querySelector<HTMLElement>(`#left-answer-${next.id}`)!.focus()
  else isOpen.value = false
}

function onClose() {
  isOpen.value = false
  if (items.value.length === 0) emit('emptied')
}
</script>

<template>
  <nldd-simple-section v-if="items.length > 0" padding-bottom="0">
    <nldd-banner variant="warning" text="Niet-opgeslagen antwoorden"
      :supporting-text="`${howMany} Kopieer wat je wilt bewaren. Sluit je dit tabblad, dan is de lijst weg.`">
      <nldd-button-group slot="actions">
        <nldd-button appearance="neutral-tinted" size="sm" text="Bekijk" popup-type="dialog"
          accessible-label="Bekijk niet-opgeslagen antwoorden" @click="isOpen = true"></nldd-button>
      </nldd-button-group>
    </nldd-banner>
  </nldd-simple-section>

  <Teleport to="body">
    <nldd-sheet placement="right" width="480px" :open.prop="isOpen" @close="onClose">
      <nldd-page sticky-header>
        <nldd-top-title-bar slot="header" text="Niet-opgeslagen antwoorden" dismiss-text="Sluit"></nldd-top-title-bar>
        <nldd-simple-section>
          <div ref="listRef">
            <LeftAnswerList :items="items" removable @remove="removeItem" />
          </div>
        </nldd-simple-section>
      </nldd-page>
    </nldd-sheet>
  </Teleport>
</template>
