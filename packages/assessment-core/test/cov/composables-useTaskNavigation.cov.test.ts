import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useTaskStore } from '../../src/stores/tasks'
import { STEP_HEADING_ID, focusStepHeading, useTaskNavigation } from '../../src/composables/useTaskNavigation'
import { FormType, type Task } from '../../src/models/dpia'

const taskTree: Task[] = [
  { id: '0', task: 'Inleiding', type: ['task_group'], tasks: [] },
  { id: '1', task: 'Beschrijving', type: ['task_group'], tasks: [] },
  { id: '2', task: 'Persoonsgegevens', type: ['task_group'], tasks: [] },
]

describe('useTaskNavigation', () => {
  let taskStore: ReturnType<typeof useTaskStore>
  let scrollToSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    setActivePinia(createPinia())
    taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    taskStore.init(taskTree, true)

    scrollToSpy = vi.fn()
    // jsdom does not implement window.scrollTo; stub it so it can be asserted on.
    vi.stubGlobal('window', { ...window, scrollTo: scrollToSpy })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('reactive state', () => {
    it('exposes currentRootTaskId from the active namespace', () => {
      const nav = useTaskNavigation()
      expect(nav.currentRootTaskId.value).toBe('0')

      taskStore.setRootTask('1')
      expect(nav.currentRootTaskId.value).toBe('1')
    })

    it('exposes rootTasks derived from the store', () => {
      const nav = useTaskNavigation()
      expect(nav.rootTasks.value.map((t) => t.id)).toEqual(['0', '1', '2'])
    })
  })

  describe('goToNext', () => {
    it('advances to the next root task and scrolls to the top', () => {
      const nav = useTaskNavigation()
      expect(nav.currentRootTaskId.value).toBe('0')

      nav.goToNext()

      expect(nav.currentRootTaskId.value).toBe('1')
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })

    it('does not advance past the last root task but still scrolls', () => {
      const nav = useTaskNavigation()
      taskStore.setRootTask('2')

      nav.goToNext()

      expect(nav.currentRootTaskId.value).toBe('2')
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })
  })

  describe('goToPrevious', () => {
    it('moves to the previous root task and scrolls to the top', () => {
      const nav = useTaskNavigation()
      taskStore.setRootTask('2')

      nav.goToPrevious()

      expect(nav.currentRootTaskId.value).toBe('1')
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })

    it('does not move before the first root task but still scrolls', () => {
      const nav = useTaskNavigation()
      expect(nav.currentRootTaskId.value).toBe('0')

      nav.goToPrevious()

      expect(nav.currentRootTaskId.value).toBe('0')
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })
  })

  describe('goToTask', () => {
    it('jumps to an arbitrary root task and scrolls to the top', () => {
      const nav = useTaskNavigation()

      nav.goToTask('2')

      expect(nav.currentRootTaskId.value).toBe('2')
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    })
  })

  describe('isFirstTask', () => {
    it('is true when on the first root task', () => {
      const nav = useTaskNavigation()
      expect(nav.currentRootTaskId.value).toBe('0')
      expect(nav.isFirstTask.value).toBe(true)
    })

    it('is false when not on the first root task', () => {
      const nav = useTaskNavigation()
      taskStore.setRootTask('1')
      expect(nav.isFirstTask.value).toBe(false)
    })
  })

  describe('isLastTask', () => {
    it('is true when on the last root task', () => {
      const nav = useTaskNavigation()
      taskStore.setRootTask('2')
      expect(nav.isLastTask.value).toBe(true)
    })

    it('is false when not on the last root task', () => {
      const nav = useTaskNavigation()
      expect(nav.currentRootTaskId.value).toBe('0')
      expect(nav.isLastTask.value).toBe(false)
    })
  })

  describe('empty root task list', () => {
    beforeEach(() => {
      setActivePinia(createPinia())
      taskStore = useTaskStore()
      taskStore.setActiveNamespace(FormType.PRE_SCAN)
      taskStore.init([], true)
    })

    it('isFirstTask and isLastTask handle an empty root task list', () => {
      const nav = useTaskNavigation()

      expect(nav.rootTasks.value).toHaveLength(0)
      expect(nav.isFirstTask.value).toBe(false)
      expect(nav.isLastTask.value).toBe(false)
    })
  })
})

describe('focus on the step heading', () => {
  let heading: HTMLElement
  let focusSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    setActivePinia(createPinia())
    const taskStore = useTaskStore()
    taskStore.setActiveNamespace(FormType.DPIA)
    taskStore.init(taskTree, true)
    vi.stubGlobal('window', { ...window, scrollTo: vi.fn() })

    heading = document.createElement('h1')
    heading.id = STEP_HEADING_ID
    heading.tabIndex = -1
    document.body.appendChild(heading)
    focusSpy = vi.spyOn(heading, 'focus')
  })

  afterEach(() => {
    heading.remove()
    vi.unstubAllGlobals()
  })

  it.each([
    ['goToNext', (nav: ReturnType<typeof useTaskNavigation>) => nav.goToNext()],
    ['goToPrevious', (nav: ReturnType<typeof useTaskNavigation>) => nav.goToPrevious()],
    ['goToTask', (nav: ReturnType<typeof useTaskNavigation>) => nav.goToTask('2')],
  ])('%s focuses the heading once the step has rendered, without a second scroll', async (_name, navigate) => {
    navigate(useTaskNavigation())

    expect(focusSpy).not.toHaveBeenCalled()
    await nextTick()

    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true })
    expect(document.activeElement).toBe(heading)
  })

  it('does not focus anything by merely setting up the composable', async () => {
    useTaskNavigation()
    await nextTick()

    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('does nothing when no step heading is on the page', async () => {
    heading.remove()

    await expect(focusStepHeading()).resolves.toBeUndefined()
    expect(focusSpy).not.toHaveBeenCalled()
  })
})
