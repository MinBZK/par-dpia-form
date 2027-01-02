import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, DOMWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { inject, ref, watch } from 'vue'

const exportToJsonMock = vi.fn()
const exportToPdfMock = vi.fn<() => Promise<void>>()
vi.mock('../../src/utils/jsonExport', () => ({
  exportToJson: (...args: unknown[]) => exportToJsonMock(...args),
}))
vi.mock('../../src/utils/pdfExport', () => ({
  exportToPdf: (...args: unknown[]) => exportToPdfMock(...args),
}))

const exportToMarkdownMock = vi.fn<() => Promise<void>>()
vi.mock('../../src/utils/markdownExport', () => ({
  exportToMarkdown: (...args: unknown[]) => exportToMarkdownMock(...args),
}))

const rebuildMock = vi.fn()
vi.mock('../../src/utils/applyState', () => ({
  rebuildRepeatableInstances: (...args: unknown[]) => rebuildMock(...args),
}))

import Form from '../../src/components/Form.vue'
import SaveStatusIndicator from '../../src/components/SaveStatusIndicator.vue'
import { PERSISTENCE_KEY, type ExportFormat, type PersistenceProvider, type SaveStatus } from '../../src/persistence'
import { HEADING_LEVEL_KEY } from '../../src/injectionKeys'
import { FormType, type DPIA } from '../../src/models/dpia'
import type { AssessmentState } from '../../src/models/assessmentState'
import type { NavigationFunctions } from '../../src/models/navigation'
import { useTaskStore } from '../../src/stores/tasks'
import { useAnswerStore } from '../../src/stores/answers'
import * as t from 'io-ts'

type ValidData = t.TypeOf<typeof DPIA>

function makeValidData(): ValidData {
  return {
    name: 'DPIA',
    urn: 'urn:nl:dpia:3.0',
    version: '1.0',
    description: 'Data Protection Impact Assessment',
    tasks: [
      { id: '0', task: 'Inleiding', type: ['task_group'], tasks: [] },
      { id: '1', task: 'Ondertekening', type: ['signing'], tasks: [] },
    ],
  } as unknown as ValidData
}

function makeNavigation(): NavigationFunctions {
  return {
    goToLanding: vi.fn(),
    goToDPIA: vi.fn(),
    goToPreScanDPIA: vi.fn(),
  }
}

interface PersistenceOptions {
  savedState?: AssessmentState | null
  includeRestoreUiState?: boolean
  includeSnapshotBaseline?: boolean
  includeFlushSave?: boolean
  teardown?: (() => void) | undefined
  loadAppStateImpl?: () => AssessmentState | null | Promise<AssessmentState | null>
}

function makePersistence(opts: PersistenceOptions = {}) {
  const {
    savedState = null,
    includeRestoreUiState = true,
    includeSnapshotBaseline = true,
    includeFlushSave = true,
    teardown = undefined,
    loadAppStateImpl,
  } = opts

  const provider = {
    saveAppState: vi.fn(),
    loadAppState: vi.fn(loadAppStateImpl ?? (async () => savedState)),
    applyAppState: vi.fn(),
    clearSavedState: vi.fn(),
    setupWatchers: vi.fn(() => teardown),
  } as unknown as PersistenceProvider & Record<string, ReturnType<typeof vi.fn>>

  if (includeRestoreUiState) provider.restoreUiState = vi.fn()
  if (includeSnapshotBaseline) provider.snapshotBaseline = vi.fn()
  if (includeFlushSave) provider.flushSave = vi.fn()

  return provider as PersistenceProvider & Record<string, ReturnType<typeof vi.fn>>
}

const stubs = {
  // No props declared, so the back-text binding falls through as an attribute
  // on the stub root and stays assertable.
  // Renders the utility slot so the document actions Form puts in the top
  // navigation bar stay assertable.
  Banner: {
    name: 'Banner',
    emits: ['back'],
    template: '<div class="stub-banner"><slot name="utility" /></div>',
  },
  ProgressTracker: {
    name: 'ProgressTracker',
    props: ['disabled', 'navigable'],
    template: '<div class="stub-progress" :data-disabled="disabled" :data-navigable="navigable" />',
  },
  ExportMenu: {
    name: 'ExportMenu',
    props: ['split', 'menuBar', 'waiting'],
    emits: ['export'],
    template:
      '<div class="stub-exportmenu" :data-waiting="waiting"><button class="em-pdf" @click="$emit(\'export\', \'pdf\')">Exporteer als PDF</button><button class="em-json" @click="$emit(\'export\', \'json\')">Exporteer als JSON</button><button class="em-markdown" @click="$emit(\'export\', \'markdown\')">Exporteer als Markdown</button></div>',
  },
  TaskSection: {
    name: 'TaskSection',
    props: ['taskId'],
    template: '<div class="stub-tasksection" :data-task-id="taskId" />',
  },
  FileUploadPage: {
    name: 'FileUploadPage',
    emits: ['start'],
    template: '<div class="stub-fileupload"><button class="fu-start" @click="$emit(\'start\')" /></div>',
  },
  LiveResults: { name: 'LiveResults', template: '<div class="stub-liveresults" />' },
}

interface MountOptions {
  namespace?: FormType
  validData?: ValidData | null
  showBanner?: boolean
  showNavHeader?: boolean
  showFileActions?: boolean
  autoStart?: boolean
  contentInert?: boolean
  headingLevel?: 1 | 2
  persistence?: PersistenceProvider
}

async function mountForm(opts: MountOptions = {}) {
  const persistence = opts.persistence ?? makePersistence()
  const navigation = makeNavigation()
  const wrapper = mount(Form, {
    props: {
      navigation,
      namespace: opts.namespace ?? FormType.DPIA,
      validData: opts.validData === undefined ? makeValidData() : opts.validData,
      ...(opts.showBanner !== undefined ? { showBanner: opts.showBanner } : {}),
      ...(opts.showNavHeader !== undefined ? { showNavHeader: opts.showNavHeader } : {}),
      ...(opts.showFileActions !== undefined ? { showFileActions: opts.showFileActions } : {}),
      ...(opts.autoStart !== undefined ? { autoStart: opts.autoStart } : {}),
      ...(opts.contentInert !== undefined ? { contentInert: opts.contentInert } : {}),
      ...(opts.headingLevel !== undefined ? { headingLevel: opts.headingLevel } : {}),
    },
    global: {
      provide: { [PERSISTENCE_KEY as symbol]: persistence },
      stubs,
    },
  })
  await flushPromises()
  await wrapper.vm.$nextTick()
  return { wrapper, persistence, navigation }
}

function buttonByText(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('nldd-button').find((b) => b.attributes('text') === text)
}

// The utility bar holds buttons now, with a matching menu item for overflow.
function menuBarItemByText(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('nldd-toolbar-item nldd-button').find((b) => b.attributes('text') === text)
}

beforeEach(() => {
  setActivePinia(createPinia())
  exportToJsonMock.mockReset()
  exportToPdfMock.mockReset().mockResolvedValue(undefined)
  exportToMarkdownMock.mockReset().mockResolvedValue(undefined)
  rebuildMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.querySelectorAll('nldd-notification').forEach((element) => element.remove())
})

// Notifications are raised with NLDDNotification.show(), which puts them in the
// body rather than in the component.
const inBody = (selector: string) => new DOMWrapper(document.body).find(selector)

