<script setup lang="ts">
import { ref, onMounted, computed, inject, watch } from 'vue'
import { FormType } from '../models/dpia'
import { HEADING_LEVEL_KEY } from '../injectionKeys'
import { usePreScanReferences, type PreScanReference } from '../composables/usePreScanReferences'
import { useAnswerStore, type AnswerValue } from '../stores/answers'
import { useTaskStore } from '../stores/tasks'
import UiAccordion from './ui/UiAccordion.vue'
import '@nldd/design-system/title'
import '@nldd/design-system/rich-text-editor'

const props = defineProps<{
  dpiaTaskId: string
}>()

const answerStore = useAnswerStore()
const taskStore = useTaskStore()
const headingLevel = inject(HEADING_LEVEL_KEY, ref<1 | 2>(1))

interface PreScanDataItem {
  taskId: string;
  taskTitle: string;
  answer: AnswerValue;
  isMarkdown: boolean;
}

const { getPreviewDataForSection } = usePreScanReferences()
const preScanAnswers = ref<PreScanDataItem[]>([])
const hasPreScanData = computed(() => preScanAnswers.value.length > 0)

// Load Pre-scan answers that reference this DPIA section
const loadPreScanAnswers = () => {
  preScanAnswers.value = getPreviewDataForSection(props.dpiaTaskId)
}


onMounted(loadPreScanAnswers)
watch(() => props.dpiaTaskId, loadPreScanAnswers)

// Format answer for display
const formatAnswer = (answer: AnswerValue): string => {
  if (answer === null || answer === undefined) {
    return '';
  }

  if (Array.isArray(answer)) {
    return answer.join(', ');
  }

  if (answer === 'true') {
    return 'Ja';
  } else if (answer === 'false') {
    return 'Nee';
  }

  if (typeof answer === 'object') {
    return '';
  }

  return answer;
}
</script>
<template>
  <UiAccordion v-if="hasPreScanData" open>
    <template #title>
      <nldd-title size="display-5">
        <component :is="`h${headingLevel + 1}`">Informatie uit pre-scan</component>
        <p slot="supporting-text">Je hebt in de pre-scan informatie ingevuld die mogelijk relevant is.</p>
      </nldd-title>
    </template>
    <div v-for="item in preScanAnswers" :key="item.taskId">
      <p><strong>{{ item.taskId }}. {{ item.taskTitle }}</strong></p>
      <!-- Pre-scan answers are user input: never v-html, to prevent stored XSS. -->
      <!-- The field it was written in, read-only, so the formatting looks the same. -->
      <nldd-rich-text-editor v-if="item.isMarkdown" embedded readonly rows="1" dir="auto"
        :accessible-label="`${item.taskId}. ${item.taskTitle}`"
        :value="formatAnswer(item.answer)"></nldd-rich-text-editor>
      <p v-else>{{ formatAnswer(item.answer) }}</p>
    </div>
  </UiAccordion>
</template>
