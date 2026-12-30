import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { inject, nextTick } from 'vue'
import {
  FormType,
  PERSISTENCE_KEY,
  useTaskStore,
  useAnswerStore,
  useSchemaStore,
  type AssessmentState,
  type NavigationFunctions,
} from '@overheid-assessment/core'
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

const FormStub = {
  name: 'Form',
  props: ['navigation', 'namespace', 'validData', 'autoStart', 'bannerTitle'],
  template: '<div class="form-stub" :data-namespace="namespace" />',
}

// Takes over the saved state when it opens, like the real form.
const LoadingFormStub = {
  ...FormStub,
  setup() {
    const persistence = inject(PERSISTENCE_KEY)!
    const saved = persistence.loadAppState() as AssessmentState | null
    if (saved) persistence.applyAppState(saved)
  },
}

function mountApp(form: object = FormStub) {
  return mount(App, {
    global: {
      stubs: {
        LandingView: LandingStub,
        Form: form,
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

  // Answers of another form stay in the store after you leave it. Opening a form
  // must not prefill from them: a new DPIA took over a pre-scan you never chose.
  it.each([
    ['goToDPIA', FormType.PRE_SCAN],
    ['goToIAMA', FormType.DPIA],
    ['goToPreScanDPIA', FormType.IAMA],
  ] as const)('%s drops answers left in memory by the %s form', async (goTo, other) => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    answerStore.answers[other] = { '1.1.1': 'uit een eerder formulier' }

    nav[goTo]!()
    await wrapper.vm.$nextTick()

    expect(answerStore.answers[other]).toEqual({})
  })

  it('keeps the answers of the form it reopens, which may not have been saved', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    answerStore.answers[FormType.DPIA] = { '1.1': 'nog niet opgeslagen' }

    nav.goToDPIA()
    await wrapper.vm.$nextTick()

    expect(answerStore.answers[FormType.DPIA]).toEqual({ '1.1': 'nog niet opgeslagen' })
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
    useAnswerStore().answers[FormType.DPIA] = { '1.1': 'van de vorige gebruiker' }
    expect(wrapper.findComponent(LandingStub).props('cachedTypes')).toHaveLength(3)

    wrapper.findComponent(LandingStub).vm.$emit('clearAll')
    await wrapper.vm.$nextTick()

    for (const type of [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA]) {
      expect(localStorage.getItem(storageKey(type))).toBeNull()
      // Nothing left in memory for the next person either, and no open form for
      // the save watcher to write back.
      expect(useAnswerStore().answers[type]).toEqual({})
      expect(useTaskStore().isInitialized[type]).toBe(false)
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
    const answerStore = useAnswerStore()
    answerStore.answers[type] = { '1.1': 'uit de vorige sessie' }

    wrapper.findComponent(LandingStub).vm.$emit('startFresh', type)
    await wrapper.vm.$nextTick()

    expect(localStorage.getItem(storageKey(type))).toBeNull()
    expect(answerStore.answers[type]).toEqual({})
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

  describe('the pre-scan uploaded for a DPIA', () => {
    beforeEach(() => {
      useSchemaStore().init({ preScan: preScanJson, dpia: dpiaJson, iama: iamaJson })
    })

    it('comes back with the DPIA, and only with the DPIA', async () => {
      localStorage.setItem(storageKey(FormType.DPIA), JSON.stringify({
        answers: { '1.1': { value: 'Voorstel' } },
        _prescanAnswers: { '0.2': { value: 'Uit de geüploade pre-scan' } },
      }))
      const wrapper = mountApp(LoadingFormStub)
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

      nav.goToDPIA()
      await wrapper.vm.$nextTick()
      expect(useAnswerStore().answers[FormType.PRE_SCAN]['0.2']).toMatchObject({ value: 'Uit de geüploade pre-scan' })
      expect(useTaskStore().activeNamespace).toBe(FormType.DPIA)

      nav.goToIAMA!()
      expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({})
    })

    it('never becomes the user\'s own pre-scan when the pre-scan form opens next', async () => {
      localStorage.setItem(storageKey(FormType.DPIA), JSON.stringify({
        answers: {},
        _prescanAnswers: { '0.2': { value: 'Uit de geüploade pre-scan' } },
      }))
      const wrapper = mountApp(LoadingFormStub)
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

      nav.goToDPIA()
      await wrapper.vm.$nextTick()
      expect(useAnswerStore().answers[FormType.PRE_SCAN]).not.toEqual({})
      nav.goToPreScanDPIA()

      expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({})
      // And the landing page knows the DPIA is there, so it can be resumed or wiped.
      nav.goToLanding()
      await wrapper.vm.$nextTick()
      expect(wrapper.findComponent(LandingStub).props('cachedTypes')).toEqual([FormType.DPIA])
    })

    it('leaves the own pre-scan in memory alone when no DPIA source is saved', async () => {
      const wrapper = mountApp()
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
      useAnswerStore().answers[FormType.PRE_SCAN] = { '0.2': { value: 'Eigen, nog niet opgeslagen' } }

      nav.goToPreScanDPIA()

      expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({ '0.2': { value: 'Eigen, nog niet opgeslagen' } })
    })

    it('is gone with "Start nieuwe DPIA"', async () => {
      localStorage.setItem(storageKey(FormType.DPIA), JSON.stringify({
        answers: { '1.1': { value: 'Voorstel' } },
        _prescanAnswers: { '0.2': { value: 'Uit de geüploade pre-scan' } },
      }))
      const wrapper = mountApp(LoadingFormStub)

      wrapper.findComponent(LandingStub).vm.$emit('startFresh', FormType.DPIA)
      await wrapper.vm.$nextTick()

      expect(useAnswerStore().answers[FormType.PRE_SCAN]).toEqual({})
    })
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

    expect(document.title).toBe('Overzicht - Invulhulpen')
    expect(skipLink(wrapper).attributes('slot')).toBe('header')
    expect(skipLink(wrapper).attributes('text')).toBe('Naar hoofdinhoud')
    expect(skipLink(wrapper).attributes('href')).toBe('#main-content')
    // nldd-page renders the main landmark; a second one would be invalid.
    expect(wrapper.find('main').exists()).toBe(false)
  })

  it.each([
    ['goToPreScanDPIA', 'Pre-scan - Invulhulpen'],
    ['goToDPIA', 'DPIA - Invulhulpen'],
    ['goToIAMA', 'IAMA - Invulhulpen'],
  ] as const)('%s names the form in the title before its steps are loaded', async (navFn, title) => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    nav[navFn]!()
    await wrapper.vm.$nextTick()

    expect(document.title).toBe(title)
    expect(skipLink(wrapper).attributes('href')).toBe('#current-section-heading')
  })

  it.each([
    ['goToPreScanDPIA', FormType.PRE_SCAN, 'Inleiding - Pre-scan - Invulhulpen'],
    ['goToDPIA', FormType.DPIA, 'Inleiding - DPIA - Invulhulpen'],
    ['goToIAMA', FormType.IAMA, 'Inleiding - IAMA - Invulhulpen'],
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

    expect(document.title).toBe('DPIA - Invulhulpen')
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
    expect(document.title).toBe('DPIA - Invulhulpen')

    wrapper.findComponent({ name: 'Form' }).vm.$emit('started')
    await wrapper.vm.$nextTick()
    expect(document.title).toBe('Rechtsgrond x - DPIA - Invulhulpen')

    taskStore.currentRootTaskId[FormType.DPIA] = '2'
    await wrapper.vm.$nextTick()
    expect(document.title).toBe('Risico’s - DPIA - Invulhulpen')

    nav.goToLanding()
    await wrapper.vm.$nextTick()
    expect(document.title).toBe('Overzicht - Invulhulpen')
  })
})

describe('App.vue: a save that storage refuses', () => {
  // Stands in for the form, and hands out the provider App gives it.
  const FormProbe = {
    name: 'Form',
    setup: () => ({ persistence: inject(PERSISTENCE_KEY) }),
    template: '<div class="form-stub" />',
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    vi.spyOn(useSchemaStore(), 'getUrn').mockReturnValue('urn:nl:dpia:3.0')
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.querySelectorAll('nldd-notification').forEach((el) => el.remove())
  })

  function storageThatRefuses() {
    return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
    })
  }

  async function openApp() {
    const wrapper = mount(App, { global: { stubs: { LandingView: LandingStub, Form: FormProbe } } })
    const landing = wrapper.findComponent(LandingStub)
    const navigation = landing.props('navigation') as NavigationFunctions
    const go = async (to: () => void) => { to(); await nextTick() }
    // Saves like the watchers of the form do, for the form that is open.
    const save = async () => {
      const { persistence } = wrapper.findComponent(FormProbe).vm as unknown as {
        persistence: { saveAppState: () => void }
      }
      persistence.saveAppState()
      await nextTick()
    }
    return { wrapper, navigation, go, save }
  }

  async function openForm() {
    const app = await openApp()
    await app.go(app.navigation.goToDPIA)
    return app
  }

  const notifications = () => Array.from(document.querySelectorAll('nldd-notification'))

  it('says nothing while saving works', async () => {
    const { save } = await openForm()

    await save()

    expect(notifications()).toHaveLength(0)
  })

  it('says that saving failed and advises to export, until it works again', async () => {
    const { save } = await openForm()
    const setItem = storageThatRefuses()

    await save()

    expect(notifications()).toHaveLength(1)
    const [notification] = notifications()
    expect(notification.getAttribute('text')).toBe('Opslaan in deze browser is niet gelukt')
    expect(notification.getAttribute('supporting-text')).toBe(
      'Je laatste wijzigingen gaan verloren als je dit formulier verlaat of de pagina sluit. '
      + 'Exporteer je antwoorden als PDF of JSON om ze te bewaren.',
    )
    // critical is the variant that interrupts and never leaves on a clock.
    expect(notification.getAttribute('variant')).toBe('critical')

    setItem.mockRestore()
    await save()
    expect(notifications()).toHaveLength(0)
  })

  it('does not say it again for every next write that fails: the one message stays as it is', async () => {
    const { save } = await openForm()
    storageThatRefuses()
    await save()
    const [first] = notifications()

    await save()
    await save()

    expect(notifications()).toEqual([first])
  })

  it('does not come back by itself once the user has closed it, while saving keeps failing', async () => {
    const { save } = await openForm()
    storageThatRefuses()
    await save()
    notifications()[0].remove()

    await save()

    expect(notifications()).toHaveLength(0)
  })

  it('leaves on the overview, where there is nothing to export, and returns with the form', async () => {
    const { navigation, go, save } = await openForm()
    storageThatRefuses()
    await save()
    expect(notifications()).toHaveLength(1)

    await go(navigation.goToLanding)
    expect(notifications()).toHaveLength(0)

    // Storage still has nothing for this form, so its answers are still only on screen.
    await go(navigation.goToDPIA)
    expect(notifications()).toHaveLength(1)
  })

  it('stays away in another form, where nothing failed', async () => {
    const { navigation, go, save } = await openForm()
    const setItem = storageThatRefuses()
    await save()
    setItem.mockRestore()

    await go(navigation.goToLanding)
    await go(navigation.goToPreScanDPIA)
    expect(notifications()).toHaveLength(0)

    await save()
    expect(notifications()).toHaveLength(0)
  })

  it('shows one message when a second form fails too', async () => {
    const { navigation, go, save } = await openForm()
    storageThatRefuses()
    await save()

    await go(navigation.goToLanding)
    await go(navigation.goToPreScanDPIA)
    expect(notifications()).toHaveLength(0)
    await save()

    expect(notifications()).toHaveLength(1)
  })

  it('does not return after "Wis alle opgeslagen gegevens": nothing unsaved is left to warn about', async () => {
    const { wrapper, navigation, go, save } = await openForm()
    const setItem = storageThatRefuses()
    await save()
    setItem.mockRestore()
    await go(navigation.goToLanding)

    wrapper.findComponent(LandingStub).vm.$emit('clearAll')
    await go(navigation.goToDPIA)

    expect(notifications()).toHaveLength(0)
  })

  it('takes the message along when the app goes away', async () => {
    const { wrapper, save } = await openForm()
    storageThatRefuses()
    await save()
    expect(notifications()).toHaveLength(1)

    wrapper.unmount()

    expect(notifications()).toHaveLength(0)
  })
})
