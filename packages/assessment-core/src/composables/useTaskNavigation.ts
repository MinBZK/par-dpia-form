import { useTaskStore } from '../stores/tasks'
import { computed, nextTick } from 'vue'

export const STEP_HEADING_ID = 'current-section-heading'

// A step change swaps the content under a focus that stays behind, or drops it
// along with a button that disappears. preventScroll: scrollToTop does the scrolling.
export const focusStepHeading = async (): Promise<void> => {
  await nextTick()
  document.getElementById(STEP_HEADING_ID)?.focus({ preventScroll: true })
}

export function useTaskNavigation() {
  const taskStore = useTaskStore()
  const currentRootTaskId = computed(() => {
    return taskStore.currentRootTaskId[taskStore.activeNamespace]
  })
  const rootTasks = computed(() => taskStore.getRootTasks)

  const goToNext = () => {
    taskStore.nextRootTask()
    scrollToTop()
    void focusStepHeading()
  }

  const goToPrevious = () => {
    taskStore.previousRootTask()
    scrollToTop()
    void focusStepHeading()
  }

  const goToTask = (taskId: string) => {
    taskStore.setRootTask(taskId)
    scrollToTop()
    void focusStepHeading()
  }

  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const isFirstTask = computed(() => currentRootTaskId.value === rootTasks.value[0]?.id)

  const isLastTask = computed(() => {
    const lastIndex = rootTasks.value.length - 1
    return currentRootTaskId.value === rootTasks.value[lastIndex]?.id
  })

  return {
    currentRootTaskId,
    rootTasks,
    goToNext,
    goToPrevious,
    goToTask,
    isFirstTask,
    isLastTask,
  }
}
