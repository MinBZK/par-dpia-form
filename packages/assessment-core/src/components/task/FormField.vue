<script setup lang="ts">
import { useTaskDependencies } from '../../composables/useTaskDependencies'
import { FormType, type Option, TaskTypeValue } from '../../models/dpia'
import { useAnswerStore } from '../../stores/answers'
import { type FlatTask } from '../../stores/tasks'
import { useTaskStore } from '../../stores/tasks'
import { usePrefixQuestionIds } from '../../composables/usePrefixQuestionIds'
import { useReferences } from '../../composables/useReferences'
import ReferenceInspirations from '../ReferenceInspirations.vue'
import ReferenceSuggestions from '../ReferenceSuggestions.vue'
import ImageField from './ImageField.vue'
import UiButton from '../ui/UiButton.vue'
import { autoGrowTextarea } from '../../utils/autoGrowTextarea'
import { renderMarkdownToHtml } from '../../utils/markdown'
import { diffWords, hasChanges } from '../../utils/textDiff'
import { computed, ref, onMounted, nextTick, watch, inject } from 'vue'

const props = defineProps<{
  task: FlatTask
  instanceId: string
  label?: string
  description?: string
}>()

const answerStore = useAnswerStore()
const taskStore = useTaskStore()
type ReformulationTask = { id: string; task: string; description?: string }
type ReformulateText = (task: ReformulationTask, answer: string) => Promise<string>  //for testing...
type CorpusSuggestion = { id: string; title: string; text: string; similarity: number }
type GetSuggestions = (
  task: Pick<FlatTask, 'task' | 'description'>,
  answer: string,
) => Promise<{ answer: string | null; matches: CorpusSuggestion[] }>
const reformulateText = inject<ReformulateText | undefined>('aiia-reformulate-text', undefined)
const getSuggestions = inject<GetSuggestions | undefined>('aiia-rag-suggest-text', undefined)
const { getSourceOptions, getDependencySourceTaskId } = useTaskDependencies()
const { getPrefillValueForTask } = useReferences()

const prefixQuestionIds = usePrefixQuestionIds()

const displayLabel = computed(() => {
  if (!props.label) return props.label
  if (prefixQuestionIds.value && props.task.is_official_id !== false) {
    return `${props.task.id} ${props.label}`
  }
  return props.label
})

function getSourceTaskId(task: FlatTask): string {
  const sourceIdWithPath = getDependencySourceTaskId.value(task);
  return sourceIdWithPath?.split('.')[0] || '';
}

const dependencyTaskName = computed(() => {
  const sourceId = getSourceTaskId(props.task);
  if (!sourceId) return '';

  try {
    const sourceTask = taskStore.taskById(sourceId);
    return sourceTask.task;
  } catch (error) {
    return '';
  }
});


function convertStringValue(value: string | null, typeSpec: string): null | string | boolean {
  if (value === null) return null

  const types = typeSpec.split('|')

  if (value === 'null' && types.includes('null')) return null
  if (value.toLowerCase() === 'true') return true
  if (value.toLowerCase() === 'false') return false
  return String(value)
}

const currentValue = computed(() => {
  const storedAnswer = answerStore.getAnswer(props.instanceId)

  const referencedValue = getPrefillValueForTask(props.task)

  // If there's a referenced value and no stored answer yet,
  // STORE IT IMMEDIATELY and then return it
  if (referencedValue !== null && storedAnswer === null) {
    // Store the value in the answer store
    answerStore.setAnswer(props.instanceId, String(referencedValue))
    // Return the newly stored value
    return referencedValue
  }

  // If there is no stored answer but a default value exists, use the default value.
  if (storedAnswer === null && props.task.defaultValue !== undefined) {
    if (props.task.valueType && ['boolean', 'boolean|null'].includes(props.task.valueType)) {
      if (typeof props.task.defaultValue === 'string') {
        return convertStringValue(props.task.defaultValue, props.task.valueType)
      } else {
        return props.task.defaultValue
      }
    } else if (typeof props.task.defaultValue === 'string') {
      return props.task.defaultValue
    }
  }

  // If necessary convert booleans string arrays to correct type.
  if (props.task.valueType && ['boolean', 'boolean|null'].includes(props.task.valueType)) {
    return convertStringValue(storedAnswer as string | null, props.task.valueType)
  } else if (props.task.valueType === 'string[]') {
    if (Array.isArray(storedAnswer)) {
      return storedAnswer
    } else if (storedAnswer) {
      return [storedAnswer]
    } else {
      return []
    }
  }
  return storedAnswer
})

