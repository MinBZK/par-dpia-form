<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import '@nldd/design-system/button'
import '@nldd/design-system/divider'
import '@nldd/design-system/modal-dialog'
import '@nldd/design-system/rich-text'
import '@nldd/design-system/spacer'
import '@nldd/design-system/title'
import { useKeptWork, type KeptWork } from '../documents/keptWork'
import { useLeftAnswers, type LeftAnswer } from '../documents/leftAnswers'
import LeftAnswerList from './LeftAnswerList.vue'

/** Asks somebody who logs out about the answers that the server does not have. */
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ cancel: []; logout: [] }>()

type ModalDialogElement = HTMLElement & { show?: () => void; hide?: () => void }
const dialogRef = ref<ModalDialogElement | null>(null)
const { items, unsent } = useLeftAnswers()
const { works } = useKeptWork()
const router = useRouter()
const lost = shallowRef<readonly LeftAnswer[]>([])
const waiting = shallowRef<readonly KeptWork[]>([])
const whatToDo = computed(() => {
  const assessments = `${waiting.value.length === 1 ? 'het assessment' : 'de assessments'} hieronder`
  if (waiting.value.length === 0) return 'Kopieer eerst wat je wilt bewaren.'
  if (lost.value.length === 0) return `Open eerst ${assessments}, dan worden ze opgeslagen.`
  return `Kopieer eerst wat je wilt bewaren en open ${assessments}.`
})

function follow(open: boolean) {
  if (!open) {
    dialogRef.value?.hide?.()
    return
  }
  lost.value = [...items.value, ...unsent()]
  waiting.value = works.value
  dialogRef.value?.show?.()
}
function goTo(assessmentId: string) {
  emit('cancel')
  void router.push(`/assessment/${assessmentId}`)
}
watch(() => props.open, follow)
onMounted(() => { if (props.open) follow(true) })
</script>

<template>
  <nldd-modal-dialog
    ref="dialogRef"
    variant="alert"
    text="Je hebt antwoorden die niet zijn opgeslagen"
    :supporting-text="`Log je uit, dan gaan ze verloren. ${whatToDo}`"
    @close="$emit('cancel')"
  >
    <nldd-button slot="actions" appearance="primary" text="Annuleer" @click="$emit('cancel')"></nldd-button>
    <nldd-button slot="actions" appearance="destructive" text="Toch uitloggen" @click="$emit('logout')"></nldd-button>
    <LeftAnswerList :items="lost" />
    <section v-for="({ assessmentId, assessmentName }, index) in waiting" :key="assessmentId" :aria-labelledby="`kept-work-${assessmentId}`">
      <template v-if="index + lost.length > 0">
        <nldd-spacer size="24"></nldd-spacer>
        <nldd-divider></nldd-divider>
        <nldd-spacer size="24"></nldd-spacer>
      </template>
      <nldd-title size="display-5"><h2 :id="`kept-work-${assessmentId}`">{{ assessmentName }}</h2></nldd-title>
      <nldd-spacer size="8"></nldd-spacer>
      <nldd-rich-text>
        <p>Wat je hier het laatst invulde, is nog niet opgeslagen. Dat gebeurt als je het assessment opent.</p>
      </nldd-rich-text>
      <nldd-spacer size="12"></nldd-spacer>
      <nldd-button appearance="secondary" size="sm" text="Open assessment"
        :accessible-label="`Open assessment: ${assessmentName}`" @click="goTo(assessmentId)"></nldd-button>
    </section>
  </nldd-modal-dialog>
</template>
