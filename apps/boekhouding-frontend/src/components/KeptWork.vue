<script setup lang="ts">
import { computed, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import '@nldd/design-system/banner'
import '@nldd/design-system/button'
import '@nldd/design-system/button-group'
import '@nldd/design-system/rich-text'
import '@nldd/design-system/simple-section'
import { useKeptWork } from '../documents/keptWork'
import { holdPage } from '../leavingPage'

/** On every page: the assessments that have to be opened again to store the last of what somebody did there. */
const { works } = useKeptWork()
const route = useRoute()
const router = useRouter()

const pathOf = (assessmentId: string) => `/assessment/${assessmentId}`
const shown = computed(() => works.value.filter(({ assessmentId, isSending }) => !isSending && route.path !== pathOf(assessmentId)))

onUnmounted(holdPage(() => works.value.length > 0))
</script>

<template>
  <nldd-simple-section v-for="{ assessmentId, assessmentName } in shown" :key="assessmentId" padding-bottom="0">
    <nldd-banner variant="warning" text="Nog niet alles is opgeslagen">
      <nldd-button-group slot="actions">
        <nldd-button appearance="neutral-tinted" size="sm" text="Open assessment"
          :accessible-label="`Open assessment: ${assessmentName}`" @click="router.push(pathOf(assessmentId))"></nldd-button>
      </nldd-button-group>
      <!-- In the slot: an attribute would read ** in a name as bold. -->
      <nldd-rich-text>
        <p>
          Wat je het laatst invulde in <strong>{{ assessmentName }}</strong> is nog niet opgeslagen. Dat gebeurt als je het
          assessment opent. Sluit je dit tabblad, dan is het weg.
        </p>
      </nldd-rich-text>
    </nldd-banner>
  </nldd-simple-section>
</template>
