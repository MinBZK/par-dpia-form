<script setup lang="ts">
import { ref, computed, inject, nextTick, watch } from 'vue'
import { CONTENT_READONLY_KEY, FIELD_PRESENCE_KEY } from '../../injectionKeys'
import { useAnswerStore, isImageValue, type ImageValue } from '../../stores/answers'
import { type FlatTask, useTaskStore } from '../../stores/tasks'
import { useTaskDependencies } from '../../composables/useTaskDependencies'
import { resizeImageToDataUri } from '../../utils/imageResize'
import { focusWhenReady } from '../../utils/focus'
import '@nldd/design-system/banner'
import '@nldd/design-system/button'
import '@nldd/design-system/container'
import '@nldd/design-system/form-field'
import '@nldd/design-system/text-field'
import '@nldd/design-system/multi-line-text-field'

const props = defineProps<{
  task: FlatTask
  instanceId: string
  label?: string
  description?: string
}>()

const answerStore = useAnswerStore()
// Read-only role: the image and its texts stay readable, the controls that
// upload, replace or remove are left out.
const readonly = inject(CONTENT_READONLY_KEY, ref(false))
// Only whether the host follows presence: FormField holds the text itself.
const presence = inject(FIELD_PRESENCE_KEY, null)
const taskStore = useTaskStore()
const { canUserCreateInstances } = useTaskDependencies()
const fileInput = ref<HTMLInputElement | null>(null)
const dropzone = ref<HTMLElement | null>(null)
const replaceButton = ref<HTMLElement | null>(null)
const isProcessing = ref(false)
const errorMessage = ref<string | null>(null)
const isDragging = ref(false)

const currentValue = computed(() => answerStore.getAnswer(props.instanceId))

const imageData = computed((): ImageValue | null => {
  const val = currentValue.value
  if (isImageValue(val)) return val
  return null
})

// Legacy string value (old URL reference from when this was a text_input)
const legacyValue = computed((): string | null => {
  const val = currentValue.value
  if (typeof val === 'string' && !val.startsWith('data:image/')) return val
  return null
})

const legacyIsUrl = computed(() => {
  try {
    return legacyValue.value ? new URL(legacyValue.value).protocol.startsWith('http') : false
  } catch { return false }
})

const hasImage = computed(() => imageData.value !== null)

// In a repeatable group with more than one item, TaskGroup already shows
// "Verwijder <item>" for the whole item; a second button with the same label
// here would be confusing, so this one only appears for a single item.
const canRemove = computed(() => {
  const own = taskStore.getInstanceById(props.instanceId)
  const group = own?.parentInstanceId ? taskStore.getInstanceById(own.parentInstanceId) : undefined
  if (!group || !canUserCreateInstances.value(group.taskId)) return true
  return taskStore.getInstancesForTask(group.taskId, group.parentInstanceId ?? undefined).length <= 1
})

// The remove button leaves with the image; focus goes to where a new one starts.
async function removeImage() {
  answerStore.removeAnswer(props.instanceId)
  errorMessage.value = null
  await nextTick()
  dropzone.value?.focus()
}

function saveImageValue(updates: Partial<ImageValue>) {
  const current = imageData.value
  const merged: ImageValue = {
    data: updates.data ?? current?.data ?? '',
    ...(updates.title ?? current?.title ? { title: updates.title ?? current?.title } : {}),
    ...(updates.description ?? current?.description ? { description: updates.description ?? current?.description } : {}),
    ...(updates.source ?? current?.source ? { source: updates.source } : {}),
  }
  answerStore.setAnswer(props.instanceId, merged)
}

// NLDD fields deliver the committed value in event.detail; fall back to
// target.value for native inputs.
function fieldValue(event: Event): string {
  const detail = (event as CustomEvent<{ value?: string }>).detail
  return detail?.value ?? (event.target as HTMLInputElement).value
}

type TextName = 'title' | 'description' | 'source'

// A text goes in the answer when somebody leaves its field, because the image
// goes with it each time. Until then the field shows what was typed, whatever
// else changes about the image.
const typed = ref<Partial<Record<TextName, string>>>({})
watch(() => props.instanceId, () => { typed.value = {} })

function shownText(field: TextName): string {
  return typed.value[field] ?? imageData.value?.[field] ?? ''
}

function updateMetadata(field: TextName, value: string) {
  delete typed.value[field]
  const trimmed = value.trim()
  const current = imageData.value
  if (!current || readonly.value) return

  const updated: ImageValue = { ...current }
  if (trimmed) {
    updated[field] = trimmed
  } else {
    delete updated[field]
  }
  answerStore.setAnswer(props.instanceId, updated)
}

async function processFile(file: File) {
  if (readonly.value || isProcessing.value) return
  isProcessing.value = true
  errorMessage.value = null

  try {
    const dataUri = await resizeImageToDataUri(file)
    const source = (legacyIsUrl.value ? legacyValue.value : null) || imageData.value?.source
    // The dropzone makes way for the preview; a keyboard user who uploaded
    // from it continues on the replace button.
    const fromDropzone = dropzone.value !== null && document.activeElement === dropzone.value
    saveImageValue({
      data: dataUri,
      ...(source ? { source } : {}),
    })
    if (fromDropzone) {
      await nextTick()
      await focusWhenReady(replaceButton.value)
    }
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : 'Er is een fout opgetreden.'
  } finally {
    isProcessing.value = false
  }
}

async function handleFileSelect(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  await processFile(file)
  // Reset file input so the same file can be re-selected.
  input.value = ''
}

