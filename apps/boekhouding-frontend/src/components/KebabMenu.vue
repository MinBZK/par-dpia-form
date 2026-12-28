<script setup lang="ts">
import '@nldd/design-system/icon-button'
import '@nldd/design-system/menu'

defineProps<{
  label: string
}>()
</script>

<template>
  <!-- The same button nldd-toolbar draws for its overflow menu, so every menu
       of actions in the app looks alike. -->
  <nldd-icon-button icon="ellipsis" :text="label" size="sm" popup-type="menu">
    <nldd-menu slot="popup" :accessible-label="label">
      <slot />
    </nldd-menu>
  </nldd-icon-button>
</template>
