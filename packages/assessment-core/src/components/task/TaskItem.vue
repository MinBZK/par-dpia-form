<script setup lang="ts">
import FormField from './FormField.vue'
import { useTaskStore } from '../../stores/tasks'

defineProps<{
  taskId: string
  instanceId: string
  showDescription?: boolean
}>()

const taskStore = useTaskStore()
</script>

<template>
  <div class="task-fieldset">
    <!-- One question is not a group: its label names the control directly. -->
    <div class="task-fieldset__content">
      <FormField
        :task="taskStore.taskById(taskId)"
        :instanceId="instanceId"
        :label="taskStore.taskById(taskId).task"
        :description="showDescription ? taskStore.taskById(taskId).description : ''"
      />
    </div>
  </div>
</template>
