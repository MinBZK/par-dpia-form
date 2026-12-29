<script setup lang="ts">
import { type DefinitionTerm } from '../../utils/stripHtml'
import { ref } from 'vue'
import '@nldd/design-system/button'
import '@nldd/design-system/page'
import '@nldd/design-system/sheet'
import '@nldd/design-system/simple-section'
import '@nldd/design-system/spacer'
import '@nldd/design-system/text'
import '@nldd/design-system/title'
import '@nldd/design-system/top-title-bar'

defineProps<{
  id: string
  terms: DefinitionTerm[]
  question?: string
}>()

const open = ref(false)
</script>

<template>
  <nldd-spacer size="8"></nldd-spacer>
  <nldd-button appearance="accent-transparent" size="sm" popup-type="dialog"
    text="Uitleg van de begrippen"
    :accessible-label="question ? `Uitleg van de begrippen bij ${question}` : undefined"
    :expanded="open || undefined" @click="open = true"></nldd-button>

  <!-- A sheet belongs at the document root: in the form it would take part in
       the layout of the page. -->
  <Teleport to="body">
    <nldd-sheet placement="right" width="480px" :open="open || undefined" @close="open = false">
      <nldd-page sticky-header>
        <nldd-top-title-bar slot="header" text="Uitleg van de begrippen" dismiss-text="Sluit"
          :collapse-anchor="`terms-${id}`"></nldd-top-title-bar>
        <nldd-simple-section>
          <nldd-title :id="`terms-${id}`" slot="header" size="display-2" heading-level="1"
            text="Uitleg van de begrippen"></nldd-title>
          <template v-for="(term, index) in terms" :key="term.name">
            <nldd-spacer v-if="index > 0" size="16"></nldd-spacer>
            <nldd-title size="display-5" heading-level="2" :text="term.name"></nldd-title>
            <nldd-spacer size="4"></nldd-spacer>
            <nldd-text>
              <p v-html="term.explanation"></p>
            </nldd-text>
          </template>
        </nldd-simple-section>
      </nldd-page>
    </nldd-sheet>
  </Teleport>
</template>