describe('Form.vue onMounted initialization', () => {
  it('renders the loading state before mount resolves, then the form', async () => {
    let resolveLoad: (v: AssessmentState | null) => void = () => {}
    const persistence = makePersistence({
      loadAppStateImpl: () =>
        new Promise<AssessmentState | null>((res) => {
          resolveLoad = res
        }),
    })

    const wrapper = mount(Form, {
      props: { navigation: makeNavigation(), namespace: FormType.DPIA, validData: makeValidData() },
      global: { provide: { [PERSISTENCE_KEY as symbol]: persistence }, stubs },
    })

    const loading = wrapper.find('nldd-inline-dialog[variant="loading"]')
    expect(loading.exists()).toBe(true)
    expect(loading.attributes('text')).toBe('Ophalen van taken...')

    resolveLoad(null)
    await flushPromises()
    await wrapper.vm.$nextTick()

    expect(wrapper.find('nldd-inline-dialog').exists()).toBe(false)
    expect(wrapper.find('.stub-progress').exists()).toBe(true)
  })

  it('rendert de sidebar-layout: ProgressTracker in het sidebar-nav en het form-content-gebied', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    const sidebarSection = wrapper.find('nldd-sidebar-section')
    expect(sidebarSection.exists()).toBe(true)
    expect(sidebarSection.attributes('sidebar-label')).toBe('Stappen navigatie')

    const nav = wrapper.find('nav[slot="sidebar"]')
    expect(nav.attributes('aria-label')).toBe('Stappen navigatie')
    expect(nav.find('.stub-progress').exists()).toBe(true)

    const content = wrapper.find('[role="form"]')
    expect(content.attributes('aria-labelledby')).toBe('current-section-heading')
  })

  // nldd-sidebar-section folds the contents into a sheet below its lg breakpoint
  // but leaves the trigger to the consumer: without one they are gone for good.
  describe('inhoudsopgave-sheet', () => {
    it('toont pas een knop zodra de inhoudsopgave is ingeklapt', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      expect(buttonByText(wrapper, 'Stappen')).toBeUndefined()

      wrapper.find('nldd-sidebar-section').element.dispatchEvent(
        new CustomEvent('collapse-change', { detail: { collapsed: true } }),
      )
      await wrapper.vm.$nextTick()

      const button = buttonByText(wrapper, 'Stappen')
      expect(button).toBeDefined()
      expect(button!.attributes('start-icon')).toBe('bullet-list')
      expect(button!.attributes('popup-type')).toBe('dialog')
      expect(button!.attributes('aria-haspopup')).toBeUndefined()
    })

    it('meldt op de knop of de sheet open staat', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      const section = wrapper.find('nldd-sidebar-section')
      section.element.dispatchEvent(new CustomEvent('collapse-change', { detail: { collapsed: true } }))
      await wrapper.vm.$nextTick()
      expect(buttonByText(wrapper, 'Stappen')!.attributes('expanded')).toBeUndefined()

      section.element.dispatchEvent(new CustomEvent('open'))
      await wrapper.vm.$nextTick()
      expect(buttonByText(wrapper, 'Stappen')!.attributes('expanded')).toBeDefined()

      section.element.dispatchEvent(new CustomEvent('close'))
      await wrapper.vm.$nextTick()
      expect(buttonByText(wrapper, 'Stappen')!.attributes('expanded')).toBeUndefined()
    })

    it('negeert open en close van een overlay binnen de sectie', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      const section = wrapper.find('nldd-sidebar-section')
      section.element.dispatchEvent(new CustomEvent('collapse-change', { detail: { collapsed: true } }))
      await wrapper.vm.$nextTick()

      wrapper.find('.stub-tasksection').element.dispatchEvent(new CustomEvent('open', { bubbles: true }))
      await wrapper.vm.$nextTick()

      expect(buttonByText(wrapper, 'Stappen')!.attributes('expanded')).toBeUndefined()
    })

    it('verbergt de knop weer zodra de inhoudsopgave terugkomt', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      const section = wrapper.find('nldd-sidebar-section').element

      section.dispatchEvent(new CustomEvent('collapse-change', { detail: { collapsed: true } }))
      await wrapper.vm.$nextTick()
      expect(buttonByText(wrapper, 'Stappen')).toBeDefined()

      section.dispatchEvent(new CustomEvent('collapse-change', { detail: { collapsed: false } }))
      await wrapper.vm.$nextTick()
      expect(buttonByText(wrapper, 'Stappen')).toBeUndefined()
    })

    // collapse-change fires only on a flip, and the component seeds its first
    // value silently. Opening straight into a narrow window would otherwise hide
    // the contents with no way back, so the attribute is watched as well.
    it('volgt het collapsed-attribuut, ook zonder event', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      const section = wrapper.find('nldd-sidebar-section').element
      expect(buttonByText(wrapper, 'Stappen')).toBeUndefined()

      section.setAttribute('collapsed', '')
      // MutationObserver callbacks are queued as a microtask.
      await Promise.resolve()
      await wrapper.vm.$nextTick()
      expect(buttonByText(wrapper, 'Stappen')).toBeDefined()

      section.removeAttribute('collapsed')
      await Promise.resolve()
      await wrapper.vm.$nextTick()
      expect(buttonByText(wrapper, 'Stappen')).toBeUndefined()
    })

    it('laat de observer los zodra de sectie verdwijnt', async () => {
      const { wrapper, persistence } = await mountForm({ autoStart: true })
      const section = wrapper.find('nldd-sidebar-section').element

      // Back to the loading state unmounts the section and clears the ref.
      persistence.load = vi.fn(() => new Promise(() => {}))
      await wrapper.setProps({ validData: null })
      await wrapper.vm.$nextTick()

      // A late attribute change on the detached element must not throw or
      // resurrect the button.
      expect(() => section.setAttribute('collapsed', '')).not.toThrow()
    })

    it('laat een inhoudsopgave die hoger is dan het scherm meescrollen tot zijn onderkant', async () => {
      let report: ResizeObserverCallback = () => {}
      const observe = vi.fn()
      const disconnect = vi.fn()
      vi.stubGlobal('ResizeObserver', class {
        constructor(callback: ResizeObserverCallback) { report = callback }
        observe = observe
        disconnect = disconnect
      })
      try {
        const { wrapper, persistence } = await mountForm({ autoStart: true })
        const section = wrapper.find('nldd-sidebar-section')
        const nav = wrapper.find('nav[aria-label="Stappen navigatie"]').element
        expect(observe).toHaveBeenCalledWith(nav)
        expect(section.attributes('sticky-top')).toBeUndefined()

        nav.getBoundingClientRect = () => ({ height: 1300 }) as DOMRect
        report([{ target: nav } as unknown as ResizeObserverEntry], {} as ResizeObserver)
        await wrapper.vm.$nextTick()
        expect(section.attributes('sticky-top')).toContain('- 1300px -')

        persistence.load = vi.fn(() => new Promise(() => {}))
        await wrapper.setProps({ validData: null })
        await wrapper.vm.$nextTick()
        wrapper.unmount()
        expect(disconnect).toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('leest een collapse-change zonder payload als uitgeklapt', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      const section = wrapper.find('nldd-sidebar-section').element

      section.dispatchEvent(new CustomEvent('collapse-change', { detail: { collapsed: true } }))
      await wrapper.vm.$nextTick()
      section.dispatchEvent(new CustomEvent('collapse-change'))
      await wrapper.vm.$nextTick()

      expect(buttonByText(wrapper, 'Stappen')).toBeUndefined()
    })

    it('opent de sheet via het component zelf, ook vanuit het overflow-menu', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      const section = wrapper.find('nldd-sidebar-section')
      const host = section.element as HTMLElement & { toggle?: () => void }
      host.toggle = vi.fn()

      section.element.dispatchEvent(
        new CustomEvent('collapse-change', { detail: { collapsed: true } }),
      )
      await wrapper.vm.$nextTick()

      await buttonByText(wrapper, 'Stappen')!.trigger('click')
      expect(host.toggle).toHaveBeenCalledTimes(1)

      const overflow = wrapper.findAll('nldd-menu-item[slot="overflow"]')
        .find((i) => i.attributes('text') === 'Stappen')!
      overflow.element.dispatchEvent(new CustomEvent('select', { bubbles: true }))
      await wrapper.vm.$nextTick()
      expect(host.toggle).toHaveBeenCalledTimes(2)
    })

    it('doet niets als het element nog niet is opgewaardeerd', async () => {
      const { wrapper } = await mountForm({ autoStart: true })
      wrapper.find('nldd-sidebar-section').element.dispatchEvent(
        new CustomEvent('collapse-change', { detail: { collapsed: true } }),
      )
      await wrapper.vm.$nextTick()

      // jsdom upgrades nothing, so toggle() is absent: the optional call has to
      // swallow that rather than throw.
      expect(() => buttonByText(wrapper, 'Stappen')!.trigger('click')).not.toThrow()
    })
  })

  it('sets an error message and stops loading when validData is null', async () => {
    const { wrapper, persistence } = await mountForm({ validData: null })

    expect(wrapper.find('[role="alert"] nldd-title h1').text()).toBe('Foutmelding')
    expect(wrapper.find('[role="alert"] nldd-title').attributes('size')).toBe('display-2')
    expect(wrapper.text()).toContain('Er is iets mis gegaan bij het inlezen van de vragen.')
    expect(wrapper.find('pre').text()).toContain('Geen geldige schemadata beschikbaar voor dpia')
    expect(persistence.loadAppState).not.toHaveBeenCalled()
  })

  it('applies saved state, rebuilds instances and calls optional hooks when present', async () => {
    const savedState: AssessmentState = {
      metadata: { createdAt: '2026-03-20T12:00:00Z' },
      answers: { '0.1': { value: 'Inleiding' } },
    }
    const { persistence } = await mountForm({ persistence: makePersistence({ savedState }) })

    expect(persistence.applyAppState).toHaveBeenCalledWith(savedState)
    expect(rebuildMock).toHaveBeenCalledTimes(1)
    expect(persistence.restoreUiState).toHaveBeenCalledTimes(1)
    expect(persistence.snapshotBaseline).toHaveBeenCalledTimes(1)
    expect(persistence.setupWatchers).toHaveBeenCalledTimes(1)
  })

  it('skips saved-state handling when no saved state is returned', async () => {
    const { persistence } = await mountForm({ persistence: makePersistence({ savedState: null }) })

    expect(persistence.applyAppState).not.toHaveBeenCalled()
    expect(rebuildMock).not.toHaveBeenCalled()
  })

  it('works when optional persistence hooks (restoreUiState / snapshotBaseline) are absent', async () => {
    const persistence = makePersistence({
      includeRestoreUiState: false,
      includeSnapshotBaseline: false,
    })
    const { wrapper } = await mountForm({ persistence })

    expect(wrapper.find('.stub-progress').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('runs the teardown from setupWatchers when the form unmounts', async () => {
    const teardown = vi.fn()
    const persistence = makePersistence({ teardown })
    const { wrapper } = await mountForm({ persistence })

    expect(persistence.setupWatchers).toHaveBeenCalledTimes(1)
    expect(teardown).not.toHaveBeenCalled()
    wrapper.unmount()
    expect(teardown).toHaveBeenCalledTimes(1)
  })

  it('does not register teardown when setupWatchers returns undefined', async () => {
    const persistence = makePersistence({ teardown: undefined })
    const { wrapper } = await mountForm({ persistence })
    expect(() => wrapper.unmount()).not.toThrow()
  })

  it('stops the watchers setupWatchers created once the form unmounts', async () => {
    const onAnswersChange = vi.fn()
    const persistence = makePersistence()
    persistence.setupWatchers = vi.fn(() => {
      watch(() => useAnswerStore().answers, onAnswersChange, { deep: true, flush: 'sync' })
    })
    const { wrapper } = await mountForm({ persistence })

    useAnswerStore().setAnswer('0.1', 'voor unmount')
    expect(onAnswersChange).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    useAnswerStore().setAnswer('0.1', 'na unmount')
    expect(onAnswersChange).toHaveBeenCalledTimes(1)
  })

  it('leaves the stores alone when it unmounts before the saved state arrives', async () => {
    let resolveLoad: (v: AssessmentState | null) => void = () => {}
    const persistence = makePersistence({
      loadAppStateImpl: () => new Promise<AssessmentState | null>((res) => { resolveLoad = res }),
    })
    const wrapper = mount(Form, {
      props: { navigation: makeNavigation(), namespace: FormType.DPIA, validData: makeValidData() },
      global: { provide: { [PERSISTENCE_KEY as symbol]: persistence }, stubs },
    })

    wrapper.unmount()
    resolveLoad({ metadata: { createdAt: '2026-03-20T12:00:00Z' }, answers: { '0.1': { value: 'oud' } } })
    await flushPromises()

    expect(persistence.applyAppState).not.toHaveBeenCalled()
    expect(persistence.snapshotBaseline).not.toHaveBeenCalled()
    expect(persistence.setupWatchers).not.toHaveBeenCalled()
  })
})

describe('Form.vue onMounted error handling', () => {
  it('captures an Error message thrown during initialization', async () => {
    const persistence = makePersistence({
      loadAppStateImpl: () => {
        throw new Error('boom')
      },
    })
    const { wrapper } = await mountForm({ persistence })

    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.find('pre').text()).toContain('boom')
  })

  it('falls back to a generic Dutch message for non-Error throws', async () => {
    const persistence = makePersistence({
      loadAppStateImpl: () => {
        throw 'not-an-error'
      },
    })
    const { wrapper } = await mountForm({ persistence })

    expect(wrapper.find('pre').text()).toContain('Er is een onbekende fout opgetreden')
  })
})