function safeString(value: string | boolean | null): string {
  return value !== null ? String(value) : ''
}

// The label carries the definition markup; the value stays the stored answer.
function optionLabel(option: Option): string {
  return option.label ?? safeString(option.value)
}

const hasType = (typeToCheck: TaskTypeValue): boolean => {
  return props.task.type?.includes(typeToCheck) || false
}

const textareaRef = ref<HTMLTextAreaElement | null>(null)
const showPreview = ref(false)
const isReformulating = ref(false)   //testing,,,
const reformulationSuggestion = ref('')
const reformulationError = ref<string | null>(null)
const isSuggesting = ref(false)
const ragAnswerSuggestion = ref<string | null>(null)
const corpusSuggestions = ref<CorpusSuggestion[]>([])
const showCorpusSuggestions = ref(false)
const corpusSuggestionError = ref<string | null>(null)
const canReformulate = computed(() =>
  taskStore.activeNamespace === FormType.AIIA && Boolean(reformulateText),
)
const canSuggest = computed(() =>
  taskStore.activeNamespace === FormType.AIIA && Boolean(getSuggestions),
)
const hasMinimumReformulationLength = computed(() =>
  Array.from(String(currentValue.value ?? '').trim()).length >= 40,
)

const renderedHtml = computed(() => {
  if (!showPreview.value) return ''
  return renderMarkdownToHtml(String(currentValue.value ?? ''))
})

// Re-trigger auto-grow and restore focus when switching back from preview to edit
watch(showPreview, (preview) => {
  if (!preview) {
    nextTick(() => {
      /* istanbul ignore else @preserve -- unreachable: when showPreview turns
         false the textarea (v-if="!showPreview") is always re-rendered before
         this nextTick callback runs, so textareaRef is guaranteed to be set. */
      if (textareaRef.value) {
        autoGrowTextarea(textareaRef.value)
        textareaRef.value.focus()
      }
    })
  }
})

onMounted(() => {
  nextTick(() => {
    if (textareaRef.value) {
      autoGrowTextarea(textareaRef.value)
    }
  })
})

watch(currentValue, () => {
  nextTick(() => {
    if (textareaRef.value) {
      autoGrowTextarea(textareaRef.value)
    }
  })
})

// After a suggestion is adopted its button disappears; move keyboard focus to
// the textarea. Leaving preview mode focuses it through the showPreview watcher.
const focusAfterAdopt = () => {
  if (showPreview.value) {
    showPreview.value = false
    return
  }
  nextTick(() => textareaRef.value?.focus())
}

// Text input and textarea handler (reform added)
const handleTextInput = (event: Event) => {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement
  answerStore.setAnswer(props.instanceId, target.value)
  reformulationSuggestion.value = ''
  reformulationError.value = null
  ragAnswerSuggestion.value = null
  corpusSuggestions.value = []
  showCorpusSuggestions.value = false
  corpusSuggestionError.value = null
  if (target instanceof HTMLTextAreaElement) {
    autoGrowTextarea(target)
  }
}

const requestReformulation = async () => { //testing...
  const answer = String(currentValue.value ?? '').trim()
  if (!reformulateText || !hasMinimumReformulationLength.value || isReformulating.value) return

  isReformulating.value = true
  reformulationSuggestion.value = ''
  reformulationError.value = null
  try {
    const suggestion = await reformulateText(props.task, answer)
    if (String(currentValue.value ?? '').trim() !== answer) {
      reformulationError.value = 'Je tekst is ondertussen gewijzigd. Vraag opnieuw om een voorstel voor de bijgewerkte tekst.'
      return
    }
    if (!suggestion.trim()) {
      throw new Error('Het taalmodel heeft geen tekstvoorstel teruggegeven.')
    }
    reformulationSuggestion.value = suggestion.trim()
  } catch (error) {
    reformulationError.value = error instanceof Error
      ? `Herformuleren is niet gelukt: ${error.message}`
      : 'Herformuleren is niet gelukt door een onbekende fout.'
  } finally {
    isReformulating.value = false
  }
}

