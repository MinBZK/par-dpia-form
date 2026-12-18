import { describe, it, expect, beforeEach, vi } from 'vitest'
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
  props: ['navigation', 'namespace', 'validData', 'autoStart', 'bannerTitle', 'reformulateText', 'getSuggestions'],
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
    expect(typeof nav.goToAIIA).toBe('function')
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

  it('navigates to the AIIA form via goToAIIA and configures the stores', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions

    taskStore.isInitialized[FormType.AIIA] = true

    nav.goToAIIA!()
    await wrapper.vm.$nextTick()

    expect(taskStore.activeNamespace).toBe(FormType.AIIA)
    expect(answerStore.activeNamespace).toBe(FormType.AIIA)
    expect(taskStore.isInitialized[FormType.AIIA]).toBe(false)

    expect(wrapper.findComponent(LandingStub).exists()).toBe(false)
    const form = wrapper.findComponent(FormStub)
    expect(form.exists()).toBe(true)
    expect(form.props('namespace')).toBe(FormType.AIIA)
    expect(form.props('validData')).toBeNull()
    expect(typeof form.props('reformulateText')).toBe('function')
    expect(typeof form.props('getSuggestions')).toBe('function')
    expect(wrapper.find('#aiia-chat-key').exists()).toBe(false)
  })

  it('uses the shared AIIA prompt builder for web form requests', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reply: 'Een heldere tekst.' }),
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const wrapper = mountApp()
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
      nav.goToAIIA!()
      await wrapper.vm.$nextTick()

      const reformulateText = wrapper.findComponent(FormStub).props('reformulateText') as (
        task: { id: string; task: string; description?: string },
        answer: string,
      ) => Promise<string>
      await expect(reformulateText({ id: '1.1.1', task: 'Een taak' }, 'Een antwoord.'))
        .resolves.toBe('Een heldere tekst.')

      const request = JSON.parse(fetchMock.mock.calls[0][1].body)
      expect(fetchMock.mock.calls[0][1].headers.authorization).toBeUndefined()
      // Reformuleren gebruikt nu een getagde user-payload (<vraag>, <tekst>) i.p.v. een vrije tekst.
      // Dit maakt de input voor het model duidelijker en voorkomt prompt-injectie.
      expect(request.messages[0]).toEqual({
        role: 'system',
        content: expect.stringContaining('Herformuleer de tekst in helder, beknopt en professioneel Nederlands.'),
      })
      expect(request.messages[1].role).toBe('user')
      const userContent: string = request.messages[1].content
      expect(userContent).toContain('<vraag>')
      expect(userContent).toContain('Vraag 1.1.1: Een taak')
      expect(userContent).toContain('</vraag>')
      expect(userContent).toContain('<tekst>')
      expect(userContent).toContain('Een antwoord.')
      expect(userContent).toContain('</tekst>')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports provider and malformed-response errors for reformulation without a chat key', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    nav.goToAIIA!()
    await wrapper.vm.$nextTick()
    const reformulateText = wrapper.findComponent(FormStub).props('reformulateText') as (
      task: { id: string; task: string; description?: string },
      answer: string,
    ) => Promise<string>
    const task = { id: '1.1.1', task: 'Een taak' }

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: 'Chat niet beschikbaar.' }),
    }))
    await expect(reformulateText(task, 'Een antwoord.')).rejects.toThrow('Chat niet beschikbaar.')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({}),
    }))
    await expect(reformulateText(task, 'Een antwoord.')).rejects.toThrow('Chatverzoek mislukt (HTTP 502).')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    }))
    await expect(reformulateText(task, 'Een antwoord.')).rejects.toThrow('Het chat-antwoord bevat geen tekst.')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => { throw new Error('invalid JSON') },
    }))
    await expect(reformulateText(task, 'Een antwoord.')).rejects.toThrow('Het chat-antwoord bevat geen tekst.')
    vi.unstubAllGlobals()
  })

  it('sends an answer to the AIIA corpus suggestion endpoint', async () => {
    const matches = [{ id: '1', title: 'Bron', text: 'Een relevante passage.', similarity: 0.92 }]
    const answerSuggestion = 'Een antwoord dat met de gevonden bron is onderbouwd.'
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ answer: answerSuggestion, matches }),
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const wrapper = mountApp()
      const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
      nav.goToAIIA!()
      await wrapper.vm.$nextTick()

      const getSuggestions = wrapper.findComponent(FormStub).props('getSuggestions') as (
        task: { task: string; description?: string },
        answer: string,
      ) => Promise<{ answer: string | null; matches: typeof matches }>
      const task = { task: 'Wat is het doel?', description: 'Beschrijf het doel.' }
      await expect(getSuggestions(task, 'Een antwoord dat lang genoeg is voor de test.'))
        .resolves.toEqual({ answer: answerSuggestion, matches })

      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('/api/v1/chat/suggestions')
      expect(init.headers.authorization).toBeUndefined()
      expect(JSON.parse(init.body)).toEqual({
        answer: 'Een antwoord dat lang genoeg is voor de test.',
        task,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports API errors and malformed suggestion responses without a chat key', async () => {
    const wrapper = mountApp()
    const nav = wrapper.findComponent(LandingStub).props('navigation') as NavigationFunctions
    nav.goToAIIA!()
    await wrapper.vm.$nextTick()
    const getSuggestions = wrapper.findComponent(FormStub).props('getSuggestions') as (
      task: { task: string; description?: string },
      answer: string,
    ) => Promise<unknown>
    const task = { task: 'Wat is het doel?' }

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: 'Geen embeddingmodel gekozen.' }),
    }))
    await expect(getSuggestions(task, 'Een antwoord dat lang genoeg is voor de test.'))
      .rejects.toThrow('Geen embeddingmodel gekozen.')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({}),
    }))
    await expect(getSuggestions(task, 'Een antwoord dat lang genoeg is voor de test.'))
      .rejects.toThrow('Suggestieverzoek mislukt (HTTP 502).')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ answer: null, matches: null }),
    }))
    await expect(getSuggestions(task, 'Een antwoord dat lang genoeg is voor de test.'))
      .rejects.toThrow('onverwachte indeling')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => { throw new Error('invalid JSON') },
    }))
    await expect(getSuggestions(task, 'Een antwoord dat lang genoeg is voor de test.'))
      .rejects.toThrow('onverwachte indeling')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ answer: 42, matches: [] }),
    }))
    await expect(getSuggestions(task, 'Een antwoord dat lang genoeg is voor de test.'))
      .rejects.toThrow('onverwachte indeling')

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ answer: null, matches: [{ id: '1', title: 'Bron', text: 'Passage', similarity: 0.9 }] }),
    }))
    await expect(getSuggestions(task, 'Een antwoord dat lang genoeg is voor de test.'))
      .rejects.toThrow('bevat geen antwoordvoorstel')
    vi.unstubAllGlobals()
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
    seedCache(FormType.AIIA)
    const wrapper = mountApp()
    expect(wrapper.findComponent(LandingStub).props('cachedTypes')).toHaveLength(4)

    wrapper.findComponent(LandingStub).vm.$emit('clearAll')
    await wrapper.vm.$nextTick()

    for (const type of [FormType.PRE_SCAN, FormType.DPIA, FormType.IAMA, FormType.AIIA]) {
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
    [FormType.AIIA],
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
    [FormType.AIIA, 'goToAIIA'],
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
