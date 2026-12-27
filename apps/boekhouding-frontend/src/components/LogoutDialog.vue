<script setup lang="ts">
import { onMounted, ref, shallowRef, watch } from 'vue'
import '@nldd/design-system/button'
import '@nldd/design-system/modal-dialog'
import { useLeftAnswers, type LeftAnswer } from '../documents/leftAnswers'
import LeftAnswerList from './LeftAnswerList.vue'

/** Asks somebody who logs out about the answers that the server does not have. */
const props = defineProps<{ open: boolean }>()
defineEmits<{ cancel: []; logout: [] }>()

type ModalDialogElement = HTMLElement & { show?: () => void; hide?: () => void }
const dialogRef = ref<ModalDialogElement | null>(null)
const { items, unsent } = useLeftAnswers()
const lost = shallowRef<readonly LeftAnswer[]>([])

function follow(open: boolean) {
  if (open) lost.value = [...items.value, ...unsent()]
  if (open) dialogRef.value?.show?.()
  else dialogRef.value?.hide?.()
}
watch(() => props.open, follow)
onMounted(() => { if (props.open) follow(true) })
</script>

<template>
  <nldd-modal-dialog
    ref="dialogRef"
    variant="alert"
    text="Je hebt antwoorden die niet zijn opgeslagen"
    supporting-text="Log je uit, dan gaan ze verloren. Kopieer eerst wat je wilt bewaren."
    @close="$emit('cancel')"
  >
    <nldd-button slot="actions" appearance="primary" text="Annuleer" @click="$emit('cancel')"></nldd-button>
    <nldd-button slot="actions" appearance="destructive" text="Toch uitloggen" @click="$emit('logout')"></nldd-button>
    <LeftAnswerList :items="lost" />
  </nldd-modal-dialog>
</template>