const requestCorpusSuggestions = async () => {
  const answer = String(currentValue.value ?? '').trim()
  if (!getSuggestions || !hasMinimumReformulationLength.value || isSuggesting.value) return

  isSuggesting.value = true
  ragAnswerSuggestion.value = null
  corpusSuggestions.value = []
  showCorpusSuggestions.value = false
  corpusSuggestionError.value = null
  try {
    const result = await getSuggestions(
      { task: props.task.task, description: props.task.description },
      answer,
    )
    if (String(currentValue.value ?? '').trim() !== answer) {
      corpusSuggestionError.value = 'Je tekst is ondertussen gewijzigd. Vraag opnieuw om suggesties voor de bijgewerkte tekst.'
      return
    }
    if (result.matches.length > 0 && !result.answer?.trim()) {
      throw new Error('Het taalmodel heeft geen antwoordvoorstel teruggegeven.')
    }
    ragAnswerSuggestion.value = result.answer?.trim() || null
    corpusSuggestions.value = result.matches
    showCorpusSuggestions.value = true
  } catch (error) {
    corpusSuggestionError.value = error instanceof Error
      ? `Suggesties ophalen is niet gelukt: ${error.message}`
      : 'Suggesties ophalen is niet gelukt door een onbekende fout.'
  } finally {
    isSuggesting.value = false
  }
}

// word level diff; zie wat er veranderd is in het antwoord
const reformulationDiff = computed(() => {
  if (!reformulationSuggestion.value) return []
  return diffWords(String(currentValue.value ?? ''), reformulationSuggestion.value)
})

const reformulationHasChanges = computed(() => hasChanges(reformulationDiff.value))

const adoptReformulation = () => {
  if (!reformulationSuggestion.value) return
  answerStore.setAnswer(props.instanceId, reformulationSuggestion.value)
  reformulationSuggestion.value = ''
  reformulationError.value = null
  nextTick(() => textareaRef.value?.focus())
}

const discardReformulation = () => {
  reformulationSuggestion.value = ''
  reformulationError.value = null
  nextTick(() => textareaRef.value?.focus())
}

const adoptRagSuggestion = () => {
  if (!ragAnswerSuggestion.value) return
  answerStore.setAnswer(props.instanceId, ragAnswerSuggestion.value)
  ragAnswerSuggestion.value = null
  corpusSuggestions.value = []
  showCorpusSuggestions.value = false
  nextTick(() => textareaRef.value?.focus())
}

const discardRagSuggestion = () => {
  ragAnswerSuggestion.value = null
  corpusSuggestions.value = []
  showCorpusSuggestions.value = false
  nextTick(() => textareaRef.value?.focus())
}

// Select handler
const handleSelectInput = (event: Event) => {
  const target = event.target as HTMLSelectElement
  answerStore.setAnswer(props.instanceId, target.value)
}

// Radio handler
const handleRadioInput = (event: Event) => {
  const target = event.target as HTMLInputElement
  answerStore.setAnswer(props.instanceId, target.value)
}

// Checkbox handler
const handleCheckboxInput = (event: Event) => {
  const target = event.target as HTMLInputElement
  const value = target.value
  const isChecked = target.checked
  let selectedValues = Array.isArray(currentValue.value)
    ? [...(currentValue.value as string[])]
    : []

  if (isChecked && value !== null && !selectedValues.includes(value)) {
    selectedValues.push(value)
  } else if (!isChecked && value !== null && selectedValues.includes(value)) {
    selectedValues = selectedValues.filter((item) => item != value)
  }
  answerStore.setAnswer(props.instanceId, selectedValues)
}
</script>

