<script setup lang="ts">
import { provide } from 'vue'
import { HOST_WRITES_KEY, PERSISTENCE_KEY, type HostWrites, type PersistenceProvider } from '@overheid-assessment/core'

// Gives the form in it the way to save its answers. Which one that is, is known
// only once the assessment is there, and a form keeps the one it starts with.
const props = defineProps<{
  persistence: PersistenceProvider
  hostWrites?: HostWrites
}>()

provide(PERSISTENCE_KEY, props.persistence)
if (props.hostWrites) provide(HOST_WRITES_KEY, props.hostWrites)
</script>

<template>
  <slot></slot>
</template>
