<script setup lang="ts">
import { ref, computed, inject } from 'vue'
import ExportPdfInfo from './ExportPdfInfo.vue'
import '@nldd/design-system/banner'
import '@nldd/design-system/button'
import '@nldd/design-system/container'
import '@nldd/design-system/title'
import '@nldd/design-system/rich-text'
import '@nldd/design-system/file-field'
import '@nldd/design-system/spacer'
import '@nldd/design-system/text'
import { type AssessmentState } from '../models/assessmentState'
import { importFromJson } from '../utils/jsonExport'
import { importFromPdf } from '../utils/pdfImport'
import { assertImportMatchesNamespace } from '../utils/importDetect'
import { useTaskStore } from '../stores/tasks'
import { FormType } from '../models/dpia'
import { HEADING_LEVEL_KEY } from '../injectionKeys'
import { STEP_HEADING_ID } from '../composables/useTaskNavigation'

const emit = defineEmits<{
  (e: 'start', fileData?: AssessmentState): void
}>()

const uploadedFile = ref<File | null>(null)
const fileUploadError = ref<string | null>(null)
const isProcessing = ref(false)
const taskStore = useTaskStore()
const headingLevel = inject(HEADING_LEVEL_KEY, ref<1 | 2>(1))

const introText = computed(() => {
  if (taskStore.activeNamespace === FormType.DPIA) {
    return "Deze tool begeleidt je stap voor stap bij het uitvoeren van een DPIA. De rapportage voldoet aan de eisen uit de AVG en het model DPIA Rijksdienst, en is geschikt voor verwerking in het verwerkingsregister.";
  } else if (taskStore.activeNamespace === FormType.IAMA) {
    return 'Deze tool begeleidt jouw projectteam stap voor stap bij het uitvoeren van een IAMA. Het Impact Assessment Mensenrechten en Algoritmes helpt bij het beoordelen van de impact van algoritmes op mensenrechten en publieke waarden.';
  } else {
    return 'Met de pre-scan toets je of een DPIA, DTIA, IAMA of KIA nodig is. De tool bevat een vragenlijst die helpt bij het inschatten van risicos en geeft op basis daarvan advies over het uitvoeren van een assessment.';
  }
})

const isGroupAssessment = computed(() => taskStore.activeNamespace === FormType.IAMA)

// A heading, not a sentence: nldd-title caps its text at 40ch, so anything
// longer wraps to two lines. The question itself moved to the line below,
// which is where the full sentence belongs anyway.
const uploadText = 'Verdergaan met een eerder bestand'

const uploadHint = computed(() => {
  if (taskStore.activeNamespace === FormType.DPIA) {
    return 'Heb je al eerder een pre-scan of DPIA in deze tool ingevuld voor deze gegevensverwerking? Upload dan hier het PDF- of JSON-bestand dat je hebt geëxporteerd om verder te werken.';
  } else if (taskStore.activeNamespace === FormType.IAMA) {
    return 'Heb je al eerder een IAMA in deze tool ingevuld? Upload dan hier het PDF- of JSON-bestand dat je hebt geëxporteerd om verder te werken.';
  } else {
    return 'Heb je al eerder een pre-scan in deze tool ingevuld voor deze gegevensverwerking? Upload dan hier het PDF- of JSON-bestand dat je hebt geëxporteerd om verder te werken.';
  }
})

const handleFileSelect = (event: Event) => {
  const files = (event as CustomEvent<{ files?: File[] }>).detail?.files ?? []
  uploadedFile.value = files[0] ?? null
  fileUploadError.value = null
}

const startDpia = async () => {
  isProcessing.value = true
  fileUploadError.value = null

  try {
    if (uploadedFile.value) {
      try {
        const file = uploadedFile.value
        const isPdf = file.name.toLowerCase().endsWith('.pdf')
        const fileData = isPdf ? await importFromPdf(file) : await importFromJson(file)
        assertImportMatchesNamespace(fileData, taskStore.activeNamespace)
        // Start with loaded state
        emit('start', fileData)
      } catch (error) {
        if (error instanceof Error) {
          fileUploadError.value = error.message
        } else {
          fileUploadError.value = 'Fout bij het uploaden van het bestand'
        }
        isProcessing.value = false
      }
    } else {
      // Start with empty state
      emit('start')
    }
  } catch (error) {
    isProcessing.value = false
    if (error instanceof Error) {
      fileUploadError.value = error.message
    } else {
      fileUploadError.value = 'Er is een onbekende fout opgetreden'
    }
  } finally {
    isProcessing.value = false
  }
}

const formTypeLabel = computed(() => {
  if (taskStore.activeNamespace === FormType.DPIA) return 'DPIA'
  if (taskStore.activeNamespace === FormType.IAMA) return 'IAMA'
  return 'pre-scan'
})

const formTypeArticle = computed(() => {
  return taskStore.activeNamespace === FormType.IAMA ? 'het' : 'de'
})
</script>

<template>
  <div class="task-section">
    <component :is="`h${headingLevel}`" :id="STEP_HEADING_ID" class="task-section__title">
      Start {{ formTypeArticle }} {{ formTypeLabel }}
    </component>

    <nldd-container gap="32">
      <div class="task-section__description" id="file-upload-helper">
        <p>{{ introText }}</p>
        <nldd-banner v-if="isGroupAssessment" variant="accent">
          <nldd-rich-text>
            <p>
              Het IAMA is een groepsproces en is niet bedoeld om individueel te doorlopen. Een gezamenlijke uitvoering
              zorgt voor betere en zorgvuldigere besluitvorming en een bredere borging. Informatie over
              groepssamenstelling en andere praktische tips zijn te vinden in de Inleiding en het
              <a
                href="https://www.rijksoverheid.nl/documenten/2026/02/16/toelichtingsdocument-impact-assessment-mensenrechten-en-algoritmes"
                target="_blank"
                rel="noopener noreferrer"
              >IAMA-toelichtingsdocument</a>.
            </p>
          </nldd-rich-text>
        </nldd-banner>
      </div>

      <!-- A heading of its own, so the upload step reads as a step instead of
           a third paragraph. Not nldd-form-section: that draws a rule above and
           below, which is meant for a stack of sections sharing their lines --
           a single one between other content just adds two stray rules. -->
      <div>
        <nldd-title size="display-5">
          <component :is="`h${headingLevel + 1}`">{{ uploadText }}</component>
        </nldd-title>
        <nldd-spacer size="8"></nldd-spacer>
        <nldd-text><p>{{ uploadHint }}</p></nldd-text>
        <nldd-spacer size="12"></nldd-spacer>
        <nldd-file-field accept=".json,.pdf"
          accessible-label="Eerder opgeslagen PDF- of JSON-bestand"
          @change="handleFileSelect"></nldd-file-field>
        <nldd-spacer size="16"></nldd-spacer>
        <ExportPdfInfo />
      </div>

      <nldd-container layout="wrap" gap="16">
        <nldd-button appearance="primary" :start-icon="isProcessing ? 'arrow-clockwise' : undefined"
          :text="isProcessing ? 'Bezig met laden...' : `Beginnen met ${formTypeArticle} ${formTypeLabel}`"
          :disabled="isProcessing || undefined" @click="startDpia"></nldd-button>
      </nldd-container>

      <nldd-banner v-if="fileUploadError" variant="critical" :text="fileUploadError"></nldd-banner>
    </nldd-container>
  </div>
</template>
