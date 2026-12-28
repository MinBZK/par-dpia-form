<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import '@nldd/design-system/button'
import '@nldd/design-system/button-group'
import '@nldd/design-system/divider'
import '@nldd/design-system/rich-text'
import '@nldd/design-system/spacer'
import '@nldd/design-system/title'
import { useLeftAnswers, type LeftAnswer } from '../documents/leftAnswers'

defineProps<{ items: readonly LeftAnswer[]; removable?: boolean }>()
defineEmits<{ remove: [id: number] }>()

const { openForm, storedNow } = useLeftAnswers()

const COPY_STATES = {
  idle: { label: 'Kopieer', icon: 'copy', feedback: '' },
  done: { label: 'Gekopieerd', icon: 'check-mark', feedback: 'Je antwoord is gekopieerd naar het klembord.' },
  error: {
    label: 'Kopiëren mislukt',
    icon: 'exclamation-triangle',
    feedback: 'Kopiëren naar het klembord lukte niet. Selecteer de tekst en kopieer die zelf.',
  },
}
const copied = ref<{ id: number; state: 'done' | 'error' }>()
let revertTimer: ReturnType<typeof setTimeout> | undefined
onUnmounted(() => clearTimeout(revertTimer))

const copyStateOf = ({ id }: LeftAnswer) => COPY_STATES[copied.value?.id === id ? copied.value.state : 'idle']

async function copy({ id, mine }: LeftAnswer) {
  clearTimeout(revertTimer)
  try {
    await navigator.clipboard.writeText(mine!)
    copied.value = { id, state: 'done' }
  } catch {
    copied.value = { id, state: 'error' }
  }
  revertTimer = setTimeout(() => { copied.value = undefined }, 2500)
}

function textsOf(item: LeftAnswer): { heading: string; text: string }[] {
  const stored = storedNow(item)
  const isInForm = openForm.value?.assessmentId === item.assessmentId
  return [
    ...(item.mine === null ? [] : [{ heading: 'Wat jij had', text: item.mine }]),
    ...(stored === null ? [] : [{ heading: isInForm ? 'Wat er nu staat' : 'Wat er stond', text: stored }]),
  ]
}

const linesOf = (text: string) => text.split('\n').filter((line) => line.trim() !== '')
</script>

<template>
  <div>
    <section v-for="(item, index) in items" :key="item.id" :aria-labelledby="`left-answer-${item.id}`">
      <template v-if="index > 0">
        <nldd-spacer size="24"></nldd-spacer>
        <nldd-divider></nldd-divider>
        <nldd-spacer size="24"></nldd-spacer>
      </template>
      <!-- In the slots: an attribute would read ** in a name or an answer as bold. -->
      <nldd-title size="display-5">
        <p slot="overline">{{ item.assessmentName }}</p>
        <h2 :id="`left-answer-${item.id}`" tabindex="-1">{{ item.question }}</h2>
      </nldd-title>
      <nldd-spacer size="8"></nldd-spacer>
      <nldd-rich-text><p>{{ item.why }}</p></nldd-rich-text>
      <template v-for="{ heading, text } in textsOf(item)" :key="heading">
        <nldd-spacer size="16"></nldd-spacer>
        <nldd-title size="display-6" heading-level="3" :text="heading"></nldd-title>
        <nldd-rich-text spacing="tight">
          <p v-for="(line, at) in linesOf(text)" :key="at">{{ line }}</p>
        </nldd-rich-text>
      </template>
      <template v-if="item.mine !== null || removable">
        <nldd-spacer size="12"></nldd-spacer>
        <nldd-button-group>
          <nldd-button v-if="item.mine !== null" appearance="secondary" size="sm"
            :start-icon="copyStateOf(item).icon" :text="copyStateOf(item).label"
            :accessible-label="`${copyStateOf(item).label}: ${item.question}`"
            @click="copy(item)"></nldd-button>
          <nldd-button v-if="removable" appearance="neutral-transparent" size="sm" start-icon="trash"
            text="Haal van de lijst" :accessible-label="`Haal van de lijst: ${item.question}`"
            @click="$emit('remove', item.id)"></nldd-button>
        </nldd-button-group>
      </template>
      <p class="sr-only" role="status" aria-live="polite">{{ copyStateOf(item).feedback }}</p>
    </section>
  </div>
</template>