describe('Form.vue autoStart', () => {
  it('auto-starts the form (skips FileUploadPage) when autoStart is true', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    expect(wrapper.find('.stub-fileupload').exists()).toBe(false)
    expect(wrapper.find('.stub-tasksection').exists()).toBe(true)
  })

  it('shows FileUploadPage and not the task section when autoStart is false', async () => {
    const { wrapper } = await mountForm({ autoStart: false })

    expect(wrapper.find('.stub-fileupload').exists()).toBe(true)
    expect(wrapper.find('.stub-tasksection').exists()).toBe(false)
  })
})

describe('Form.vue prop-driven template branches', () => {
  it('renders the Banner with the back link to the overview when showBanner is true (default)', async () => {
    const { wrapper } = await mountForm({})
    const banner = wrapper.find('.stub-banner')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('back-text')).toBe('Overzicht')
  })

  it('hides the Banner when showBanner is false', async () => {
    const { wrapper } = await mountForm({ showBanner: false })
    expect(wrapper.find('.stub-banner').exists()).toBe(false)
  })

  it('navigates to the landing page when the Banner emits back', async () => {
    const { wrapper, navigation } = await mountForm({})

    wrapper.findComponent({ name: 'Banner' }).vm.$emit('back')
    await wrapper.vm.$nextTick()

    expect(navigation.goToLanding).toHaveBeenCalledTimes(1)
  })

  it('puts the document actions in the utility menu bar once the form has started', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const bar = wrapper.find('nldd-toolbar')
    expect(bar.exists()).toBe(true)
    expect(bar.attributes('slot')).toBe('utility')
    expect(bar.attributes('accessible-label')).toBe('Acties voor dit formulier')
  })

  it('leaves the menu bar out when showNavHeader is false', async () => {
    const { wrapper } = await mountForm({ autoStart: true, showNavHeader: false })
    expect(wrapper.find('nldd-toolbar').exists()).toBe(false)
  })

  it('leaves the menu bar out before the form has started', async () => {
    const { wrapper } = await mountForm({ autoStart: false })
    expect(wrapper.find('nldd-toolbar').exists()).toBe(false)
  })

  it('leaves the menu bar out when showFileActions is false', async () => {
    const { wrapper } = await mountForm({ autoStart: true, showFileActions: false })
    expect(wrapper.find('nldd-toolbar').exists()).toBe(false)
  })

  it('marks ProgressTracker navigable for DPIA', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.DPIA })
    expect(wrapper.find('.stub-progress').attributes('data-navigable')).toBe('true')
  })

  it('marks ProgressTracker navigable for PRE_SCAN', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.PRE_SCAN })
    expect(wrapper.find('.stub-progress').attributes('data-navigable')).toBe('true')
  })

  it('shows the document actions only when started and showFileActions is true', async () => {
    const { wrapper } = await mountForm({ autoStart: true, showFileActions: true })
    expect(menuBarItemByText(wrapper, 'Begin nieuwe DPIA')).toBeTruthy()
    expect(wrapper.findAll('.stub-exportmenu').length).toBeGreaterThan(0)
  })

  it('hides the document actions when showFileActions is false', async () => {
    const { wrapper } = await mountForm({ autoStart: true, showFileActions: false })
    expect(menuBarItemByText(wrapper, 'Begin nieuwe DPIA')).toBeFalsy()
  })

  it('labels the reset button "Begin nieuwe DPIA" for the DPIA namespace', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.DPIA, autoStart: true })
    expect(menuBarItemByText(wrapper, 'Begin nieuwe DPIA')).toBeTruthy()
  })

  it('labels the reset button "Begin nieuwe Pre-scan" for the PRE_SCAN namespace', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.PRE_SCAN, autoStart: true })
    expect(menuBarItemByText(wrapper, 'Begin nieuwe Pre-scan')).toBeTruthy()
  })

  it('labels the reset button "Begin nieuwe IAMA" for the IAMA namespace', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.IAMA, autoStart: true })
    expect(menuBarItemByText(wrapper, 'Begin nieuwe IAMA')).toBeTruthy()
  })
})