function handleDrop(event: DragEvent) {
  isDragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) processFile(file)
}

function handleDragOver() {
  isDragging.value = !readonly.value
}

function handleDragLeave() {
  isDragging.value = false
}

function triggerFileSelect() {
  if (!isProcessing.value) fileInput.value?.click()
}

const dropzoneDescribedBy = computed(() => {
  if (!props.label) return undefined
  const ids = [`label-${props.task.id}-${props.instanceId}`]
  if (props.description) ids.push(`description-${props.task.id}-${props.instanceId}`)
  if (presence) ids.push(`presence-${props.task.id}-${props.instanceId}`)
  return ids.join(' ')
})
</script>

<template>
  <div class="field-group">
    <input
      v-if="!readonly"
      ref="fileInput"
      type="file"
      accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml"
      hidden
      :aria-label="label ? undefined : 'Afbeelding uploaden'"
      :aria-labelledby="label ? `label-${task.id}-${instanceId}` : undefined"
      @change="handleFileSelect"
    />

    <!-- Legacy string/URL reference -->
    <nldd-banner v-if="legacyValue" variant="warning" class="image-field__block">
      <p>Bestaande referentie:
        <a v-if="legacyIsUrl" :href="legacyValue" target="_blank" rel="noopener noreferrer">{{ legacyValue }}</a>
        <span v-else>{{ legacyValue }}</span>
      </p>
      <p v-if="!readonly">Upload een afbeelding om deze referentie te vervangen.</p>
    </nldd-banner>

    <!-- Processing indicator -->
    <p v-if="isProcessing" role="status" aria-live="polite">Bezig met verwerken...</p>

    <!-- Error message -->
    <nldd-banner v-if="errorMessage" variant="critical" :text="errorMessage" class="image-field__block"></nldd-banner>

    <!-- Image preview (also accepts drag & drop to replace) -->
    <div v-if="hasImage" class="image-field__block"
      @dragover.prevent="handleDragOver"
      @dragleave.prevent="handleDragLeave"
      @drop.prevent="handleDrop"
    >
      <div class="image-replace-target">
        <img
          :src="imageData!.data"
          :alt="imageData!.title || task.task"
          class="image-preview"
        />
        <div v-if="isDragging" class="image-replace-overlay">Sleep een afbeelding hierheen om de huidige afbeelding te vervangen</div>
      </div>

      <nldd-container v-if="!readonly" layout="wrap" gap="8" class="image-field__block">
        <nldd-button ref="replaceButton" appearance="secondary" text="Vervang afbeelding" @click="triggerFileSelect"></nldd-button>
        <nldd-button v-if="canRemove" appearance="destructive" start-icon="trash"
          text="Verwijder afbeelding" @click="removeImage"></nldd-button>
      </nldd-container>

      <!-- Metadata fields (only shown when an image is uploaded) -->
      <nldd-container gap="8">
        <nldd-form-field v-if="!readonly || imageData!.title" label="Titel" :optional="!readonly || undefined">
          <nldd-text-field
            :readonly="readonly || undefined"
            :input-id="`image-title-${instanceId}`"
            dir="auto"
            placeholder="Bijv. Architectuurdiagram gegevensverwerking"
            :value="shownText('title')"
            @input="typed.title = fieldValue($event)"
            @change="updateMetadata('title', fieldValue($event))"
            @focusout="delete typed.title"
          ></nldd-text-field>
        </nldd-form-field>

        <nldd-form-field v-if="!readonly || imageData!.description" label="Omschrijving" :optional="!readonly || undefined">
          <nldd-multi-line-text-field
            :readonly="readonly || undefined"
            :input-id="`image-description-${instanceId}`"
            dir="auto"
            rows="2"
            resize="auto"
            placeholder="Bijv. Overzicht van datastromen tussen systemen"
            :value="shownText('description')"
            @input="typed.description = fieldValue($event)"
            @change="updateMetadata('description', fieldValue($event))"
            @focusout="delete typed.description"
          ></nldd-multi-line-text-field>
        </nldd-form-field>

        <nldd-form-field v-if="!readonly || imageData!.source" label="Bron" :optional="!readonly || undefined">
          <nldd-text-field
            :readonly="readonly || undefined"
            :input-id="`image-source-${instanceId}`"
            dir="auto"
            placeholder="Bijv. Projectplan v3, SharePoint"
            :value="shownText('source')"
            @input="typed.source = fieldValue($event)"
            @change="updateMetadata('source', fieldValue($event))"
            @focusout="delete typed.source"
          ></nldd-text-field>
        </nldd-form-field>
      </nldd-container>
    </div>

    <p v-if="readonly && !hasImage && !legacyValue">Geen afbeelding toegevoegd.</p>

    <!-- Upload dropzone (shown when no image). It stays while a file is being
         processed, so keyboard focus has somewhere to be. -->
    <div v-if="!hasImage && !readonly"
      ref="dropzone"
      class="image-dropzone"
      :class="{ 'image-dropzone--active': isDragging }"
      @click="triggerFileSelect"
      @dragover.prevent="handleDragOver"
      @dragleave.prevent="handleDragLeave"
      @drop.prevent="handleDrop"
      role="button"
      tabindex="0"
      :aria-describedby="dropzoneDescribedBy"
      :aria-disabled="isProcessing || undefined"
      @keydown.enter="triggerFileSelect"
      @keydown.space.prevent="triggerFileSelect"
    >
      Sleep een afbeelding hierheen of klik om te uploaden
    </div>
  </div>
</template>
