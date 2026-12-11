import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import {
  FormType,
  useTaskStore,
  useAnswerStore,
  useSchemaStore,
  FOLLOW_UP_KEY,
  type NavigationFunctions,
  type FollowUpProvider,
} from '@overheid-assessment/core'
import { inject } from 'vue'
import App from '../../src/App.vue'
import dpiaJson from '../../../../sources/generated/DPIA.json'
import preScanJson from '../../../../sources/generated/PreScanDPIA.json'
import iamaJson from '../../../../sources/generated/IAMA.json'

const LandingStub = {
  name: 'LandingView',
  props: ['navigation', 'cachedTypes'],
  emits: ['startFresh', 'clearAll'],
  template: '<div class="landing-stub" />',
}

function storageKey(ns: string): string {
  return `app_state_${ns}`
}

// The Form stub picks up what the app provides for the outcome of the pre-scan.
let followUp: FollowUpProvider | undefined
const FormStub = {
  name: 'Form',
  props: ['navigation', 'namespace', 'validData', 'autoStart', 'bannerTitle'],
  setup() {
    followUp = inject(FOLLOW_UP_KEY)
  },
  template: '<div class="form-stub" :data-namespace="namespace" />',
}

function mountApp() {
  return mount(App, {
    global: {
      stubs: {
        LandingView: LandingStub,
        Form: FormStub,
      },
    },
  })
}

describe('App.vue', () => {
  let taskStore: ReturnType<typeof useTaskStore>
  let answerStore: ReturnType<typeof useAnswerStore>

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    taskStore = useTaskStore()
    answerStore = useAnswerStore()
  })

  it('renders the LandingView by default and not the Form', () => {
    const wrapper = mountApp()

    expect(wrapper.findComponent(LandingStub).exists()).toBe(true)
    expect(wrapper.findComponent(FormStub).exists()).toBe(false)

    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    expect(typeof nav.goToLanding).toBe('function')
    expect(typeof nav.goToDPIA).toBe('function')
    expect(typeof nav.goToPreScanDPIA).toBe('function')
    expect(typeof nav.goToIAMA).toBe('function')
  })

  it('navigates to the DPIA form via goToDPIA and configures the stores', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    taskStore.isInitialized[FormType.DPIA] = true

    nav.goToDPIA()
    await wrapper.vm.$nextTick()

    expect(taskStore.activeNamespace).toBe(FormType.DPIA)
    expect(answerStore.activeNamespace).toBe(FormType.DPIA)
    expect(taskStore.isInitialized[FormType.DPIA]).toBe(false)

    expect(wrapper.findComponent(LandingStub).exists()).toBe(false)
    const form = wrapper.findComponent(FormStub)
    expect(form.exists()).toBe(true)
    expect(form.props('namespace')).toBe(FormType.DPIA)
    expect(form.props('validData')).toBeNull()
    // The "Invulhulpen" title is shown next to the logo on form pages too.
    expect(form.props('bannerTitle')).toBe('Invulhulpen')
  })

  it('navigates to the Pre-Scan DPIA form via goToPreScanDPIA and configures the stores', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    taskStore.isInitialized[FormType.PRE_SCAN] = true

    nav.goToPreScanDPIA()
    await wrapper.vm.$nextTick()

    expect(taskStore.activeNamespace).toBe(FormType.PRE_SCAN)
    expect(answerStore.activeNamespace).toBe(FormType.PRE_SCAN)
    expect(taskStore.isInitialized[FormType.PRE_SCAN]).toBe(false)

    expect(wrapper.findComponent(LandingStub).exists()).toBe(false)
    const form = wrapper.findComponent(FormStub)
    expect(form.exists()).toBe(true)
    expect(form.props('namespace')).toBe(FormType.PRE_SCAN)
    expect(form.props('validData')).toBeNull()
  })

  it('navigates to the IAMA form via goToIAMA and configures the stores', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    taskStore.isInitialized[FormType.IAMA] = true

    nav.goToIAMA!()
    await wrapper.vm.$nextTick()

    expect(taskStore.activeNamespace).toBe(FormType.IAMA)
    expect(answerStore.activeNamespace).toBe(FormType.IAMA)
    expect(taskStore.isInitialized[FormType.IAMA]).toBe(false)

    expect(wrapper.findComponent(LandingStub).exists()).toBe(false)
    const form = wrapper.findComponent(FormStub)
    expect(form.exists()).toBe(true)
    expect(form.props('namespace')).toBe(FormType.IAMA)
    expect(form.props('validData')).toBeNull()
  })

  it('returns to the LandingView via goToLanding', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    nav.goToDPIA()
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(FormStub).exists()).toBe(true)

    nav.goToLanding()
    await wrapper.vm.$nextTick()

    expect(taskStore.activeNamespace).toBe(FormType.DPIA)
    expect(wrapper.findComponent(LandingStub).exists()).toBe(true)
    expect(wrapper.findComponent(FormStub).exists()).toBe(false)
  })
})