<template>
  <div v-if="label" class="rvo-form-field__label rvo-margin-block-end--xs">
    <label class="rvo-label" :id="`label-${task.id}-${instanceId}`">
      <span v-html="displayLabel"></span>
    </label>
    <!-- FRIA tag is a link (interactive content) so it must NOT live inside the
         <label> (invalid HTML + pollutes the field's accessible name). Kept as a
         sibling within the same rvo-form-field__label wrapper for visual adjacency. -->
    <a v-if="task.in_fria" class="rvo-tag rvo-tag--info rvo-tag--with-icon form-field__fria-tag"
      href="https://eur-lex.europa.eu/legal-content/NL/TXT/HTML/?uri=OJ:L_202401689#art_27"
      target="_blank" rel="noopener noreferrer"
      title="Dit correspondeert met een vereiste uit art. 27 van de AI Verordening">
      art. 27 AI-verordening
      <span class="utrecht-icon rvo-icon rvo-icon-externe-link rvo-icon--sm" role="img" aria-label="Opent in nieuw tabblad"></span>
    </a>
    <button v-if="hasType('open_text')" type="button"
      class="open-text-field__toggle"
      :aria-pressed="showPreview"
      :aria-label="showPreview ? 'Bewerken' : 'Lezen'"
      @click="showPreview = !showPreview">
      <span class="utrecht-icon rvo-icon rvo-icon--sm"
        :class="showPreview ? 'rvo-icon-document-met-potlood' : 'rvo-icon-oog'"></span>
      {{ showPreview ? 'Bewerken' : 'Lezen' }}
    </button>
    <div v-if="description" class="utrecht-form-field-description" :id="`description-${task.id}-${instanceId}`">
      <span v-html="description"></span>
    </div>
  </div>

  <!-- toont inspiratie -->
  <ReferenceInspirations :task="task" />

  <!-- Bied antwoorden aan die de gebruiker desgewenst kan overnemen. -->
  <ReferenceSuggestions :task="task" :instanceId="instanceId" @adopted="focusAfterAdopt" />

  <!-- Text input field -->
  <div v-if="hasType('text_input')" class="field-group rvo-margin-block-end--md">
    <input :id="`field-${task.id}-${instanceId}`" type="text"
      class="utrecht-textbox utrecht-textbox--html-input utrecht-textbox--lg" dir="auto"
      :aria-labelledby="label ? `label-${task.id}-${instanceId}` : undefined" :value="currentValue"
      @input="handleTextInput" />
  </div>

  <!-- Text area with markdown support -->
  <div v-if="hasType('open_text')" class="open-text-field rvo-margin-block-end--md">
    <textarea v-if="!showPreview" ref="textareaRef" :id="`field-${task.id}-${instanceId}`"
      class="utrecht-textarea utrecht-textarea--html-textarea" dir="auto"
      :aria-labelledby="label ? `label-${task.id}-${instanceId}` : undefined" rows="5"
      :value="currentValue as string | number | readonly string[] | null | undefined"
      @input="handleTextInput"></textarea>

    <div v-if="(canReformulate || canSuggest) && !showPreview" class="rvo-margin-block-start--sm">
      <div class="open-text-field__actions" role="group" aria-label="AI-hulp">
        <UiButton
          v-if="canReformulate"
          variant="secondary"
          icon="document-met-potlood"
          :label="isReformulating ? 'Tekst wordt herformuleerd...' : 'Tekst herformuleren'"
          :disabled="isReformulating || !hasMinimumReformulationLength"
          @click="requestReformulation"
        />
        <UiButton
          v-if="canSuggest"
          variant="secondary"
          icon="lamp"
          :label="isSuggesting ? 'Suggesties ophalen...' : 'Krijg suggesties'"
          :disabled="isSuggesting || !hasMinimumReformulationLength"
          @click="requestCorpusSuggestions"
        />
      </div>
      <p class="small-text rvo-margin-block-start--xs">
        Vul minimaal 40 tekens in. Je tekst wordt verwerkt door een AI-dienst. AI kan fouten maken; controleer altijd zelf of het antwoord klopt.
      </p>
      <div v-if="reformulationError" class="rvo-alert rvo-alert--warning rvo-alert--padding-sm" role="alert">
        {{ reformulationError }}
      </div>
      <div v-if="corpusSuggestionError" class="rvo-alert rvo-alert--warning rvo-alert--padding-sm" role="alert">
        {{ corpusSuggestionError }}
      </div>
      <div v-if="showCorpusSuggestions" class="rvo-card rvo-margin-block-start--sm" role="status">
        <p v-if="!ragAnswerSuggestion">
          Er zijn geen passende suggesties gevonden in de kennisbank.
        </p>
        <template v-else>
          <p class="small-text rvo-margin-block-end--xs">Voorstel op basis van het antwoord en gevonden bronnen</p>
          <p class="preserve-whitespace rvo-margin-block-end--sm">{{ ragAnswerSuggestion }}</p>
          <details class="rvo-margin-block-end--sm">
            <summary class="rvo-margin-block-end--xs">Gebruikte bronnen ({{ corpusSuggestions.length }})</summary>
            <ul>
              <li v-for="suggestion in corpusSuggestions" :key="suggestion.id">
                <strong>{{ suggestion.title }}</strong>
                <p class="preserve-whitespace">{{ suggestion.text }}</p>
              </li>
            </ul>
          </details>
          <div class="open-text-field__actions" role="group" aria-label="Voorstel uit de kennisbank">
            <UiButton variant="primary" label="Accepteren" @click="adoptRagSuggestion" />
            <UiButton variant="secondary" label="Verwerpen" @click="discardRagSuggestion" />
          </div>
        </template>
      </div>
      <div v-if="reformulationSuggestion" class="rvo-card rvo-margin-block-start--sm" role="status">
        <p class="small-text rvo-margin-block-end--xs">
          Voorstel herformulering
        </p>
        <p class="preserve-whitespace rvo-margin-block-end--sm">{{ reformulationSuggestion }}</p>
        <details v-if="reformulationHasChanges" class="rvo-margin-block-end--sm">
          <summary class="rvo-margin-block-end--xs">Bekijk wijzigingen</summary>
          <p class="reformulation-diff preserve-whitespace">
            <template v-for="(segment, index) in reformulationDiff" :key="index">
              <del v-if="segment.type === 'removed'" class="reformulation-diff__removed">{{ segment.value }}</del>
              <ins v-else-if="segment.type === 'added'" class="reformulation-diff__added">{{ segment.value }}</ins>
              <span v-else>{{ segment.value }}</span>
            </template>
          </p>
        </details>
        <p v-if="!reformulationHasChanges" class="small-text rvo-margin-block-end--sm">
          Het taalmodel stelt geen wijzigingen voor.
        </p>
        <div class="open-text-field__actions" role="group" aria-label="Voorstel voor herformulering">
          <UiButton variant="primary" label="Accepteren" @click="adoptReformulation" />
          <UiButton variant="secondary" label="Verwerpen" @click="discardReformulation" />
        </div>
      </div>
    </div>

    <div v-else-if="showPreview"
      class="markdown-preview" dir="auto"
      role="region"
      :aria-label="'Voorbeeld van de opmaak'"
      v-html="renderedHtml">
    </div>
  </div>

  <!-- Select radio -->
  <div v-else-if="hasType('radio_option')" class="field-group rvo-margin-block-end--md">
    <div>
      <div class="rvo-radio-button__group">
        <label v-for="option in task.options!" :key="String(option.value || '')" class="rvo-radio-button"
          :for="`${task.id}-${instanceId}-${option.value}`">
          <input :id="`${task.id}-${instanceId}-${option.value}`" :value="option.value"
            :checked="currentValue === option.value" :name="`group-${task.id}-${instanceId}`" type="radio"
            class="utrecht-radio-button" @change="handleRadioInput" />
          <span v-html="optionLabel(option)"></span>
        </label>
      </div>
    </div>
  </div>

  <!-- Select dropdown -->
  <div v-else-if="hasType('select_option')" class="field-group rvo-margin-block-end--md">
    <div class="rvo-select-wrapper">
      <select :id="`field-${task.id}-${instanceId}`" class="utrecht-select utrecht-select--html-select"
        :aria-labelledby="label ? `label-${task.id}-${instanceId}` : undefined" :value="currentValue"
        @input="handleSelectInput">
        <option value="" disabled selected>Selecteer een optie</option>
        <option v-for="option in task.options" :key="String(option.value || '')" :value="option.value"
          v-html="option.value">
        </option>
      </select>
    </div>
  </div>

  <!-- Multi-select checkboxes in scrollable container -->
  <div v-else-if="hasType('multiselect_scrollable')" class="field-group rvo-margin-block-end--md">
    <div class="multiselect-scrollable">
      <div class="rvo-checkbox__group">
        <label v-for="option in task.options!" :key="safeString(option.value)"
          class="rvo-checkbox rvo-checkbox--not-checked multiselect-scrollable__option" :for="`${task.id}-${instanceId}-ms-${safeString(option.value)}`">
          <input :id="`${task.id}-${instanceId}-ms-${safeString(option.value)}`" :value="option.value"
            :checked="Array.isArray(currentValue) && (currentValue as string[]).includes(safeString(option.value))"
            :name="`group-${task.id}-${instanceId}`" @change="handleCheckboxInput" class="rvo-checkbox__input"
            type="checkbox" />
          <span>{{ option.value }}</span>
        </label>
      </div>
    </div>
  </div>

  <!-- Select checkbox -->
  <!-- TODO: this now always assumes the options come from a source via a dependency. We need to
  refactor.-->
  <div v-else-if="hasType('checkbox_option')" class="field-group rvo-margin-block-end--md">
    <div v-if="getSourceOptions(task).length > 0">
      <div class="rvo-checkbox__group">
        <label v-for="option in getSourceOptions(task)" :key="option" class="rvo-checkbox rvo-checkbox--not-checked"
          :for="`${task.id}-${instanceId}-${option}`">
          <input :id="`${task.id}-${instanceId}-${option}`" :value="option"
            :checked="Array.isArray(currentValue) && (currentValue as string[]).includes(option)"
            :name="`group-${task.id}-${instanceId}`" @change="handleCheckboxInput" class="rvo-checkbox__input"
            type="checkbox" />
          <!-- option is a user free-text answer (getSourceOptions): render as text, not v-html. -->
          <span>{{ option }}</span>
        </label>
      </div>
    </div>
    <div v-else-if="task.options && task.options.length > 0">
      <div class="rvo-checkbox__group">
        <label v-for="option in task.options!" :key="safeString(option.value)"
          class="rvo-checkbox rvo-checkbox--not-checked" :for="`${task.id}-${instanceId}-${safeString(option.value)}`">
          <input :id="`${task.id}-${instanceId}-${safeString(option.value)}`" :value="option.value"
            :checked="Array.isArray(currentValue) && (currentValue as string[]).includes(safeString(option.value))"
            :name="`group-${task.id}-${instanceId}`" @change="handleCheckboxInput" class="rvo-checkbox__input"
            type="checkbox" />
          <span v-html="optionLabel(option)"></span>
        </label>
      </div>
    </div>
    <div v-else class="rvo-text--error">
      <div v-if="!['0', '18', '19', '20'].includes(getSourceTaskId(task))">
        Vul eerst sectie {{ getSourceTaskId(task) }} "{{ dependencyTaskName }}" in.
      </div>
      <div v-else>
        Vul eerst sectie "{{ dependencyTaskName }}" in.
      </div>
    </div>
  </div>



  <!-- Date input -->
  <div v-else-if="hasType('date')" class="field-group rvo-margin-block-end--md">
    <input :id="`field-${task.id}-${instanceId}`" type="date"
      class="utrecht-textbox utrecht-textbox--html-input utrecht-textbox--md" dir="auto"
      :aria-labelledby="label ? `label-${task.id}-${instanceId}` : undefined" :value="currentValue"
      @input="handleTextInput" />
  </div>

  <!-- Image upload -->
  <ImageField v-else-if="hasType('image')" :task="task" :instanceId="instanceId" :label="label" :description="description" />
</template>