describe('Form.vue navigation buttons', () => {
  it('on the first (non-last) section: shows "Volgende stap" and the completed checkbox, hides "Vorige stap"', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    expect(buttonByText(wrapper, 'Vorige stap')).toBeFalsy()
    expect(buttonByText(wrapper, 'Volgende stap')).toBeTruthy()
    expect(wrapper.find('nldd-checkbox-field.step-complete').exists()).toBe(true)
    // No last-section ExportMenu in the content area on a non-last section.
    expect(wrapper.find('.step-actions .stub-exportmenu').exists()).toBe(false)
  })

  it('goToNext flushes saves and advances; the last section shows "Vorige stap" + the content ExportMenu', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: true })
    const taskStore = useTaskStore()

    await buttonByText(wrapper, 'Volgende stap')!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(persistence.flushSave).toHaveBeenCalled()
    expect(taskStore.currentRootTaskId[FormType.DPIA]).toBe('1')

    expect(buttonByText(wrapper, 'Vorige stap')).toBeTruthy()
    // The last section renders the shared ExportMenu (with a real PDF export
    // button) inside the navigation button group.
    expect(wrapper.find('.step-actions .stub-exportmenu').exists()).toBe(true)
    expect(wrapper.findAll('.em-pdf').length).toBeGreaterThan(0)
    expect(buttonByText(wrapper, 'Volgende stap')).toBeFalsy()
    expect(wrapper.find('nldd-checkbox-field').exists()).toBe(false)
  })

  it('goToPrevious flushes saves and goes back a section', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: true })
    const taskStore = useTaskStore()

    await buttonByText(wrapper, 'Volgende stap')!.trigger('click')
    await wrapper.vm.$nextTick()
    ;(persistence.flushSave as ReturnType<typeof vi.fn>).mockClear()

    await buttonByText(wrapper, 'Vorige stap')!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(persistence.flushSave).toHaveBeenCalled()
    expect(taskStore.currentRootTaskId[FormType.DPIA]).toBe('0')
  })

  it('flushBeforeNavigate is a no-op when persistence.flushSave is absent', async () => {
    const persistence = makePersistence({ includeFlushSave: false })
    const { wrapper } = await mountForm({ autoStart: true, persistence })
    const taskStore = useTaskStore()

    await buttonByText(wrapper, 'Volgende stap')!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(taskStore.currentRootTaskId[FormType.DPIA]).toBe('1')
  })

  it('toggling the completed checkbox calls toggleCompleteForTaskId and flushes', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: true })
    const taskStore = useTaskStore()
    ;(persistence.flushSave as ReturnType<typeof vi.fn>).mockClear()

    // The field reports the new state in the change detail.
    const checkbox = wrapper.find('nldd-checkbox-field')
    checkbox.element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
    await wrapper.vm.$nextTick()

    expect(taskStore.isRootTaskCompleted('0')).toBe(true)
    expect(persistence.flushSave).toHaveBeenCalled()
  })

  it('ignores the duplicate change the inner checkbox re-emits through the shadow boundary', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const taskStore = useTaskStore()
    const checkbox = wrapper.find('nldd-checkbox-field')

    // One click arrives twice: nldd-checkbox emits composed: true and the field
    // emits its own. Both carry the same state, so the second must not undo it.
    checkbox.element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
    checkbox.element.dispatchEvent(new CustomEvent('change', { detail: { checked: true } }))
    await wrapper.vm.$nextTick()

    expect(taskStore.isRootTaskCompleted('0')).toBe(true)
  })

  it('ignores a change event without a checked flag', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const taskStore = useTaskStore()

    await wrapper.find('nldd-checkbox-field').trigger('change')

    expect(taskStore.isRootTaskCompleted('0')).toBe(false)
  })
})

