<script setup lang="ts">
import { computed } from 'vue'
import { FormType } from '../models/dpia'
import { useReferences, type ReferenceInspiration } from '../composables/useReferences'
import { type FlatTask } from '../stores/tasks'
import { type AnswerValue } from '../stores/answers'

const props = defineProps<{
  task: FlatTask
}>()

const { getInspirationsForTask } = useReferences()

const FORM_NAMES: Record<FormType, string> = {
  [FormType.PRE_SCAN]: 'de pre-scan',
  [FormType.DPIA]: 'de DPIA',
  [FormType.IAMA]: 'het IAMA',
  [FormType.AIIA]: 'het AIIA',
}

interface InspirationEntry extends ReferenceInspiration {
  key: string
  origin: string
  entryLabel: string
  text: string
}

interface InspirationGroup {
  key: string
  message?: string
  entries: InspirationEntry[]
}

const formatAnswer = (answer: AnswerValue): string => {
  if (Array.isArray(answer)) return answer.join(', ')
  if (typeof answer !== 'string') return ''
  if (answer === 'true') return 'Ja'
  if (answer === 'false') return 'Nee'
  return answer
}

const groups = computed<InspirationGroup[]>(() => {
  // 1 verwijzijng kan meerdere antwoorden geven. blijven als groep samen voor betere
  //leesbaaheid
  const grouped = new Map<string, InspirationGroup>()
  for (const inspiration of getInspirationsForTask(props.task)) {
    const key = `${inspiration.sourceNamespace}:${inspiration.referenceSourceTaskId}`
    let group = grouped.get(key)
    if (!group) {
      group = { key, message: inspiration.message, entries: [] }
      grouped.set(key, group)
    }

    group.entries.push({
      ...inspiration,
      key: `${inspiration.sourceNamespace}:${inspiration.sourceInstanceId}`,
      origin: inspiration.scope === 'cross'
        ? FORM_NAMES[inspiration.sourceNamespace]
        : 'dit formulier',
      entryLabel: inspiration.sourceInstanceIndex === undefined
        ? ''
        : `, invoer ${inspiration.sourceInstanceIndex + 1}`,
      text: formatAnswer(inspiration.answer),
    })
  }
  return Array.from(grouped.values())
})
</script>


<template>
  <div v-if="groups.length > 0" class="rvo-margin-block-end--md">
    <div v-for="group in groups" :key="group.key"
      class="rvo-alert rvo-alert--info rvo-alert--padding-sm reference-inspirations__alert" role="note">
      <div class="rvo-alert__container">
        <span class="utrecht-icon rvo-icon rvo-icon-info rvo-icon--xl rvo-status-icon-info"
          role="img" aria-label="Inspiratie"></span>
        <div class="rvo-alert-text">
          <p v-if="group.message?.trim()" class="small-text">{{ group.message }}</p>
          <div v-for="item in group.entries" :key="item.key">
            <p>
              <strong>Inspiratie uit {{ item.origin }} – vraag {{ item.sourceTaskId }}{{ item.entryLabel }}
                ({{ item.sourceTaskTitle }}):</strong>
            </p>
            <p class="preserve-whitespace">{{ item.text }}</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
