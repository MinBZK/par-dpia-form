<script setup lang="ts">
import { useTaskStore } from '../stores/tasks'
import { useAnswerStore } from '../stores/answers'
import { computed, inject, ref } from 'vue'
import { HEADING_LEVEL_KEY } from '../injectionKeys'
import '@nldd/design-system/inline-dialog'
import '@nldd/design-system/rich-text-editor'

const taskStore = useTaskStore()
const answerStore = useAnswerStore()
const headingLevel = inject(HEADING_LEVEL_KEY, ref<1 | 2>(1))

interface ActionPointGroup {
  deelLabel: string
  items: string[]
}

// Collect every task group flagged `action_point_group` in the active form,
// ordered by ID, and gather the non-empty text answers from their children.
const actionPointGroups = computed<ActionPointGroup[]>(() => {
  const tasks = taskStore.getTasksFromNamespace(taskStore.activeNamespace)

  const groupTasks = Object.values(tasks)
    .filter((task) => task.action_point_group === true)
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))

  return groupTasks.map((groupTask) => {
    const deelLabel = tasks[groupTask.parentId ?? groupTask.id].task

    const items: string[] = []
    for (const childId of groupTask.childrenIds) {
      for (const instanceId of taskStore.getInstanceIdsForTask(childId)) {
        const answer = answerStore.getAnswer(instanceId)
        if (answer && typeof answer === 'string' && answer.trim()) {
          items.push(answer.trim())
        }
      }
    }

    return { deelLabel, items }
  })
})

const hasAnyActionPoints = computed(() =>
  actionPointGroups.value.some((group) => group.items.length > 0),
)
</script>

<template>
  <div class="task-fieldset">
    <fieldset class="task-fieldset__fieldset">
      <legend class="task-fieldset__legend">
        Overzicht actiepunten
      </legend>

      <nldd-inline-dialog v-if="!hasAnyActionPoints"
        icon="check-list" icon-color="secondary"
        text="Nog geen actiepunten"
        supporting-text="Actiepunten die je in de voorgaande delen invult, verschijnen hier."></nldd-inline-dialog>

      <template v-else>
        <div v-for="group in actionPointGroups" :key="group.deelLabel">
          <template v-if="group.items.length > 0">
            <component :is="`h${headingLevel + 1}`">{{ group.deelLabel }}</component>
            <ul>
              <li
                v-for="(item, index) in group.items"
                :key="index"
              >
                <nldd-rich-text-editor embedded readonly rows="1" dir="auto"
                  :accessible-label="`Actiepunt ${index + 1}, ${group.deelLabel}`"
                  :value="item"></nldd-rich-text-editor>
              </li>
            </ul>
          </template>
        </div>
      </template>
    </fieldset>
  </div>
</template>
