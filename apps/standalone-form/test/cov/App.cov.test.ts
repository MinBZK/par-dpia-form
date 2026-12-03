import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import {
  FormType,
  useTaskStore,
  useAnswerStore,
  type NavigationFunctions,
} from '@overheid-assessment/core'
import App from '../../src/App.vue'

const LandingStub = {
  name: 'LandingView',
  props: ['navigation', 'cachedTypes'],
  emits: ['startFresh', 'clearAll'],
  template: '<div class="landing-stub" />',
}

function storageKey(ns: string): string {
  return `app_state_${ns}`
}

const FormStub = {
  name: 'Form',
  props: ['navigation', 'namespace', 'validData', 'autoStart', 'bannerTitle'],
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

    expect(wrapper.find('nldd-shell').exists()).toBe(true)
    expect(wrapper.find('nldd-page').exists()).toBe(true)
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
})

describe('App.vue — page title and skip link', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  function skipLink(wrapper: ReturnType<typeof mountApp>) {
    return wrapper.find('nldd-skip-link')
  }

  it('names the overview page and skips past the banner to its heading', () => {
    const wrapper = mountApp()

    expect(document.title).toBe('Overzicht – Invulhulpen')
    expect(skipLink(wrapper).attributes('slot')).toBe('header')
    expect(skipLink(wrapper).attributes('text')).toBe('Naar hoofdinhoud')
    expect(skipLink(wrapper).attributes('href')).toBe('#main-content')
    // nldd-page renders the main landmark; a second one would be invalid.
    expect(wrapper.find('main').exists()).toBe(false)
  })

  it.each([
    ['goToPreScanDPIA', 'Pre-scan – Invulhulpen'],
    ['goToDPIA', 'DPIA – Invulhulpen'],
    ['goToIAMA', 'IAMA – Invulhulpen'],
  ] as const)('%s names the form in the title before its steps are loaded', async (navFn, title) => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    nav[navFn]!()
    await wrapper.vm.$nextTick()

    expect(document.title).toBe(title)
    expect(skipLink(wrapper).attributes('href')).toBe('#current-section-heading')
  })

  it.each([
    ['goToPreScanDPIA', FormType.PRE_SCAN, 'Inleiding – Pre-scan – Invulhulpen'],
    ['goToDPIA', FormType.DPIA, 'Inleiding – DPIA – Invulhulpen'],
    ['goToIAMA', FormType.IAMA, 'Inleiding – IAMA – Invulhulpen'],
  ] as const)('%s adds the step to the title once the form has started', async (navFn, namespace, title) => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    nav[navFn]!()
    await wrapper.vm.$nextTick()
    const taskStore = useTaskStore()
    taskStore.flatTasks[namespace] = {
      '0': { id: '0', task: 'Inleiding' },
    } as unknown as typeof taskStore.flatTasks[typeof namespace]
    taskStore.currentRootTaskId[namespace] = '0'

    wrapper.findComponent({ name: 'Form' }).vm.$emit('started')
    await wrapper.vm.$nextTick()

    expect(document.title).toBe(title)
  })

  it('leaves the step out while the started form has none loaded', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    nav.goToDPIA()
    await wrapper.vm.$nextTick()

    wrapper.findComponent({ name: 'Form' }).vm.$emit('started')
    await wrapper.vm.$nextTick()

    expect(document.title).toBe('DPIA – Invulhulpen')
  })

  it('puts the current step first, as plain text, and follows a step change', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    nav.goToDPIA()
    await wrapper.vm.$nextTick()

    const taskStore = useTaskStore()
    taskStore.flatTasks[FormType.DPIA] = {
      '1': { id: '1', task: 'Rechtsgrond <span class="aiv-definition">x<span class="aiv-definition-text">uitleg</span></span>' },
      '2': { id: '2', task: 'Risico’s' },
    } as unknown as typeof taskStore.flatTasks[FormType.DPIA]
    taskStore.currentRootTaskId[FormType.DPIA] = '1'
    await wrapper.vm.$nextTick()
    // The start page shows no step yet.
    expect(document.title).toBe('DPIA – Invulhulpen')

    wrapper.findComponent({ name: 'Form' }).vm.$emit('started')
    await wrapper.vm.$nextTick()
    expect(document.title).toBe('Rechtsgrond x – DPIA – Invulhulpen')

    taskStore.currentRootTaskId[FormType.DPIA] = '2'
    await wrapper.vm.$nextTick()
    expect(document.title).toBe('Risico’s – DPIA – Invulhulpen')

    nav.goToLanding()
    await wrapper.vm.$nextTick()
    expect(document.title).toBe('Overzicht – Invulhulpen')
  })
})