describe('Form.vue export handlers', () => {
  it('handleExport(pdf) calls exportToPdf from the last-section ExportMenu', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    await buttonByText(wrapper, 'Volgende stap')!.trigger('click')
    await wrapper.vm.$nextTick()

    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()

    expect(exportToPdfMock).toHaveBeenCalledTimes(1)
  })

  it('handleExport logs an error when exportToPdf rejects', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    exportToPdfMock.mockRejectedValueOnce(new Error('pdf failed'))

    const { wrapper } = await mountForm({ autoStart: true })
    await buttonByText(wrapper, 'Volgende stap')!.trigger('click')
    await wrapper.vm.$nextTick()

    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()

    expect(consoleSpy).toHaveBeenCalledWith('Failed to export pdf:', expect.any(Error))
  })

  it('tells the user when an export fails, until they dismiss it or try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    exportToPdfMock.mockRejectedValueOnce(new Error('pdf failed'))
    exportToJsonMock.mockImplementationOnce(() => {
      throw new Error('json failed')
    })
    exportToMarkdownMock.mockRejectedValueOnce(new Error('markdown failed'))

    const { wrapper } = await mountForm({ autoStart: true })
    expect(inBody('nldd-notification').exists()).toBe(false)

    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()
    const notification = inBody('nldd-notification')
    expect(notification.attributes('variant')).toBe('critical')
    expect(notification.attributes('text')).toBe('Exporteren als PDF is niet gelukt')
    expect(notification.attributes('supporting-text')).toBe('Probeer het opnieuw.')

    await notification.trigger('dismiss')
    expect(inBody('nldd-notification').exists()).toBe(false)

    await wrapper.findAll('.em-json')[0].trigger('click')
    await flushPromises()
    expect(inBody('nldd-notification').attributes('text')).toBe('Exporteren als JSON is niet gelukt')

    await wrapper.findAll('.em-markdown')[0].trigger('click')
    await flushPromises()
    expect(inBody('nldd-notification').attributes('text')).toBe('Exporteren als Markdown is niet gelukt')

    // The same failure again is a notification again: the bug this guards is a
    // second one that never showed.
    exportToMarkdownMock.mockRejectedValueOnce(new Error('markdown failed'))
    const first = inBody('nldd-notification').element
    await wrapper.findAll('.em-markdown')[0].trigger('click')
    await flushPromises()
    expect(first.isConnected).toBe(false)
    expect(document.body.querySelectorAll('nldd-notification')).toHaveLength(1)
    expect(inBody('nldd-notification').attributes('text')).toBe('Exporteren als Markdown is niet gelukt')

    // A next attempt that works takes the failure away.
    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()
    expect(inBody('nldd-notification').exists()).toBe(false)
  })

  it('takes a failure notification along when the form unmounts', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    exportToPdfMock.mockRejectedValueOnce(new Error('pdf failed'))
    const { wrapper } = await mountForm({ autoStart: true })
    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()

    const notification = inBody('nldd-notification').element

    wrapper.unmount()

    expect(notification.isConnected).toBe(false)
  })

  it('exports to JSON via the ExportMenu', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    await wrapper.findAll('.em-json')[0].trigger('click')
    await flushPromises()

    expect(exportToJsonMock).toHaveBeenCalledTimes(1)
    expect(exportToJsonMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, undefined)
  })

  it('exports to Markdown via the ExportMenu (handleExport markdown branch)', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    await wrapper.findAll('.em-markdown')[0].trigger('click')
    await flushPromises()

    expect(exportToMarkdownMock).toHaveBeenCalledTimes(1)
    expect(exportToMarkdownMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, undefined)
  })

  it('exports a PDF without a version where the form keeps no versions', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()

    expect(exportToPdfMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), undefined, undefined)
  })

  it('hands the version the provider names to every export', async () => {
    const stamp = { version: 12, versionHash: 'a3f9c2e1b07d4c55e1f0a9d8c7b6a5948372615049382716a5b4c3d2e1f00918' }
    const persistence = makePersistence()
    persistence.prepareExport = vi.fn(async () => ({ stamp }))
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()
    await wrapper.findAll('.em-json')[0].trigger('click')
    await flushPromises()
    await wrapper.findAll('.em-markdown')[0].trigger('click')
    await flushPromises()

    // Which file it is for matters: not every format holds the same answers.
    expect(vi.mocked(persistence.prepareExport!).mock.calls).toEqual([['pdf'], ['json'], ['markdown']])
    expect(exportToPdfMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), undefined, stamp)
    expect(exportToJsonMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, stamp)
    expect(exportToMarkdownMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, stamp)
  })

  it('exports without a version when the provider has none to name', async () => {
    const persistence = makePersistence()
    persistence.prepareExport = vi.fn(async () => ({}))
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    await wrapper.findAll('.em-json')[0].trigger('click')
    await flushPromises()

    expect(exportToJsonMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, undefined)
  })

  // The reader left the form while the version was looked up.
  it.each(['pdf', 'json', 'markdown'])('writes no %s file when the provider says none is to be written', async (format) => {
    const persistence = makePersistence()
    persistence.prepareExport = vi.fn(async () => null)
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    await wrapper.findAll(`.em-${format}`)[0].trigger('click')
    await flushPromises()

    expect(persistence.prepareExport).toHaveBeenCalledTimes(1)
    expect(exportToPdfMock).not.toHaveBeenCalled()
    expect(exportToJsonMock).not.toHaveBeenCalled()
    expect(exportToMarkdownMock).not.toHaveBeenCalled()
  })

  it('shows on the export button that it waits for the version, and starts no second export meanwhile', async () => {
    const stamp = { version: 3, versionHash: 'a3f9c2e1b07d4c55e1f0a9d8c7b6a5948372615049382716a5b4c3d2e1f00918' }
    let found!: (prepared: { stamp: typeof stamp }) => void
    const persistence = makePersistence()
    persistence.prepareExport = vi.fn(() => new Promise<{ stamp: typeof stamp }>((resolve) => { found = resolve }))
    const { wrapper } = await mountForm({ autoStart: true, persistence })
    // On the last step there are two: in the toolbar and under the questions.
    await buttonByText(wrapper, 'Volgende stap')!.trigger('click')
    await wrapper.vm.$nextTick()
    const menu = () => wrapper.findAll('.stub-exportmenu').map((each) => each.attributes('data-waiting')).join()
    expect(menu()).toBe('false,false')

    await wrapper.findAll('.em-json')[0].trigger('click')
    await wrapper.findAll('.em-json')[0].trigger('click')
    await wrapper.findAll('.em-pdf')[1].trigger('click')

    expect(menu()).toBe('true,true')
    expect(persistence.prepareExport).toHaveBeenCalledTimes(1)
    expect(exportToJsonMock).not.toHaveBeenCalled()

    found({ stamp })
    await flushPromises()

    expect(menu()).toBe('false,false')
    expect(exportToJsonMock).toHaveBeenCalledTimes(1)
    expect(exportToJsonMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), undefined, stamp)
    expect(exportToPdfMock).not.toHaveBeenCalled()

    // The wait is over, so the next export is a new one.
    await wrapper.findAll('.em-pdf')[0].trigger('click')
    expect(persistence.prepareExport).toHaveBeenCalledTimes(2)
  })

  it('stops showing the wait when looking up the version fails, and says the export failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const persistence = makePersistence()
    persistence.prepareExport = vi.fn(async () => { throw new Error('boom') })
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    await wrapper.findAll('.em-json')[0].trigger('click')
    await flushPromises()

    expect(wrapper.find('.stub-exportmenu').attributes('data-waiting')).toBe('false')
    expect(exportToJsonMock).not.toHaveBeenCalled()
    expect(inBody('nldd-notification').attributes('text')).toBe('Exporteren als JSON is niet gelukt')
  })

  it('reports on the version once the file is there, and not before', async () => {
    let written!: () => void
    exportToPdfMock.mockReturnValueOnce(new Promise<void>((resolve) => { written = resolve }))
    const persistence = makePersistence()
    const report = vi.fn()
    persistence.prepareExport = vi.fn(async () => ({ report }))
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()
    expect(exportToPdfMock).toHaveBeenCalledTimes(1)
    expect(report).not.toHaveBeenCalled()

    written()
    await flushPromises()
    expect(report).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['pdf', 'PDF', exportToPdfMock],
    ['json', 'JSON', exportToJsonMock],
    ['markdown', 'Markdown', exportToMarkdownMock],
  ])('says that a %s file could not be made, and nothing about the version of it', async (format, label, exporter) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    exporter.mockImplementationOnce(() => { throw new Error('boom') })
    const persistence = makePersistence()
    const report = vi.fn()
    persistence.prepareExport = vi.fn(async () => ({ report }))
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    await wrapper.findAll(`.em-${format}`)[0].trigger('click')
    await flushPromises()

    expect(exporter).toHaveBeenCalledTimes(1)
    expect(report).not.toHaveBeenCalled()
    expect(inBody('nldd-notification').attributes('text')).toBe(`Exporteren als ${label} is niet gelukt`)
  })

  it('reports nothing to someone who left the form while the file was being made', async () => {
    let written!: () => void
    exportToPdfMock.mockReturnValueOnce(new Promise<void>((resolve) => { written = resolve }))
    const persistence = makePersistence()
    const report = vi.fn()
    persistence.prepareExport = vi.fn(async () => ({ report }))
    const { wrapper } = await mountForm({ autoStart: true, persistence })
    await wrapper.findAll('.em-pdf')[0].trigger('click')
    await flushPromises()

    wrapper.unmount()
    written()
    await flushPromises()

    expect(report).not.toHaveBeenCalled()
  })

  // A page with a menu of its own in the header exports the way the buttons do.
  it('hands the export to the header', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    exportToPdfMock.mockRejectedValueOnce(new Error('pdf failed'))
    let exportAs!: (format: ExportFormat) => Promise<void>
    const wrapper = mount(Form, {
      props: { navigation: makeNavigation(), namespace: FormType.DPIA, validData: makeValidData(), autoStart: true },
      slots: {
        header: (scope: { exportAs: typeof exportAs }) => {
          exportAs = scope.exportAs
          return []
        },
      },
      global: { provide: { [PERSISTENCE_KEY as symbol]: makePersistence() }, stubs },
    })
    await flushPromises()

    await exportAs('pdf')

    expect(exportToPdfMock).toHaveBeenCalledTimes(1)
    expect(inBody('nldd-notification').attributes('text')).toBe('Exporteren als PDF is niet gelukt')
    wrapper.unmount()
  })

  it('does not wait at all where the form keeps no versions', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    await wrapper.findAll('.em-json')[0].trigger('click')

    expect(exportToJsonMock).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.stub-exportmenu').attributes('data-waiting')).toBe('false')
  })
})

