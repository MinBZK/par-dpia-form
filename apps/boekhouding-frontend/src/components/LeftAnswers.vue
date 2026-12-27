<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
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

const { items, remove } = useLeftAnswers()
const isOpen = ref(false)
const listRef = ref<HTMLElement | null>(null)
const notification = useNotification()

const howMany = computed(() =>
  items.value.length === 1 ? 'Er is 1 antwoord niet opgeslagen.' : `Er zijn ${items.value.length} antwoorden niet opgeslagen.`)

watch(items, (now, before) => {
  if (now.length === 0) notification.dismiss()
  if (now.length <= before.length || isOpen.value) return
  notification.show({
    text: now.length === 1 ? 'Een antwoord is niet opgeslagen' : 'Er zijn antwoorden niet opgeslagen',
    variant: 'warning',
    duration: 0,
    actions: [{ text: 'Bekijk', onClick: () => { isOpen.value = true } }],
  })
})

// The list ends with the tab.
onUnmounted(holdPage(() => items.value.length > 0))

watch(isOpen, (open) => { if (open) notification.dismiss() })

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
