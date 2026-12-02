<script setup lang="ts">
/*
  The surface a thread sits on. In the sheet each thread is a card of its own;
  in the card at a question the popover is the frame already, so a thread lies
  flat there.
*/
import '@nldd/design-system/card'
import '@nldd/design-system/container'

defineProps<{ flat?: boolean; background?: 'base' | 'tinted' }>()
</script>

<template>
  <nldd-container v-if="flat" padding-block="12">
    <slot></slot>
  </nldd-container>
  <nldd-card v-else :background="background">
    <nldd-container padding="12">
      <slot></slot>
    </nldd-container>
  </nldd-card>
</template>