describe('Form.vue handleStart (FileUploadPage)', () => {
  it('starts without file data: just sets formStarted, no apply/rebuild', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: false })

    await wrapper.find('.fu-start').trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.stub-tasksection').exists()).toBe(true)
    expect(persistence.applyAppState).not.toHaveBeenCalled()
    expect(rebuildMock).not.toHaveBeenCalled()
  })

  it('starts with file data: applies state, rebuilds instances and syncs', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: false })
    const fileData: AssessmentState = {
      metadata: { createdAt: '2026-03-20T12:00:00Z' },
      answers: { '0.1': { value: 'Inleiding' } },
    }

    const fileUpload = wrapper.findComponent({ name: 'FileUploadPage' })
    fileUpload.vm.$emit('start', fileData)
    await wrapper.vm.$nextTick()

    expect(persistence.applyAppState).toHaveBeenCalledWith(fileData)
    expect(rebuildMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), fileData.answers)
    expect(wrapper.find('.stub-tasksection').exists()).toBe(true)
  })

  it('takes a pre-scan along with an empty DPIA, without its completed steps', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: false })
    const metadata = { createdAt: '2026-03-20T12:00:00Z', urn: 'urn:nl:prescan:2.0', completedTasks: ['0'] }
    const answers = { '0.2': { value: 'Naam', lastEditedAt: '2026-03-20T12:00:00Z' } }

    wrapper.findComponent({ name: 'FileUploadPage' }).vm.$emit('start', { metadata, answers })
    await wrapper.vm.$nextTick()

    expect(persistence.applyAppState).toHaveBeenCalledWith({
      metadata: { createdAt: metadata.createdAt }, answers: {}, _prescanAnswers: answers,
    })
    expect(rebuildMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), {})
  })
})

describe('Form.vue handleReset', () => {
  it('clears state, resets stores and returns to the FileUploadPage', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: true })
    const taskStore = useTaskStore()
    const answerStore = useAnswerStore()
    answerStore.answers[FormType.DPIA] = { '0.1': { value: 'Inleiding' } }
    // The pre-scan the DPIA was built on; a new DPIA starts without it.
    answerStore.answers[FormType.PRE_SCAN] = { '0.2': { value: 'Bron' } }
    taskStore.completedRootTaskIds[FormType.DPIA] = new Set(['0'])

    await menuBarItemByText(wrapper, 'Begin nieuwe DPIA')!.trigger('click')
    await wrapper.vm.$nextTick()

    // The button only asks; the reset happens on confirm.
    expect(persistence.clearSavedState).not.toHaveBeenCalled()
    expect(wrapper.find('nldd-modal-dialog').attributes('supporting-text'))
      .toContain('1 ingevuld antwoord')

    await buttonByText(wrapper, 'Ja, begin nieuwe DPIA')!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(persistence.clearSavedState).toHaveBeenCalledWith(FormType.DPIA)
    expect(answerStore.answers[FormType.DPIA]).toEqual({})
    expect(answerStore.answers[FormType.PRE_SCAN]).toEqual({})
    expect(taskStore.completedRootTaskIds[FormType.DPIA]).toEqual(new Set())
    expect(wrapper.find('.stub-fileupload').exists()).toBe(true)
    expect(wrapper.find('.stub-tasksection').exists()).toBe(false)
  })

  it('leaves the pre-scan alone when another form than the DPIA starts over', async () => {
    const { wrapper } = await mountForm({ autoStart: true, namespace: FormType.IAMA })
    const answerStore = useAnswerStore()
    answerStore.answers[FormType.PRE_SCAN] = { '0.2': { value: 'Eigen pre-scan' } }

    await menuBarItemByText(wrapper, 'Begin nieuwe IAMA')!.trigger('click')
    await wrapper.vm.$nextTick()
    await buttonByText(wrapper, 'Ja, begin nieuwe IAMA')!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(answerStore.answers[FormType.PRE_SCAN]).toEqual({ '0.2': { value: 'Eigen pre-scan' } })
  })

  it('cancels without clearing, and phrases the warning without a count', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: true })

    await menuBarItemByText(wrapper, 'Begin nieuwe DPIA')!.trigger('click')
    await wrapper.vm.$nextTick()

    // Nothing answered yet, so there is no number worth naming.
    expect(wrapper.find('nldd-modal-dialog').attributes('supporting-text'))
      .toContain('De opgeslagen DPIA wordt definitief gewist')

    await buttonByText(wrapper, 'Annuleer')!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(persistence.clearSavedState).not.toHaveBeenCalled()
  })

  it('pluralises the warning for more than one answer', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const answerStore = useAnswerStore()
    answerStore.answers[FormType.DPIA] = { '0.1': { value: 'a' }, '0.2': { value: 'b' } }

    await menuBarItemByText(wrapper, 'Begin nieuwe DPIA')!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('nldd-modal-dialog').attributes('supporting-text'))
      .toContain('2 ingevulde antwoorden')
  })

  it('uses the rootTaskIds fallback "0" and skips re-init when validData is null', async () => {
    const { wrapper } = await mountForm({ validData: null })
    const taskStore = useTaskStore()
    taskStore.rootTaskIds[FormType.DPIA] = []
    const initSpy = vi.spyOn(taskStore, 'init')

    ;(wrapper.vm as unknown as { handleReset: () => void }).handleReset()
    await wrapper.vm.$nextTick()

    expect(taskStore.currentRootTaskId[FormType.DPIA]).toBe('0')
    expect(initSpy).not.toHaveBeenCalled()
  })

  it('uses the first rootTaskId when one exists', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const taskStore = useTaskStore()
    expect(taskStore.rootTaskIds[FormType.DPIA][0]).toBe('0')

    ;(wrapper.vm as unknown as { handleReset: () => void }).handleReset()
    await wrapper.vm.$nextTick()

    expect(taskStore.currentRootTaskId[FormType.DPIA]).toBe('0')
  })
})

describe('Form.vue LiveResults (PRE_SCAN)', () => {
  it('renders LiveResults when prescan, started and not on a signing task', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.PRE_SCAN, autoStart: true })
    expect(wrapper.find('.stub-liveresults').exists()).toBe(true)
  })

  it('hides LiveResults on a signing section', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.PRE_SCAN, autoStart: true })
    const taskStore = useTaskStore()
    taskStore.setRootTask('1')
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.stub-liveresults').exists()).toBe(false)
  })

  it('hides LiveResults for the DPIA namespace', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.DPIA, autoStart: true })
    expect(wrapper.find('.stub-liveresults').exists()).toBe(false)
  })
})

