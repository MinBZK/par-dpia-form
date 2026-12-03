<script setup lang="ts">
/* One comment or reply: who, when, what, and the actions on it. */
import { computed, ref } from 'vue'
import { focusWhenReady } from '@overheid-assessment/core'
import '@nldd/design-system/button'
import '@nldd/design-system/container'
import '@nldd/design-system/icon-button'
import '@nldd/design-system/menu'
import '@nldd/design-system/multi-line-text-field'
import '@nldd/design-system/spacer'
import '@nldd/design-system/text'

const props = defineProps<{
  kind: 'opmerking' | 'reactie'
  authorName: string
  createdAt: string
  body: string
  canEdit: boolean
  canDelete: boolean
  editing: boolean
  editBody: string
}>()

const emit = defineEmits<{
  edit: []
  delete: []
  save: []
  cancel: []
  'update:editBody': [value: string]
}>()

const lines = computed(() => props.body.split('\n'))

const actionsButton = ref<HTMLElement | null>(null)

// The card puts focus back here once an edit or a delete prompt is done with:
// it knows whether that ended well, this message does not.
defineExpose({ focusActions: () => focusWhenReady(actionsButton.value) })

const formattedDate = computed(() =>
  new Date(props.createdAt).toLocaleDateString('nl-NL', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }),
)

// NLDD fields carry their value in event.detail; a plain input event falls back
// to the host's own value.
function readFieldValue(event: Event): string {
  return (event as CustomEvent).detail?.value ?? (event.target as HTMLTextAreaElement).value
}
</script>

<template>
  <nldd-container class="comment-item" :class="{ 'comment-item--reply': kind === 'reactie' }" gap="4">
    <nldd-container layout="row" gap="8" vertical-alignment="center">
      <nldd-text size="sm" weight="bold"><span>{{ authorName }}</span></nldd-text>
      <nldd-text class="comment-item__time" size="xs" color="secondary">
        <p><time :datetime="createdAt">{{ formattedDate }}</time></p>
      </nldd-text>
      <nldd-spacer size="flexible" direction="horizontal"></nldd-spacer>
      <!-- Behind a menu, away from "Reageren" and "Los op": deleting cannot be
           undone, so it should not sit where a quick click lands. -->
      <nldd-icon-button v-if="(canEdit || canDelete) && !editing" ref="actionsButton" size="xs"
        appearance="neutral-transparent" icon="ellipsis" popup-type="menu"
        :accessible-label="`Meer acties voor de ${kind} van ${authorName}`">
        <nldd-menu slot="popup">
          <nldd-menu-item v-if="canEdit" text="Bewerk" icon="pencil"
            @select="emit('edit')"></nldd-menu-item>
          <nldd-menu-item v-if="canDelete" text="Verwijder" icon="trash" destructive
            @select="emit('delete')"></nldd-menu-item>
        </nldd-menu>
      </nldd-icon-button>
    </nldd-container>

    <nldd-container v-if="editing" class="comment-item__edit" gap="8">
      <nldd-multi-line-text-field
        :accessible-label="kind === 'opmerking' ? 'Opmerking bewerken' : 'Reactie bewerken'"
        rows="2" resize="auto" :value="editBody"
        @input="emit('update:editBody', readFieldValue($event))"
        @keydown.enter.meta="emit('save')"
        @keydown.escape.stop="emit('cancel')"></nldd-multi-line-text-field>
      <nldd-container layout="row" gap="8">
        <nldd-button appearance="primary" size="sm" text="Opslaan"
          @click="emit('save')"></nldd-button>
        <nldd-spacer size="flexible" direction="horizontal"></nldd-spacer>
        <nldd-button appearance="accent-transparent" size="sm" text="Annuleer"
          @click="emit('cancel')"></nldd-button>
      </nldd-container>
    </nldd-container>
    <nldd-text v-else class="comment-item__body" size="sm">
      <p><template v-for="(line, i) in lines" :key="i"><br v-if="i > 0">{{ line }}</template></p>
    </nldd-text>
  </nldd-container>
</template>