describe('App.vue — cached sessions (#322)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  function seedCache(ns: FormType): void {
    localStorage.setItem(storageKey(ns), JSON.stringify({ answers: { '0.1': { value: 'X' } } }))
  }

  it('passes no cachedTypes to LandingView when localStorage is empty', () => {
    const wrapper = mountApp()
    const cached = wrapper.findComponent(LandingStub).props('cachedTypes') as FormType[]
    expect(cached).toEqual([])
  })

  it('detects cached assessments from localStorage on mount', () => {
    seedCache(FormType.DPIA)
    seedCache(FormType.IAMA)

    const wrapper = mountApp()
    const cached = wrapper.findComponent(LandingStub).props('cachedTypes') as FormType[]
    expect(cached).toEqual([FormType.DPIA, FormType.IAMA])
  })

  it('refreshes cachedTypes when returning to the landing page', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    nav.goToDPIA()
    await wrapper.vm.$nextTick()

    // Saved progress appears while the form is open.
    seedCache(FormType.DPIA)

    nav.goToLanding()
    await wrapper.vm.$nextTick()

    const cached = wrapper.findComponent(LandingStub).props('cachedTypes') as FormType[]
    expect(cached).toEqual([FormType.DPIA])
  })

  it('clearAll wipes every namespace and stays on the landing page', async () => {
    seedCache(FormType.DPIA)
    seedCache(FormType.PRE_SCAN)
    seedCache(FormType.IAMA)
    const wrapper = mountApp()
    expect(wrapper.findComponent(LandingStub).props('cachedTypes')).toHaveLength(3)

    wrapper.findComponent(LandingStub).vm.$emit('clearAll')
    await wrapper.vm.$nextTick()

    for (const type of [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA]) {
      expect(localStorage.getItem(storageKey(type))).toBeNull()
    }
    // The button disappears together with the data it was there to wipe.
    expect(wrapper.findComponent(LandingStub).props('cachedTypes')).toHaveLength(0)
    expect(wrapper.findComponent(LandingStub).exists()).toBe(true)
  })

  it.each([
    [FormType.PRE_SCAN],
    [FormType.DPIA],
    [FormType.IAMA],
  ])('startFresh(%s) clears the saved state and opens a fresh form (no autoStart)', async (type) => {
    seedCache(type)
    const wrapper = mountApp()

    wrapper.findComponent(LandingStub).vm.$emit('startFresh', type)
    await wrapper.vm.$nextTick()

    expect(localStorage.getItem(storageKey(type))).toBeNull()
    const taskStore = useTaskStore()
    expect(taskStore.activeNamespace).toBe(type)
    const form = wrapper.findComponent(FormStub)
    expect(form.exists()).toBe(true)
    // Fresh start shows the intro/upload page, so the form is not auto-started.
    expect(form.props('autoStart')).toBe(false)
    expect(wrapper.findComponent(LandingStub).exists()).toBe(false)
  })

  it.each([
    [FormType.PRE_SCAN, 'goToPreScanDPIA'],
    [FormType.DPIA, 'goToDPIA'],
    [FormType.IAMA, 'goToIAMA'],
  ] as const)('resuming %s (cache present) auto-starts the form', async (type, navFn) => {
    seedCache(type)
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    // "Verder gaan" simply navigates; saved state is still present.
    nav[navFn]!()
    await wrapper.vm.$nextTick()

    const form = wrapper.findComponent(FormStub)
    expect(form.exists()).toBe(true)
    expect(form.props('namespace')).toBe(type)
    expect(form.props('autoStart')).toBe(true)
  })

  describe('DPIA and IAMA show each other', () => {
    const save = (ns: FormType, answers: Record<string, unknown>) =>
      localStorage.setItem(storageKey(ns), JSON.stringify({ metadata: { createdAt: 't' }, answers }))

    beforeEach(() => {
      useSchemaStore().init({ preScan: preScanJson, dpia: dpiaJson, iama: iamaJson })
    })

    it('loads the saved IAMA when the DPIA opens, and the saved DPIA when the IAMA opens', async () => {
      save(FormType.IAMA, { '1.1.2': { value: 'Sneller beslissen' } })
      save(FormType.DPIA, { '1.1': { value: 'Voorstel' } })
      const wrapper = mountApp()
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
      const answerStore = useAnswerStore()

      nav.goToDPIA()
      expect(answerStore.answers[FormType.IAMA]['1.1.2']).toMatchObject({ value: 'Sneller beslissen' })
      expect(useTaskStore().activeNamespace).toBe(FormType.DPIA)

      nav.goToIAMA!()
      expect(answerStore.answers[FormType.DPIA]['1.1']).toMatchObject({ value: 'Voorstel' })
      expect(useTaskStore().activeNamespace).toBe(FormType.IAMA)
    })

    it('still opens the DPIA when the saved IAMA cannot be loaded', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      save(FormType.IAMA, { '2.1': [null] })
      const wrapper = mountApp()
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

      nav.goToDPIA()

      expect(useTaskStore().activeNamespace).toBe(FormType.DPIA)
      expect(useAnswerStore().answers[FormType.IAMA]).toEqual({})
      expect(warn).toHaveBeenCalledWith('Saved counterpart not loaded:', expect.any(Error))
      warn.mockRestore()
    })

    it('shows nothing of a counterpart that was wiped from the browser', () => {
      const wrapper = mountApp()
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
      const answerStore = useAnswerStore()
      answerStore.answers[FormType.IAMA] = { '1.1.2': { value: 'gewist' } }

      nav.goToDPIA()

      expect(answerStore.answers[FormType.IAMA]).toEqual({})
    })
  })

  describe('going on from the outcome of the pre-scan', () => {
    const save = (ns: FormType, answers: Record<string, unknown>) =>
      localStorage.setItem(storageKey(ns), JSON.stringify({ metadata: { createdAt: 't' }, answers }))

    beforeEach(() => {
      useSchemaStore().init({ preScan: preScanJson, dpia: dpiaJson, iama: iamaJson })
      followUp = undefined
    })

    const openPrescan = async () => {
      const wrapper = mountApp()
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
      nav.goToPreScanDPIA()
      await wrapper.vm.$nextTick()
      return { wrapper, nav }
    }

    it('offers to start the DPIA and the IAMA, or to go on with one that is saved', async () => {
      save(FormType.IAMA, { '1.1.2': { value: 'Sneller beslissen' } })
      await openPrescan()
      expect(followUp!.actions.value).toEqual([
        { type: FormType.DPIA, label: 'Start DPIA' },
        { type: FormType.IAMA, label: 'Ga verder met IAMA' },
      ])
      expect(followUp!.busy.value).toBe(false)
      expect(followUp!.error.value).toBeNull()
    })

    it('opens the IAMA with the pre-scan as its source, also the next time', async () => {
      save(FormType.PRE_SCAN, { '0.3': { value: 'Aanvragen sneller afhandelen' } })
      const { wrapper, nav } = await openPrescan()

      followUp!.go(FormType.IAMA)
      await wrapper.vm.$nextTick()
      expect(useTaskStore().activeNamespace).toBe(FormType.IAMA)
      expect(useAnswerStore().answers[FormType.PRE_SCAN]['0.3']).toMatchObject({ value: 'Aanvragen sneller afhandelen' })

      save(FormType.IAMA, { '1.1.1': { value: 'Aanleiding' } })
      nav.goToLanding()
      useAnswerStore().answers[FormType.PRE_SCAN] = {}
      nav.goToIAMA!()
      expect(useAnswerStore().answers[FormType.PRE_SCAN]['0.3']).toMatchObject({ value: 'Aanvragen sneller afhandelen' })
    })

    it('forgets the pre-scan for a form left without an answer, so a later start is fresh', async () => {
      save(FormType.PRE_SCAN, { '0.3': { value: 'Aanvragen sneller afhandelen' } })
      const { wrapper, nav } = await openPrescan()
      followUp!.go(FormType.DPIA)
      await wrapper.vm.$nextTick()

      nav.goToLanding()
      expect(localStorage.getItem('linked_prescan_dpia')).toBeNull()
      nav.goToDPIA()
      expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({})
    })

    it('forgets the pre-scan for a form left without an answer, also after a reload', () => {
      localStorage.setItem('linked_prescan_dpia', 'true')
      localStorage.setItem('linked_prescan_iama', 'true')
      save(FormType.IAMA, { '1.1.1': { value: 'Aanleiding' } })
      mountApp()
      expect(localStorage.getItem('linked_prescan_dpia')).toBeNull()
      expect(localStorage.getItem('linked_prescan_iama')).toBe('true')
    })

    it('goes on with a DPIA saved before without making the pre-scan its source', async () => {
      save(FormType.DPIA, { '1.1': { value: 'Klantportaal' } })
      const { wrapper } = await openPrescan()
      followUp!.go(FormType.DPIA)
      await wrapper.vm.$nextTick()
      expect(useTaskStore().activeNamespace).toBe(FormType.DPIA)
      expect(localStorage.getItem('linked_prescan_dpia')).toBeNull()
    })

    it('knows a form saved meanwhile by the time the pre-scan is opened again', async () => {
      const { wrapper, nav } = await openPrescan()
      expect(followUp!.actions.value[0].label).toBe('Start DPIA')
      save(FormType.DPIA, { '1.1': { value: 'Klantportaal' } })
      nav.goToPreScanDPIA()
      await wrapper.vm.$nextTick()
      expect(followUp!.actions.value[0].label).toBe('Ga verder met DPIA')
    })

    it('keeps the pre-scan out of a DPIA that was not started from it', async () => {
      save(FormType.PRE_SCAN, { '0.3': { value: 'Aanvragen sneller afhandelen' } })
      const { nav } = await openPrescan()
      useAnswerStore().answers[FormType.PRE_SCAN] = { '0.3': { value: 'nog in het geheugen' } } as never

      nav.goToDPIA()
      expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({})
    })

    it('forgets the pre-scan when the DPIA is started anew', async () => {
      save(FormType.PRE_SCAN, { '0.3': { value: 'Aanvragen sneller afhandelen' } })
      const { wrapper } = await openPrescan()
      followUp!.go(FormType.DPIA)
      await wrapper.vm.$nextTick()

      const nav = wrapper.findComponent(FormStub).props('navigation') as NavigationFunctions
      nav.goToLanding()
      await wrapper.vm.$nextTick()
      wrapper.findComponent(LandingStub).vm.$emit('startFresh', FormType.DPIA)
      await wrapper.vm.$nextTick()
      expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({})
    })
  })
})