describe('Form.vue answers watcher and unmount', () => {
  it('adds the rows that follow a row the moment it is added, before there is an answer in it', async () => {
    const group = (id: string, child: string, dependencies?: unknown[]) =>
      ({ id, task: id, type: ['task_group'], repeatable: true, dependencies, tasks: [{ id: child, task: child, type: ['text_input'] }] })
    const validData = {
      ...makeValidData(),
      tasks: [
        ...makeValidData().tasks,
        { id: '3', task: 'Verwerkingen', type: ['task_group'], tasks: [group('3.1', '3.1.1')] },
        { id: '5', task: 'Partijen', type: ['task_group'], tasks: [
          group('5.1', '5.1.1', [{ type: 'instance_mapping', action: 'sync_instances', source: { id: '3.1.1' } }]),
        ] },
      ],
    } as unknown as ValidData
    const { wrapper } = await mountForm({ autoStart: true, validData })
    const taskStore = useTaskStore()
    expect(taskStore.getInstanceIdsForTask('5.1')).toEqual(['5.1[0]'])

    taskStore.addRepeatableTaskInstance('3.1', '3')
    await wrapper.vm.$nextTick()

    expect(taskStore.getInstanceIdsForTask('5.1')).toEqual(['5.1[0]', '5.1[1]'])
  })

  it('syncs instances when answers change (deep watcher)', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const answerStore = useAnswerStore()

    answerStore.answers[FormType.DPIA]['0.1'] = { value: 'Inleiding' }
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.stub-tasksection').exists()).toBe(true)
  })

  it('flushes pending saves on unmount when flushSave is present', async () => {
    const persistence = makePersistence({ includeFlushSave: true })
    const { wrapper } = await mountForm({ autoStart: true, persistence })
    ;(persistence.flushSave as ReturnType<typeof vi.fn>).mockClear()

    wrapper.unmount()
    expect(persistence.flushSave).toHaveBeenCalledTimes(1)
  })

  it('unmount does not throw when flushSave is absent', async () => {
    const persistence = makePersistence({ includeFlushSave: false })
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    expect(() => wrapper.unmount()).not.toThrow()
  })
})

describe('Form.vue isSigningTask computed', () => {
  it('is false for a task_group section and true for a signing section', async () => {
    const { wrapper } = await mountForm({ namespace: FormType.PRE_SCAN, autoStart: true })
    const taskStore = useTaskStore()

    expect(wrapper.find('.stub-liveresults').exists()).toBe(true)

    taskStore.setRootTask('1')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.stub-liveresults').exists()).toBe(false)
  })
})

describe('Form.vue header slot', () => {
  it('renders a consumer header inside the section, above the two columns', async () => {
    const persistence = makePersistence()
    const wrapper = mount(Form, {
      props: { navigation: makeNavigation(), namespace: FormType.DPIA, validData: makeValidData(), autoStart: true },
      slots: { header: '<h1 class="consumer-title">Mijn assessment</h1>' },
      global: { provide: { [PERSISTENCE_KEY as symbol]: persistence }, stubs },
    })
    await flushPromises()

    const header = wrapper.find('[slot="header"]')
    expect(header.exists()).toBe(true)
    expect(header.find('h1.consumer-title').text()).toBe('Mijn assessment')
  })

  it('leaves the header slot out when the consumer fills nothing', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    expect(wrapper.find('[slot="header"]').exists()).toBe(false)
  })
})

describe('Form.vue reset confirmation dialog', () => {
  it('closes on the modal\'s own close event (Esc / backdrop)', async () => {
    const { wrapper, persistence } = await mountForm({ autoStart: true })

    await menuBarItemByText(wrapper, 'Begin nieuwe DPIA')!.trigger('click')
    await wrapper.vm.$nextTick()

    wrapper.find('nldd-modal-dialog').element.dispatchEvent(new CustomEvent('close'))
    await wrapper.vm.$nextTick()

    expect(persistence.clearSavedState).not.toHaveBeenCalled()
    expect(wrapper.find('nldd-modal-dialog').attributes('supporting-text'))
      .toContain('De opgeslagen DPIA wordt definitief gewist')
  })

  it('opens the reset dialog from the overflow menu as well', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    // Once the toolbar runs out of room the button moves into the overflow
    // menu; that entry has to do the same thing.
    const item = wrapper.findAll('nldd-menu-item[slot="overflow"]')
      .find((i) => i.attributes('text') === 'Begin nieuwe DPIA')!
    item.element.dispatchEvent(new CustomEvent('select', { bubbles: true }))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('nldd-modal-dialog').attributes('text')).toBe('Nieuwe DPIA beginnen?')
  })

  it('drives show() and hide() on the upgraded custom element', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const host = wrapper.find('nldd-modal-dialog').element as HTMLElement & {
      show?: () => void
      hide?: () => void
    }
    host.show = vi.fn()
    host.hide = vi.fn()

    await menuBarItemByText(wrapper, 'Begin nieuwe DPIA')!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(host.show).toHaveBeenCalledTimes(1)

    await buttonByText(wrapper, 'Annuleer')!.trigger('click')
    await wrapper.vm.$nextTick()
    expect(host.hide).toHaveBeenCalledTimes(1)
  })
})

describe('Form.vue read-only role', () => {
  it('disables the completion checkbox, keeps it perceivable and leaves the rest of the page alone', async () => {
    const { wrapper } = await mountForm({ autoStart: true, contentInert: true })
    const checkbox = wrapper.find('nldd-checkbox-field.step-complete')
    expect(checkbox.attributes('disabled')).toBeDefined()
    expect(checkbox.attributes('inert')).toBeUndefined()
    expect(wrapper.find('div[role="form"]').attributes('inert')).toBeUndefined()
  })

  it('leaves the completion checkbox interactive for an editor', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    expect(wrapper.find('nldd-checkbox-field.step-complete').attributes('inert')).toBeUndefined()
  })
})

describe('Form.vue save status', () => {
  function withStatus(status: SaveStatus) {
    const saveStatus = ref<SaveStatus | undefined>(status)
    return { saveStatus, persistence: Object.assign(makePersistence(), { saveStatus }) }
  }

  const statusLine = (wrapper: ReturnType<typeof mount>) => wrapper.findComponent(SaveStatusIndicator)
  const statusText = (wrapper: ReturnType<typeof mount>) => statusLine(wrapper).find('nldd-text p')

  it('shows what the provider reports in the top bar, before the actions, and follows it', async () => {
    const { saveStatus, persistence } = withStatus({ state: 'saved' })
    const { wrapper } = await mountForm({ autoStart: true, persistence })

    const [status, toolbar] = Array.from(wrapper.find('.stub-banner').element.children)
    expect(status.getAttribute('slot')).toBe('utility')
    expect(status.textContent).toBe('Opgeslagen')
    expect(toolbar.tagName).toBe('NLDD-TOOLBAR')
    expect(wrapper.findAllComponents(SaveStatusIndicator)).toHaveLength(1)

    saveStatus.value = { state: 'unsaved' }
    await wrapper.vm.$nextTick()
    expect(statusText(wrapper).text()).toBe('Nog niet opgeslagen')

    saveStatus.value = undefined
    await wrapper.vm.$nextTick()
    expect(statusLine(wrapper).exists()).toBe(false)
  })

  it.each([
    ['the banner', { showBanner: false }],
    ['the navigation header', { showNavHeader: false }],
    ['the file actions', { showFileActions: false }],
  ])('shows it above the step without %s', async (_, props) => {
    const { persistence } = withStatus({ state: 'saved' })
    const { wrapper } = await mountForm({ autoStart: true, persistence, ...props })

    expect(wrapper.findAllComponents(SaveStatusIndicator)).toHaveLength(1)
    expect(wrapper.find('div[role="form"]').text()).toContain('Opgeslagen')
  })

  it('moves it above the step where the contents are folded away', async () => {
    const { persistence } = withStatus({ state: 'saved' })
    const { wrapper } = await mountForm({ autoStart: true, persistence })
    wrapper.find('nldd-sidebar-section').element
      .dispatchEvent(new CustomEvent('collapse-change', { detail: { collapsed: true } }))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.stub-banner').text()).not.toContain('Opgeslagen')

    expect(statusText(wrapper).text()).toBe('Opgeslagen')
    // The line opens the question column and scrolls with it. A spacer of the
    // design system sets it apart from the step, there is no styling of its own.
    const [line, announcement, spacer, step] = Array.from(wrapper.find('div[role="form"]').element.children)
    expect(line.tagName).toBe('NLDD-CONTAINER')
    expect(line.textContent).toBe('Opgeslagen')
    expect(line.getAttribute('class')).toBeNull()
    expect(announcement.getAttribute('role')).toBe('status')
    expect(spacer.tagName).toBe('NLDD-SPACER')
    expect(spacer.getAttribute('size')).toBe('16')
    expect(step.tagName).not.toBe('NLDD-SPACER')
  })

  it('hands the status to a host that shows it in its own header, once the form has started', async () => {
    const { persistence } = withStatus({ state: 'saved' })
    const inHeader: unknown[] = []
    const wrapper = mount(Form, {
      props: { navigation: makeNavigation(), namespace: FormType.DPIA, validData: makeValidData(), showSaveStatus: false },
      slots: { header: ({ saveStatus }: { saveStatus?: SaveStatus }) => { inHeader.push(saveStatus); return [] } },
      global: { provide: { [PERSISTENCE_KEY as symbol]: persistence }, stubs },
    })
    await flushPromises()
    expect(inHeader.at(-1)).toBeUndefined()

    await wrapper.find('.fu-start').trigger('click')
    expect(inHeader.at(-1)).toEqual({ state: 'saved' })
    expect(statusLine(wrapper).exists()).toBe(false)
  })

  it('waits for the form to start: the start page has nothing to save yet', async () => {
    const { persistence } = withStatus({ state: 'saved' })
    const { wrapper } = await mountForm({ persistence })

    expect(wrapper.find('.stub-fileupload').exists()).toBe(true)
    expect(statusLine(wrapper).exists()).toBe(false)

    await wrapper.find('.fu-start').trigger('click')
    expect(statusText(wrapper).text()).toBe('Opgeslagen')
  })

  it('shows nothing for a provider that reports no status', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    expect(statusLine(wrapper).exists()).toBe(false)
    expect(wrapper.find('div[role="form"]').element.firstElementChild?.tagName).not.toBe('NLDD-SPACER')
  })

  it('shows nothing to a role that cannot change the answers, whatever the provider reports', async () => {
    const { persistence } = withStatus({ state: 'saving' })
    const { wrapper } = await mountForm({ autoStart: true, contentInert: true, persistence })

    expect(statusLine(wrapper).exists()).toBe(false)
  })
})

describe('Form.vue heading level', () => {
  const HeadingProbe = {
    name: 'TaskSection',
    setup: () => ({ level: inject(HEADING_LEVEL_KEY) }),
    template: '<div class="heading-probe" :data-level="level" />',
  }

  const mountWithProbe = (headingLevel?: 1 | 2) => {
    const props = { navigation: makeNavigation(), namespace: FormType.DPIA, validData: makeValidData(), autoStart: true }
    return mount(Form, {
      props: headingLevel === undefined ? props : { ...props, headingLevel },
      global: {
        provide: { [PERSISTENCE_KEY as symbol]: makePersistence() },
        stubs: { ...stubs, TaskSection: HeadingProbe },
      },
    })
  }

  it('hands level 1 down by default and the level of the host page when given', async () => {
    const standalone = mountWithProbe()
    await flushPromises()
    expect(standalone.find('.heading-probe').attributes('data-level')).toBe('1')

    const embedded = mountWithProbe(2)
    await flushPromises()
    expect(embedded.find('.heading-probe').attributes('data-level')).toBe('2')
  })

  it('renders the error heading at the level of the host page', async () => {
    const { wrapper } = await mountForm({ validData: null, headingLevel: 2 })

    expect(wrapper.find('[role="alert"] h2').text()).toBe('Foutmelding')
    expect(wrapper.find('h1').exists()).toBe(false)
  })
})

describe('Form.vue focus on the step heading', () => {
  let heading: HTMLElement

  beforeEach(() => {
    heading = document.createElement('h1')
    heading.id = 'current-section-heading'
    heading.tabIndex = -1
    document.body.appendChild(heading)
  })

  afterEach(() => heading.remove())

  it('closes the sheet after a step is chosen in it and then focuses the step', async () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 0 })
    const { wrapper } = await mountForm({ autoStart: true })
    const section = wrapper.find('nldd-sidebar-section').element as HTMLElement & { hide?: () => void }
    section.hide = vi.fn()
    section.dispatchEvent(new CustomEvent('open'))
    await wrapper.vm.$nextTick()

    useTaskStore().currentRootTaskId[FormType.DPIA] = '1'
    await wrapper.vm.$nextTick()
    expect(section.hide).toHaveBeenCalledTimes(1)

    section.dispatchEvent(new CustomEvent('close'))
    await flushPromises()
    expect(document.activeElement).toBe(heading)
    raf.mockRestore()
  })

  it('leaves the sheet and the focus alone on a step change while the sheet is shut', async () => {
    const { wrapper } = await mountForm({ autoStart: true })
    const section = wrapper.find('nldd-sidebar-section').element as HTMLElement & { hide?: () => void }
    section.hide = vi.fn()

    useTaskStore().currentRootTaskId[FormType.DPIA] = '1'
    await wrapper.vm.$nextTick()
    section.dispatchEvent(new CustomEvent('close'))
    await flushPromises()

    expect(section.hide).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(heading)
  })

  it('reports that it started, from the start page and with autoStart', async () => {
    const { wrapper } = await mountForm()
    expect(wrapper.emitted('started')).toBeUndefined()
    await wrapper.find('.fu-start').trigger('click')
    expect(wrapper.emitted('started')).toHaveLength(1)

    const auto = await mountForm({ autoStart: true })
    expect(auto.wrapper.emitted('started')).toHaveLength(1)
  })

  it('names the form region after the heading on the start page and on every step', async () => {
    const { wrapper } = await mountForm()
    expect(wrapper.find('[role="form"]').attributes('aria-labelledby')).toBe('current-section-heading')

    await wrapper.find('.fu-start').trigger('click')
    expect(wrapper.find('[role="form"]').attributes('aria-labelledby')).toBe('current-section-heading')
  })

  it('leaves focus alone on the initial render, also with autoStart', async () => {
    await mountForm({ autoStart: true })

    expect(document.activeElement).toBe(document.body)
  })

  it('moves focus to the step heading after starting the form', async () => {
    const { wrapper } = await mountForm()

    await wrapper.find('.fu-start').trigger('click')
    await flushPromises()

    expect(document.activeElement).toBe(heading)
  })

  it('moves focus to the step heading when the next-step button disappears on the last step', async () => {
    const { wrapper } = await mountForm({ autoStart: true })

    await buttonByText(wrapper, 'Volgende stap')!.trigger('click')
    await flushPromises()

    expect(buttonByText(wrapper, 'Volgende stap')).toBeUndefined()
    expect(document.activeElement).toBe(heading)
  })
})
