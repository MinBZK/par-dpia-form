/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'

const routerPush = vi.fn()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: routerPush }),
}))

const backLinkSet = vi.fn()
vi.mock('../../src/composables/useBackLink', () => ({
  useBackLink: () => ({ set: backLinkSet }),
}))

const {
  FormTypeMock,
  schemaStore,
  taskStore,
  answerStore,
  calculationStore,
  exportToJson,
  exportToMarkdown,
  exportToPdf,
  assessmentsApi,
  conflictState,
  sync,
  persistenceResolve,
  createApiPersistence,
  collaborationStore,
  useFieldCommentIndicators,
  fieldClickHolder,
  buttonFor,
  useCommentAnchors,
  anchorsHolder,
  selectionIn,
  pendingAnchor,
} = vi.hoisted(() => {
  const { reactive, ref } = require('vue')
  const FormTypeMock = { DPIA: 'dpia', PRE_SCAN: 'prescan', IAMA: 'iama' } as const

  const schemaStore = reactive({
    isInitialized: false,
    init: vi.fn(),
    getSchema: vi.fn(),
  })
  const taskStore: any = reactive({
    activeNamespace: FormTypeMock.DPIA,
    currentRootTaskId: { dpia: '0', prescan: '0' } as Record<string, string>,
    isInitialized: { dpia: false, prescan: false } as Record<string, boolean>,
    reset: vi.fn(),
    setActiveNamespace: vi.fn((ns: string) => { taskStore.activeNamespace = ns }),
    init: vi.fn(),
  })
  const answerStore: any = reactive({
    answers: {} as Record<string, unknown>,
    reset: vi.fn(),
    setActiveNamespace: vi.fn(),
  })
  const calculationStore = reactive({ reset: vi.fn() })

  const exportToJson = vi.fn().mockResolvedValue(undefined)
  const exportToMarkdown = vi.fn().mockResolvedValue(undefined)
  const exportToPdf = vi.fn().mockResolvedValue(undefined)

  const assessmentsApi = {
    get: vi.fn(),
    rename: vi.fn(),
    delete: vi.fn(),
  }

  const conflictState: any = reactive({ active: false, fields: [] as unknown[] })
  const sync = {
    knownVersion: ref<number | undefined>(undefined),
    knownUpdatedAt: ref<string | undefined>(undefined),
    handleRemoteChange: vi.fn(),
    applyDeferredChanges: vi.fn(),
    applyDeferredOnNavigate: vi.fn(),
    hasDeferredChanges: vi.fn(),
    saveFailing: ref(false),
    hasUnsavedChanges: ref(false),
    retrySaveNow: vi.fn().mockResolvedValue(undefined),
  }
  const persistenceResolve = vi.fn()
  conflictState.resolve = persistenceResolve
  const createApiPersistence = vi.fn(() => ({
    conflictState,
    sync,
    saveAppState: vi.fn(),
    loadAppState: vi.fn(),
    applyAppState: vi.fn(),
    clearSavedState: vi.fn(),
    setupWatchers: vi.fn(),
    flushSave: vi.fn(),
    restoreUiState: vi.fn(),
    snapshotBaseline: vi.fn(),
  }))

  const collaborationStore: any = reactive({
    assessmentVersion: null as number | null,
    assessmentUpdatedAt: null as string | null,
    lastModifiedBySelf: true,
    syncFailing: false,
    commentActionError: null as { message: string; retryable: boolean } | null,
    unresolvedCountByField: new Map<string, number>(),
    totalUnresolvedCount: 0,
    load: vi.fn().mockResolvedValue(undefined),
    startPolling: vi.fn(),
    reset: vi.fn(),
    retryCommentAction: vi.fn().mockResolvedValue(undefined),
  })

  const fieldClickHolder: {
    fn: ((fieldId: string, button: HTMLElement) => void) | null
    canComment: { value: boolean } | null
  } = { fn: null, canComment: null }
  const buttonFor = vi.fn()
  const useFieldCommentIndicators = vi.fn((
    _ref: unknown,
    onFieldClick: (id: string, button: HTMLElement) => void,
    canComment: { value: boolean },
  ) => {
    fieldClickHolder.fn = onFieldClick
    fieldClickHolder.canComment = canComment
    return { scanAndInject: vi.fn(), buttonFor }
  })

  const anchorsHolder: { onAnnotationClick: ((fieldId: string) => void) | null } = {
    onAnnotationClick: null,
  }
  const selectionIn = vi.fn()
  const pendingAnchor = ref(null)
  const useCommentAnchors = vi.fn((_ref: unknown, onAnnotationClick: (id: string) => void) => {
    anchorsHolder.onAnnotationClick = onAnnotationClick
    return { selectionIn }
  })

  return {
    FormTypeMock,
    schemaStore,
    taskStore,
    answerStore,
    calculationStore,
    exportToJson,
    exportToMarkdown,
    exportToPdf,
    assessmentsApi,
    conflictState,
    sync,
    persistenceResolve,
    createApiPersistence,
    collaborationStore,
    useFieldCommentIndicators,
    fieldClickHolder,
    buttonFor,
    useCommentAnchors,
    anchorsHolder,
    selectionIn,
    pendingAnchor,
  }
})

const { sanitizeAnswers } = vi.hoisted(() => ({
  sanitizeAnswers: vi.fn((answers: Record<string, unknown>) => ({
    answers,
    dropped: [] as string[],
    invalidImages: [] as string[],
  })),
}))

// Drives the header slot props the real Form passes down.
const formStubState = { tocCollapsed: false, toggleToc: vi.fn() }

vi.mock('@overheid-assessment/core', () => ({
  Form: {
    name: 'Form',
    props: ['navigation', 'namespace', 'validData', 'showBanner', 'showNavHeader', 'showFileActions', 'autoStart', 'commentedRootTaskIds'],
    // The editor puts its title bar in Form's header slot, where the section
    // lines it up with the two columns; render it so it stays assertable. The
    // real Form hands down the folded-away state of the table of contents and
    // the toggle for it, so the stub does too — tocCollapsed is driven from the
    // test via formStubState.
    data: () => ({ formStubState }),
    template: '<div class="form-stub" :data-namespace="namespace">'
      + '<slot name="header" :tocCollapsed="formStubState.tocCollapsed" :toggleToc="formStubState.toggleToc" />'
      + '</div>',
  },
  FormType: FormTypeMock,
  useSchemaStore: () => schemaStore,
  useTaskStore: () => taskStore,
  useAnswerStore: () => answerStore,
  useCalculationStore: () => calculationStore,
  exportToJson,
  exportToMarkdown,
  exportToPdf,
  PERSISTENCE_KEY: Symbol('persistence'),
  sanitizeAnswers,
  // The real one strips the definition panels a term carries.
  getPlainTextWithoutDefinitions: (html: string) => {
    const el = document.createElement('div')
    el.innerHTML = html
    el.querySelectorAll('span.aiv-definition-text').forEach((n) => n.remove())
    return el.textContent ?? ''
  },
}))

vi.mock('../../src/api', () => ({
  assessments: assessmentsApi,
}))

vi.mock('../../src/ApiPersistence', () => ({
  createApiPersistence,
}))

vi.mock('../../src/stores/collaboration', () => ({
  useCollaborationStore: () => collaborationStore,
}))

vi.mock('../../src/composables/useFieldCommentIndicators', () => ({
  useFieldCommentIndicators,
}))

vi.mock('../../src/composables/useCommentAnchors', () => ({
  useCommentAnchors,
  pendingAnchor,
}))

// Mock the dynamically-imported schemas so the import resolves deterministically; the real JSON resolves out-of-band and leaks schemaStore.init() calls across tests.
vi.mock('../../../../sources/generated/DPIA.json', () => ({
  default: { name: 'DPIA', urn: 'urn:nl:dpia', version: '3.0', tasks: [{ id: '0' }] },
}))
vi.mock('../../../../sources/generated/PreScanDPIA.json', () => ({
  default: { name: 'PreScanDPIA', urn: 'urn:nl:prescan', version: '1.0', tasks: [{ id: '0' }] },
}))

import AssessmentEditor from '../../src/views/AssessmentEditor.vue'

const stubs = {
  ConflictResolutionDialog: {
    name: 'ConflictResolutionDialog',
    props: ['active', 'fields'],
    emits: ['resolve'],
    template: '<div class="conflict-stub" :data-active="active" @click="$emit(\'resolve\', new Map())" />',
  },
  CommentBadge: {
    name: 'CommentBadge',
    props: ['open'],
    emits: ['toggle'],
    template: '<button class="comment-badge-stub" @click="$emit(\'toggle\')" />',
  },
  CommentPanel: {
    name: 'CommentPanel',
    props: { role: null, activeFieldId: null, formContainerRef: null, embedded: Boolean },
    emits: ['close', 'deactivate-field'],
    // Rendered twice: in the sheet, and with `embedded` in the card at a question.
    template: '<aside class="comment-panel-stub" :data-role="role" :data-field="activeFieldId" :data-embedded="embedded || undefined" />',
  },
}

function makeAssessment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    projectId: 'p1',
    assessmentType: 'dpia',
    name: 'Mijn assessment',
    currentVersion: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    role: 'owner',
    ...overrides,
  }
}

async function mountEditor(props: { assessmentId?: string } = {}) {
  const wrapper = mount(AssessmentEditor, {
    props: { assessmentId: props.assessmentId ?? 'a1' },
    global: { stubs },
  })
  // Wait deterministically until loading clears: a fixed cycle count is flaky because the dynamic schema import can resolve late and leak init() into the next test.
  await vi.waitFor(
    () => {
      if (wrapper.text().includes('Assessment laden...')) {
        throw new Error('still loading')
      }
    },
    { timeout: 5000, interval: 10 },
  )
  await flushPromises()
  await nextTick()
  return wrapper
}

beforeEach(async () => {
  // Drain any pending async onMounted (dynamic schema imports -> schemaStore.init)
  // from a prior test before resetting mocks, so a late init call can't leak into
  // this test and inflate the call count. The real dynamic schema imports settle on
  // a macrotask tick that flushPromises (microtasks only) can't drain, so await the
  // same module singletons first — under load this is what a prior test's late
  // init() is waiting on.
  await Promise.all([
    import('../../../../sources/generated/PreScanDPIA.json'),
    import('../../../../sources/generated/DPIA.json'),
    import('../../../../sources/generated/IAMA.json'),
  ]).catch(() => {})
  await flushPromises()
  vi.clearAllMocks()
  routerPush.mockReset()
  fieldClickHolder.fn = null
  anchorsHolder.onAnnotationClick = null
  buttonFor.mockReset()
  selectionIn.mockReset()
  pendingAnchor.value = null

  schemaStore.isInitialized = false
  schemaStore.getSchema.mockReset()
  taskStore.activeNamespace = FormTypeMock.DPIA
  taskStore.currentRootTaskId = { dpia: '0', prescan: '0' }
  taskStore.isInitialized = { dpia: false, prescan: false }
  answerStore.answers = {}
  conflictState.active = false
  conflictState.fields = []
  conflictState.resolve = persistenceResolve
  sync.knownVersion.value = undefined
  sync.knownUpdatedAt.value = undefined
  sync.handleRemoteChange.mockReset()
  sync.applyDeferredChanges.mockReset()
  sync.applyDeferredOnNavigate.mockReset()
  sync.hasDeferredChanges.mockReset()
  sync.saveFailing.value = false
  sync.hasUnsavedChanges.value = false
  sync.retrySaveNow.mockReset()
  sync.retrySaveNow.mockResolvedValue(undefined)
  collaborationStore.syncFailing = false
  collaborationStore.commentActionError = null
  collaborationStore.retryCommentAction.mockClear()
  collaborationStore.assessmentVersion = null
  collaborationStore.assessmentUpdatedAt = null
  collaborationStore.lastModifiedBySelf = true
  collaborationStore.unresolvedCountByField = new Map()
  collaborationStore.load.mockResolvedValue(undefined)

  assessmentsApi.get.mockResolvedValue(makeAssessment())
  assessmentsApi.rename.mockResolvedValue(makeAssessment({ name: 'DPIA: Nieuw' }))
  assessmentsApi.delete.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  // The comment sheet and the comment card are teleported to the body, so an
  // unmounted editor can still leave its nodes behind for the next test to find.
  document.body.innerHTML = ''
})

describe('AssessmentEditor — loading and error states', () => {
  it('shows the loading message before the assessment resolves', async () => {
    let resolveGet!: (v: unknown) => void
    assessmentsApi.get.mockReturnValueOnce(new Promise((r) => { resolveGet = r }))
    const wrapper = mount(AssessmentEditor, {
      props: { assessmentId: 'a1' },
      global: { stubs },
    })
    expect(wrapper.text()).toContain('Assessment laden...')
    resolveGet(makeAssessment())
    await flushPromises()
    wrapper.unmount()
  })

  it('renders the error alert and navigates back to the project when get() rejects', async () => {
    assessmentsApi.get.mockRejectedValueOnce(new Error('Kapot'))
    const wrapper = await mountEditor()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Foutmelding')
    expect(wrapper.text()).toContain('Kapot')

    const backBtn = wrapper.find('[role="alert"] nldd-button')
    expect(backBtn.attributes('text')).toBe('Terug naar project')
    await backBtn.trigger('click')
    expect(routerPush).toHaveBeenCalledWith('/projecten')
    wrapper.unmount()
  })

  it('error back button navigates to the project when assessment is set', async () => {
    schemaStore.isInitialized = true
    collaborationStore.load.mockRejectedValueOnce(new Error('Sync stuk'))
    const wrapper = await mountEditor()
    expect(wrapper.text()).toContain('Sync stuk')
    await wrapper.find('[role="alert"] nldd-button').trigger('click')
    expect(routerPush).toHaveBeenCalledWith('/project/p1')
    wrapper.unmount()
  })
})

describe('AssessmentEditor — onMounted initialization', () => {
  it('initializes the schema store when not yet initialized', async () => {
    schemaStore.isInitialized = false
    const wrapper = await mountEditor()
    expect(schemaStore.init).toHaveBeenCalledTimes(1)
    expect(taskStore.reset).toHaveBeenCalled()
    expect(answerStore.reset).toHaveBeenCalled()
    expect(calculationStore.reset).toHaveBeenCalled()
    expect(collaborationStore.startPolling).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('skips schema init when already initialized', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(schemaStore.init).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('declares the back link to the project once the assessment loads', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(backLinkSet).toHaveBeenCalledWith({ text: 'Project', to: '/project/p1' })
    wrapper.unmount()
  })

  it('does not declare a back link when loading the assessment fails', async () => {
    assessmentsApi.get.mockRejectedValueOnce(new Error('Kapot'))
    const wrapper = await mountEditor()
    expect(backLinkSet).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('initializes the pre-scan task structure from _prescanAnswers (DPIA)', async () => {
    schemaStore.isInitialized = true
    schemaStore.getSchema.mockReturnValue({ tasks: [{ id: 'p' }] })
    taskStore.isInitialized = { dpia: false, prescan: false }
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({
      assessmentType: 'dpia',
      state: { _prescanAnswers: { '1.1': { value: 'x' } } },
    }))
    const wrapper = await mountEditor()
    expect(schemaStore.getSchema).toHaveBeenCalledWith(FormTypeMock.PRE_SCAN)
    expect(taskStore.init).toHaveBeenCalledWith([{ id: 'p' }])
    expect(answerStore.answers[FormTypeMock.PRE_SCAN]).toEqual({ '1.1': { value: 'x' } })
    wrapper.unmount()
  })

  it('sanitizes _prescanAnswers before they reach the store', async () => {
    schemaStore.isInitialized = true
    schemaStore.getSchema.mockReturnValue({ tasks: [{ id: 'p' }] })
    taskStore.isInitialized = { dpia: false, prescan: false }
    sanitizeAnswers.mockReturnValueOnce({
      answers: { '1.1': { value: 'x' } },
      dropped: ['__proto__'],
      invalidImages: [],
    })
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({
      assessmentType: 'dpia',
      state: { _prescanAnswers: { '1.1': { value: 'x' }, gesmokkeld: { value: 'nee' } } },
    }))
    const wrapper = await mountEditor()

    expect(sanitizeAnswers).toHaveBeenCalledWith({
      '1.1': { value: 'x' },
      gesmokkeld: { value: 'nee' },
    })
    expect(answerStore.answers[FormTypeMock.PRE_SCAN]).toEqual({ '1.1': { value: 'x' } })
    wrapper.unmount()
  })

  it('falls back to answers.prescan when _prescanAnswers is absent', async () => {
    schemaStore.isInitialized = true
    schemaStore.getSchema.mockReturnValue({ tasks: [{ id: 'q' }] })
    taskStore.isInitialized = { dpia: false, prescan: false }
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({
      assessmentType: 'dpia',
      state: { answers: { prescan: { '2.1': { value: 'y' } } } },
    }))
    const wrapper = await mountEditor()
    expect(taskStore.init).toHaveBeenCalledWith([{ id: 'q' }])
    expect(answerStore.answers[FormTypeMock.PRE_SCAN]).toEqual({ '2.1': { value: 'y' } })
    wrapper.unmount()
  })

  it('does not init pre-scan when the embedded answers object is empty', async () => {
    schemaStore.isInitialized = true
    schemaStore.getSchema.mockReturnValue({ tasks: [{ id: 'r' }] })
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({
      assessmentType: 'dpia',
      state: { _prescanAnswers: {} },
    }))
    const wrapper = await mountEditor()
    expect(taskStore.init).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not init pre-scan when the pre-scan schema is missing', async () => {
    schemaStore.isInitialized = true
    schemaStore.getSchema.mockReturnValue(undefined)
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({
      assessmentType: 'dpia',
      state: { _prescanAnswers: { '1.1': { value: 'x' } } },
    }))
    const wrapper = await mountEditor()
    expect(taskStore.init).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not init pre-scan when the pre-scan task store is already initialized', async () => {
    schemaStore.isInitialized = true
    schemaStore.getSchema.mockReturnValue({ tasks: [{ id: 's' }] })
    taskStore.isInitialized = { dpia: false, prescan: true }
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({
      assessmentType: 'dpia',
      state: { _prescanAnswers: { '1.1': { value: 'x' } } },
    }))
    const wrapper = await mountEditor()
    expect(taskStore.init).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('skips pre-scan handling entirely for a prescan assessment', async () => {
    schemaStore.isInitialized = true
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({
      assessmentType: 'prescan',
      state: { _prescanAnswers: { '1.1': { value: 'x' } } },
    }))
    const wrapper = await mountEditor()
    expect(taskStore.init).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Pre-scan DPIA')
    wrapper.unmount()
  })

  it('labels an IAMA assessment as "IAMA" and uses the iama namespace', async () => {
    schemaStore.isInitialized = true
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'iama' }))
    const wrapper = await mountEditor()
    expect(wrapper.text()).toContain('IAMA')
    expect(wrapper.find('.form-stub').attributes('data-namespace')).toBe('iama')
    wrapper.unmount()
  })

  it('defaults an unknown assessment type to DPIA', async () => {
    schemaStore.isInitialized = true
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'onbekend' }))
    const wrapper = await mountEditor()
    expect(wrapper.find('.form-stub').attributes('data-namespace')).toBe('dpia')
    wrapper.unmount()
  })

  it('does not init pre-scan when DPIA has no state', async () => {
    schemaStore.isInitialized = true
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'dpia', state: undefined }))
    const wrapper = await mountEditor()
    expect(taskStore.init).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('resets the collaboration store on unmount', async () => {
    const wrapper = await mountEditor()
    wrapper.unmount()
    expect(collaborationStore.reset).toHaveBeenCalled()
  })
})

describe('AssessmentEditor — display name and type label', () => {
  it('prefixes the type label when the name has no prefix', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'dpia', name: 'Project X' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('h1.form-name').text()).toBe('DPIA: Project X')
    wrapper.unmount()
  })

  it('shows the name as-is when it already starts with the label', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'dpia', name: 'DPIA: Bestaand' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('h1.form-name').text()).toBe('DPIA: Bestaand')
    wrapper.unmount()
  })

  it('uses the Pre-scan DPIA label for prescan assessments', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'prescan', name: 'Iets' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('h1.form-name').text()).toBe('Pre-scan DPIA: Iets')
    wrapper.unmount()
  })
})

describe('AssessmentEditor — role-based access', () => {
  it('renders the editable heading with button role for an owner', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const h1 = wrapper.find('h1.form-name')
    expect(h1.classes()).toContain('form-name--editable')
    expect(h1.attributes('role')).toBe('button')
    expect(h1.attributes('aria-label')).toBe('Klik om naam te bewerken')
    expect(wrapper.find('.assessment-editor__form').attributes('inert')).toBeUndefined()
    wrapper.unmount()
  })

  it('marks the form readonly and shows the viewer banner for a viewer', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'viewer' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('.assessment-editor__form').classes()).toContain('form-readonly')
    const banner = wrapper.find('nldd-banner')
    expect(banner.attributes('text')).toBe('Je hebt alleen leesrechten op deze assessment.')
    expect(banner.attributes('variant')).toBe('accent')
    const h1 = wrapper.find('h1.form-name')
    expect(h1.classes()).not.toContain('form-name--editable')
    expect(h1.attributes('role')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows the commenter banner for a commenter', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'commenter' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('nldd-banner').attributes('text'))
      .toBe('Je kunt opmerkingen plaatsen maar niet het formulier bewerken.')
    wrapper.unmount()
  })

  it('shows no role banner for an owner', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('nldd-banner').exists()).toBe(false)
    wrapper.unmount()
  })

  it('passes a viewer role default to CommentPanel when role is missing', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: undefined }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    expect(document.querySelector('.comment-panel-stub')?.getAttribute('data-role')).toBe('viewer')
    wrapper.unmount()
  })

  it.each([
    ['commenter', true],
    ['editor', true],
    ['owner', true],
    ['viewer', false],
  ])('canComment is %s → %s', async (role, expected) => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(fieldClickHolder.canComment!.value).toBe(expected)
    wrapper.unmount()
  })
})

describe('AssessmentEditor — comment panel', () => {
  // The panel lives in a sheet teleported to the body, so it is not inside the
  // wrapper's tree; these read the document instead.
  function panelStub() {
    return document.querySelector('nldd-sheet .comment-panel-stub')
  }

  function sheetEl() {
    return document.querySelector('nldd-sheet') as (HTMLElement & {
      show?: () => void
      hide?: () => void
    }) | null
  }

  it('toggles the comment panel open and closed via the badge', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(panelStub()).toBeNull()

    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    expect(panelStub()).not.toBeNull()

    // A right-hand side panel with the overview of the whole form; reading a
    // comment beside its answer is what the card at the question is for.
    const sheet = sheetEl()!
    expect(sheet.getAttribute('placement')).toBe('right')
    expect(sheet.hasAttribute('modeless')).toBe(false)
    expect(sheet.getAttribute('accessible-label')).toBe('Opmerkingen')
    expect(panelStub()!.hasAttribute('data-embedded')).toBe(false)
    expect(panelStub()!.hasAttribute('data-field')).toBe(false)

    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    expect(panelStub()).toBeNull()
    wrapper.unmount()
  })

  // nldd-sidebar-section folds the contents into a sheet and leaves the trigger
  // to us; this app hides the banner, so there is no toolbar to put it in and it
  // goes next to the comment badge instead.
  it('offers a way back to the folded-away table of contents', async () => {
    schemaStore.isInitialized = true
    formStubState.tocCollapsed = false
    let wrapper = await mountEditor()
    expect(wrapper.findAll('nldd-button').some((b) => b.attributes('text') === 'Stappen'))
      .toBe(false)
    wrapper.unmount()

    formStubState.tocCollapsed = true
    wrapper = await mountEditor()
    const button = wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Stappen')!
    expect(button).toBeDefined()
    expect(button.attributes('start-icon')).toBe('bullet-list')
    expect(button.attributes('aria-haspopup')).toBe('dialog')

    await button.trigger('click')
    expect(formStubState.toggleToc).toHaveBeenCalled()

    formStubState.tocCollapsed = false
    wrapper.unmount()
  })

  // Mirrored onto the element rather than mounted and unmounted, so the sheet
  // keeps its slide-in.
  it('drives show() and hide() on the upgraded sheet', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    const sheet = sheetEl()!
    sheet.show = vi.fn()
    sheet.hide = vi.fn()

    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    await nextTick()
    expect(sheet.show).toHaveBeenCalledTimes(1)

    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    expect(sheet.hide).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  // The browser routes Escape to the sheet only while focus is inside it, so
  // the editor listens on the document as well.
  it('closes on Escape from anywhere on the page', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    expect(panelStub()).not.toBeNull()

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(panelStub()).toBeNull()
    wrapper.unmount()
  })

  it('leaves Escape to whatever is cancelling an edit', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()

    // What @keydown.escape.stop does inside the panel: the event never reaches
    // the document, so the panel stays open.
    const held = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    document.addEventListener('keydown', (e) => e.stopImmediatePropagation(), { once: true, capture: true })
    document.dispatchEvent(held)
    await nextTick()
    expect(panelStub()).not.toBeNull()

    // Another key is not ours either.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    await nextTick()
    expect(panelStub()).not.toBeNull()
    wrapper.unmount()
  })

  it('ignores Escape while the panel is closed', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    expect(() => document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )).not.toThrow()
    expect(panelStub()).toBeNull()
    wrapper.unmount()
  })

  it('survives a sheet that has not been upgraded yet', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    // jsdom upgrades no custom elements, so neither method exists; the optional
    // calls have to swallow that rather than throw.
    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    await nextTick()
    expect(panelStub()).not.toBeNull()
    wrapper.unmount()
  })

  // The sheet closes itself on Esc and on a click outside; routing that back
  // through the state keeps the button in step.
  it('closes the panel when the sheet closes itself', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    expect(panelStub()).not.toBeNull()

    sheetEl()!.dispatchEvent(new CustomEvent('close'))
    await nextTick()
    expect(panelStub()).toBeNull()
    wrapper.unmount()
  })

  it('keeps the sheet open when its panel emits deactivate-field', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()

    await wrapper.findComponent({ name: 'CommentPanel' }).vm.$emit('deactivate-field')
    await nextTick()

    expect(panelStub()).not.toBeNull()
    expect(panelStub()!.hasAttribute('data-field')).toBe(false)
    wrapper.unmount()
  })

  it('closes the panel and clears the field when CommentPanel emits close', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    await wrapper.findComponent({ name: 'CommentPanel' }).vm.$emit('close')
    await nextTick()
    expect(document.querySelector('.comment-panel-stub')).toBeNull()
    wrapper.unmount()
  })
})

// The comments of one question open as a card at that question; the sheet
// stays the overview.
describe('AssessmentEditor — comment card at a question', () => {
  type CardElement = HTMLElement & {
    show?: () => void
    hide?: () => void
    anchorElement?: HTMLElement | null
  }

  beforeEach(() => {
    // jsdom lacks CSS.escape; the editor uses it to find the question of a field.
    ;(globalThis as unknown as { CSS: { escape: (s: string) => string } }).CSS = {
      escape: (s: string) => s,
    }
  })

  afterEach(() => {
    delete (globalThis as unknown as { CSS?: unknown }).CSS
  })

  function cardEl() {
    return document.querySelector('nldd-popover.comment-card') as CardElement | null
  }

  function cardPanel() {
    return document.querySelector('nldd-popover.comment-card .comment-panel-stub')
  }

  function sheetPanel() {
    return document.querySelector('nldd-sheet .comment-panel-stub')
  }

  function nextFrame(): Promise<void> {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()))
  }

  // A question in the form, the way FormField labels it.
  function addQuestion(wrapper: Awaited<ReturnType<typeof mountEditor>>, fieldId: string, html: string) {
    const label = document.createElement('label')
    label.id = `label-dpia-${fieldId}`
    label.innerHTML = html
    wrapper.get('.assessment-editor__form').element.appendChild(label)
  }

  async function mountWithCard(role = 'owner') {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const card = cardEl()!
    card.show = vi.fn()
    card.hide = vi.fn()
    return { wrapper, card }
  }

  async function openCard(fieldId: string, button = document.createElement('nldd-button')) {
    fieldClickHolder.fn!(fieldId, button)
    await nextTick()
    await nextTick()
    return button
  }

  it('renders an empty card, teleported to the body, until a question is opened', async () => {
    const { wrapper, card } = await mountWithCard()

    expect(card.parentElement).toBe(document.body)
    expect(card.getAttribute('placement')).toBe('bottom-end')
    expect(card.getAttribute('accessible-label')).toBe('Opmerkingen')
    expect(card.anchorElement).toBeNull()
    expect(cardPanel()).toBeNull()
    wrapper.unmount()
  })

  it('opens the card at the button of the question, not the sheet', async () => {
    const { wrapper, card } = await mountWithCard()

    const button = await openCard('2.1')

    const panel = cardPanel()!
    expect(panel.getAttribute('data-field')).toBe('2.1')
    expect(panel.hasAttribute('data-embedded')).toBe(true)
    expect(panel.getAttribute('data-role')).toBe('owner')
    // anchorElement, not an `anchor` id: that would turn the button into a toggle.
    expect(card.anchorElement).toBe(button)
    expect(card.hasAttribute('anchor')).toBe(false)
    expect(card.show).toHaveBeenCalledTimes(1)

    expect(sheetPanel()).toBeNull()
    expect(wrapper.findComponent({ name: 'CommentBadge' }).props('open')).toBe(false)
    wrapper.unmount()
  })

  it('passes a viewer role default to the card when role is missing', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: undefined }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    await openCard('2.1')

    expect(cardPanel()!.getAttribute('data-role')).toBe('viewer')
    wrapper.unmount()
  })

  it('names the question in the label of the card', async () => {
    const { wrapper, card } = await mountWithCard()
    addQuestion(wrapper, '2.1',
      'Wat is  het\n <span>doel<span class="aiv-definition-text">uitleg van het begrip</span></span>?')
    addQuestion(wrapper, '12.1', 'Een andere vraag')

    await openCard('2.1')

    expect(card.getAttribute('accessible-label')).toBe('Opmerkingen bij: Wat is het doel?')
    wrapper.unmount()
  })

  it('falls back to a plain label for a question that is not in the form', async () => {
    const { wrapper, card } = await mountWithCard()
    addQuestion(wrapper, '2.1', 'Wat is het doel?')

    await openCard('2.1')
    await openCard('9.9')

    expect(card.getAttribute('accessible-label')).toBe('Opmerkingen')
    wrapper.unmount()
  })

  it('moves the card when another question is opened', async () => {
    const { wrapper, card } = await mountWithCard()

    await openCard('2.1')
    expect(card.hide).toHaveBeenCalledTimes(1)
    const second = await openCard('3.3')

    expect(card.hide).toHaveBeenCalledTimes(2)
    expect(card.show).toHaveBeenCalledTimes(2)
    expect(card.anchorElement).toBe(second)
    expect(cardPanel()!.getAttribute('data-field')).toBe('3.3')
    wrapper.unmount()
  })

  it('carries the text selected in the answer to the new comment', async () => {
    const { wrapper } = await mountWithCard()
    const selection = { start: 4, end: 17, quote: 'bewaartermijn' }
    selectionIn.mockReturnValue(selection)

    await openCard('2.1')

    expect(selectionIn).toHaveBeenCalledWith('2.1')
    expect(pendingAnchor.value).toEqual({ fieldId: '2.1', anchor: selection })
    wrapper.unmount()
  })

  it('drops an earlier selection when nothing is selected this time', async () => {
    const { wrapper } = await mountWithCard()
    pendingAnchor.value = { fieldId: '1.1', anchor: { start: 0, end: 3, quote: 'oud' } } as never
    selectionIn.mockReturnValue(null)

    await openCard('2.1')

    expect(pendingAnchor.value).toBeNull()
    wrapper.unmount()
  })

  it('reads no selection for a viewer, who cannot comment', async () => {
    const { wrapper } = await mountWithCard('viewer')
    selectionIn.mockReturnValue({ start: 4, end: 17, quote: 'bewaartermijn' })

    await openCard('2.1')

    expect(selectionIn).not.toHaveBeenCalled()
    expect(pendingAnchor.value).toBeNull()
    expect(cardPanel()!.getAttribute('data-role')).toBe('viewer')
    wrapper.unmount()
  })

  it('survives a popover that has not been upgraded yet', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    // jsdom upgrades no custom elements, so neither method exists.
    await openCard('2.1')
    expect(cardPanel()).not.toBeNull()

    await wrapper.findComponent({ name: 'CommentPanel' }).vm.$emit('close')
    expect(cardPanel()).not.toBeNull()
    wrapper.unmount()
  })

  it.each(['deactivate-field', 'close'])('hides the card when its panel emits %s', async (event) => {
    const { wrapper, card } = await mountWithCard()
    await openCard('3.3')
    expect(card.hide).toHaveBeenCalledTimes(1)

    await wrapper.findComponent({ name: 'CommentPanel' }).vm.$emit(event)
    await nextTick()

    expect(card.hide).toHaveBeenCalledTimes(2)
    // The popover reports back with `close`; only that clears the field.
    expect(cardPanel()!.getAttribute('data-field')).toBe('3.3')
    wrapper.unmount()
  })

  it('clears the field and the pending selection when the popover closes', async () => {
    const { wrapper, card } = await mountWithCard()
    selectionIn.mockReturnValue({ start: 4, end: 17, quote: 'bewaartermijn' })
    await openCard('3.3')
    expect(cardPanel()).not.toBeNull()
    expect(pendingAnchor.value).not.toBeNull()

    card.dispatchEvent(new CustomEvent('close'))
    await nextTick()

    expect(cardPanel()).toBeNull()
    expect(pendingAnchor.value).toBeNull()
    wrapper.unmount()
  })

  it('keeps the sheet open beside the card, each with its own panel', async () => {
    const { wrapper, card } = await mountWithCard()
    await wrapper.find('.comment-badge-stub').trigger('click')
    await nextTick()
    await openCard('3.3')

    expect(document.querySelectorAll('.comment-panel-stub')).toHaveLength(2)
    expect(sheetPanel()!.hasAttribute('data-embedded')).toBe(false)
    expect(sheetPanel()!.hasAttribute('data-field')).toBe(false)
    expect(cardPanel()!.getAttribute('data-field')).toBe('3.3')

    card.dispatchEvent(new CustomEvent('close'))
    await nextTick()
    expect(cardPanel()).toBeNull()
    expect(sheetPanel()).not.toBeNull()
    wrapper.unmount()
  })

  it('puts the cursor in the new-comment field once the card is open', async () => {
    const { wrapper, card } = await mountWithCard()
    await openCard('2.1')
    // What the real panel renders for someone who may comment.
    const form = document.createElement('div')
    form.className = 'comment-inline-form'
    const field = document.createElement('nldd-multi-line-text-field')
    field.focus = vi.fn()
    form.appendChild(field)
    card.appendChild(form)

    card.dispatchEvent(new CustomEvent('open'))
    // A frame later: an editor that was just clicked out of takes focus back first.
    expect(field.focus).not.toHaveBeenCalled()
    await nextFrame()

    expect(field.focus).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('leaves focus alone when the card has no new-comment field', async () => {
    const { wrapper, card } = await mountWithCard('viewer')
    await openCard('2.1')

    card.dispatchEvent(new CustomEvent('open'))
    await nextFrame()

    expect(cardPanel()).not.toBeNull()
    wrapper.unmount()
  })

  it('opens the same card from a click on a mark in the text', async () => {
    const { wrapper, card } = await mountWithCard()
    const button = document.createElement('nldd-button')
    buttonFor.mockReturnValue(button)

    anchorsHolder.onAnnotationClick!('2.1')
    await nextTick()
    await nextTick()

    expect(buttonFor).toHaveBeenCalledWith('2.1')
    expect(card.anchorElement).toBe(button)
    expect(cardPanel()!.getAttribute('data-field')).toBe('2.1')
    expect(card.show).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('ignores a click on a mark in a field that has no button', async () => {
    const { wrapper, card } = await mountWithCard()
    buttonFor.mockReturnValue(undefined)

    anchorsHolder.onAnnotationClick!('2.1')
    await nextTick()
    await nextTick()

    expect(cardPanel()).toBeNull()
    expect(card.show).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('AssessmentEditor — inline name editing', () => {
  function nameField(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
    return wrapper.find('nldd-text-field.form-name-input')
  }

  function setNameFieldValue(wrapper: Awaited<ReturnType<typeof mountEditor>>, value: string) {
    nameField(wrapper).element.dispatchEvent(new CustomEvent('input', { detail: { value } }))
  }

  it('enters edit mode on owner heading click and shows the current custom part', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    const input = nameField(wrapper)
    expect(input.exists()).toBe(true)
    expect(input.attributes('value')).toBe('Oud')
    expect(input.attributes('accessible-label')).toBe('Naam')
    wrapper.unmount()
  })

  it('uses the full name as the edit value when there is no type prefix', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'Zonder prefix' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('keydown.enter')
    await nextTick()
    expect(nameField(wrapper).attributes('value')).toBe('Zonder prefix')
    wrapper.unmount()
  })

  it('pre-selects the name via the shadow input when the element is upgraded', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    // Enter and leave edit mode once so the exposed ref exists, then stub a
    // shadow root on the vm ref before re-entering (jsdom never upgrades the
    // element, so this is the only way to reach the select() call).
    const select = vi.fn()
    const fakeHost = {
      focus: vi.fn(),
      shadowRoot: { querySelector: vi.fn(() => ({ select })) },
    }
    const vm = wrapper.vm as unknown as { nameInput: unknown; startEditName: () => Promise<void> }
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    vm.nameInput = fakeHost
    await vm.startEditName()
    expect(fakeHost.focus).toHaveBeenCalled()
    expect(fakeHost.shadowRoot.querySelector).toHaveBeenCalledWith('input')
    expect(select).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does not enter edit mode for a viewer', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'viewer' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    expect(nameField(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('cancels editing without saving via Escape', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    await nameField(wrapper).trigger('keydown.escape')
    await nextTick()
    expect(nameField(wrapper).exists()).toBe(false)
    expect(assessmentsApi.rename).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('cancels editing via the Annuleer button', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    const cancelBtn = wrapper
      .findAll('.form-name-edit nldd-button')
      .find((b) => b.attributes('text') === 'Annuleer')!
    await cancelBtn.trigger('click')
    await nextTick()
    expect(nameField(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('saves a new name with a custom part (value from event.detail)', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    assessmentsApi.rename.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Nieuw' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    setNameFieldValue(wrapper, 'Nieuw')
    await nextTick()
    await nameField(wrapper).trigger('keydown.enter')
    await flushPromises()
    expect(assessmentsApi.rename).toHaveBeenCalledWith('a1', 'DPIA: Nieuw')
    expect(wrapper.find('h1.form-name').text()).toBe('DPIA: Nieuw')
    wrapper.unmount()
  })

  it('falls back to target.value when the input event carries no detail', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    assessmentsApi.rename.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Fallback' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    const host = nameField(wrapper).element as HTMLElement & { value?: string }
    host.value = 'Fallback'
    host.dispatchEvent(new Event('input'))
    await nextTick()
    await nameField(wrapper).trigger('keydown.enter')
    await flushPromises()
    expect(assessmentsApi.rename).toHaveBeenCalledWith('a1', 'DPIA: Fallback')
    wrapper.unmount()
  })

  it('saves the label only when the custom part is blank', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    assessmentsApi.rename.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    setNameFieldValue(wrapper, '   ')
    await nextTick()
    const saveBtn = wrapper
      .findAll('.form-name-edit nldd-button')
      .find((b) => b.attributes('text') === 'Opslaan')!
    await saveBtn.trigger('click')
    await flushPromises()
    expect(assessmentsApi.rename).toHaveBeenCalledWith('a1', 'DPIA')
    wrapper.unmount()
  })

  it('skips the API call and exits edit mode when the name is unchanged', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Gelijk' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('h1.form-name').trigger('click')
    await nextTick()
    const saveBtn = wrapper
      .findAll('.form-name-edit nldd-button')
      .find((b) => b.attributes('text') === 'Opslaan')!
    await saveBtn.trigger('click')
    await flushPromises()
    expect(assessmentsApi.rename).not.toHaveBeenCalled()
    expect(nameField(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('AssessmentEditor — overflow menu', () => {
  // The assessment actions sit in the toolbar's own overflow slot, in the light
  // DOM; jsdom does not enforce popover visibility, so they are interactable.
  function menuItem(wrapper: Awaited<ReturnType<typeof mountEditor>>, text: string) {
    return wrapper.findAll('nldd-menu-item').find((i) => i.attributes('text') === text)
  }

  function select(item: { element: Element }) {
    item.element.dispatchEvent(new CustomEvent('select', { bubbles: true }))
  }

  // The badge shows the count as a badge; the overflow entry has no room for one
  // and says it in words instead.
  it('names the comment count in the overflow entry, and only when there is one', async () => {
    schemaStore.isInitialized = true
    let wrapper = await mountEditor()
    expect(menuItem(wrapper, 'Opmerkingen')).toBeDefined()
    wrapper.unmount()

    collaborationStore.totalUnresolvedCount = 3
    wrapper = await mountEditor()
    expect(menuItem(wrapper, 'Opmerkingen (3)')).toBeDefined()

    // And it opens the panel, like the badge does.
    select(menuItem(wrapper, 'Opmerkingen (3)')!)
    await nextTick()
    expect(document.querySelector('.comment-panel-stub')).not.toBeNull()

    collaborationStore.totalUnresolvedCount = 0
    wrapper.unmount()
  })

  it('names the toolbar that carries the assessment actions', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    // The toolbar draws its own ellipsis button, so the row no longer needs a
    // kebab of its own; the name sits on the toolbar.
    expect(wrapper.find('nldd-toolbar').attributes('accessible-label')).toBe('Assessmentacties')
    wrapper.unmount()
  })

  it('navigates to version history', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    select(menuItem(wrapper, 'Versiegeschiedenis')!)
    await nextTick()
    expect(routerPush).toHaveBeenCalledWith('/assessment/a1/versies')
    wrapper.unmount()
  })

  it('triggers the PDF, JSON and Markdown exports', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    select(menuItem(wrapper, 'Download als PDF')!)
    await flushPromises()
    expect(exportToPdf).toHaveBeenCalledWith(taskStore, answerStore, calculationStore)

    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()
    expect(exportToJson).toHaveBeenCalledWith(taskStore, answerStore)

    select(menuItem(wrapper, 'Download als Markdown')!)
    await flushPromises()
    expect(exportToMarkdown).toHaveBeenCalledWith(taskStore, answerStore)
    wrapper.unmount()
  })

  it('shows the delete item as destructive for an owner', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const item = menuItem(wrapper, 'Assessment verwijderen')
    expect(item).toBeDefined()
    expect(item!.attributes('destructive')).toBeDefined()
    wrapper.unmount()
  })

  it('hides the delete item for a non-owner editor', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'editor' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(menuItem(wrapper, 'Assessment verwijderen')).toBeUndefined()
    wrapper.unmount()
  })
})

describe('AssessmentEditor — delete flow', () => {
  async function openDeleteModal(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
    wrapper
      .findAll('nldd-menu-item')
      .find((i) => i.attributes('text') === 'Assessment verwijderen')!
      .element.dispatchEvent(new CustomEvent('select', { bubbles: true }))
    await nextTick()
  }

  function dialogButton(wrapper: Awaited<ReturnType<typeof mountEditor>>, text: string) {
    return wrapper
      .findAll('nldd-modal-dialog nldd-button')
      .find((b) => b.attributes('text') === text)!
  }

  function setConfirmValue(wrapper: Awaited<ReturnType<typeof mountEditor>>, value: string) {
    wrapper
      .find('nldd-modal-dialog nldd-text-field')
      .element.dispatchEvent(new CustomEvent('input', { detail: { value } }))
  }

  it('opens the delete modal, enables the button on VERWIJDEREN and deletes', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    await openDeleteModal(wrapper)

    const deleteBtn = dialogButton(wrapper, 'Assessment verwijderen')
    expect(deleteBtn.attributes('appearance')).toBe('destructive')
    expect(deleteBtn.attributes('disabled')).toBeDefined()

    setConfirmValue(wrapper, 'VERWIJDEREN')
    await nextTick()
    expect(dialogButton(wrapper, 'Assessment verwijderen').attributes('disabled')).toBeUndefined()

    await deleteBtn.trigger('click')
    await flushPromises()
    expect(assessmentsApi.delete).toHaveBeenCalledWith('a1')
    expect(routerPush).toHaveBeenCalledWith('/project/p1')
    wrapper.unmount()
  })

  it('mirrors the open state to show()/hide() on the upgraded modal element', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const host = wrapper.find('nldd-modal-dialog').element as HTMLElement & {
      show?: () => void
      hide?: () => void
    }
    host.show = vi.fn()
    host.hide = vi.fn()

    await openDeleteModal(wrapper)
    expect(host.show).toHaveBeenCalledTimes(1)
    expect(host.hide).not.toHaveBeenCalled()

    await dialogButton(wrapper, 'Annuleer').trigger('click')
    await nextTick()
    expect(host.hide).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('does nothing on confirmDelete when assessment is null', async () => {
    assessmentsApi.get.mockRejectedValueOnce(new Error('x'))
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { confirmDelete: () => Promise<void> }
    await vm.confirmDelete()
    await flushPromises()
    expect(assessmentsApi.delete).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('closes the delete dialog via the dialog close event and resets the typed input', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await openDeleteModal(wrapper)
    setConfirmValue(wrapper, 'VERWIJDEREN')
    await nextTick()
    await wrapper.find('nldd-modal-dialog').trigger('close')
    await nextTick()
    expect(wrapper.find('nldd-modal-dialog nldd-text-field').attributes('value')).toBe('')
    wrapper.unmount()
  })

  it('falls back to target.value for a confirm input event without detail', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await openDeleteModal(wrapper)
    const host = wrapper.find('nldd-modal-dialog nldd-text-field').element as HTMLElement & {
      value?: string
    }
    host.value = 'VERWIJDEREN'
    host.dispatchEvent(new Event('input'))
    await nextTick()
    expect(dialogButton(wrapper, 'Assessment verwijderen').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('cancels the delete dialog via the Annuleer button', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await openDeleteModal(wrapper)
    await dialogButton(wrapper, 'Annuleer').trigger('click')
    await nextTick()
    expect(assessmentsApi.delete).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('AssessmentEditor — conflict dialog', () => {
  it('forwards conflict state to the dialog and resolves via its event', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    conflictState.active = true
    conflictState.fields = [{ fieldId: '1.1' }]
    await nextTick()
    expect(wrapper.find('.conflict-stub').attributes('data-active')).toBe('true')

    await wrapper.find('.conflict-stub').trigger('click')
    expect(persistenceResolve).toHaveBeenCalledTimes(1)
    expect(persistenceResolve.mock.calls[0][0]).toBeInstanceOf(Map)
    wrapper.unmount()
  })

  it('dismisses the sync toast when the conflict dialog becomes active', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Bericht', () => {})
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(true)

    conflictState.active = true
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not dismiss the toast when conflict becomes inactive', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Blijf staan', () => {})
    await nextTick()
    conflictState.active = true
    await nextTick()
    vm.showSyncToast('Opnieuw', () => {})
    await nextTick()
    conflictState.active = false
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('AssessmentEditor — sync toast helpers', () => {
  it('leaves an action-less toast to the notification clock and drops it on dismiss', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Bijgewerkt')
    await nextTick()
    const toast = wrapper.find('nldd-notification')
    expect(toast.attributes('duration')).toBe('3000')
    expect(wrapper.find('nldd-notification nldd-button').exists()).toBe(false)

    await toast.trigger('dismiss')
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('replaces the message when a new toast is shown', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Eerste')
    await nextTick()
    vm.showSyncToast('Tweede')
    await nextTick()
    expect(wrapper.find('nldd-notification').attributes('text')).toBe('Tweede')
    wrapper.unmount()
  })

  it('dismisses the toast via the action button (action present)', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const action = vi.fn()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Met actie', action)
    await nextTick()
    const toast = wrapper.find('nldd-notification')
    expect(toast.attributes('variant')).toBe('accent')
    expect(toast.attributes('duration')).toBe('0')
    const actionBtn = wrapper.find('nldd-notification nldd-button')
    expect(actionBtn.exists()).toBe(true)
    expect(actionBtn.attributes('text')).toBe('Bijwerken')
    expect(actionBtn.attributes('slot')).toBe('actions')
    await actionBtn.trigger('click')
    expect(action).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('clears the toast when the notification dismisses itself', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Met actie', () => {})
    await nextTick()
    await wrapper.find('nldd-notification').trigger('dismiss')
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('dismissSyncToast clears the toast', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as {
      showSyncToast: (m: string, a?: () => void) => void
      dismissSyncToast: () => void
    }
    vm.showSyncToast('Tijdelijk')
    await nextTick()
    vm.dismissSyncToast()
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('AssessmentEditor — message formatters', () => {
  it('formats single vs multiple active-section changes', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as {
      formatActiveSectionMessage: (l: string[]) => string
      formatBackgroundMessage: (l: string[]) => string
    }
    expect(vm.formatActiveSectionMessage(['Naam'])).toBe("Een collega heeft een wijziging gemaakt in 'Naam'")
    expect(vm.formatActiveSectionMessage(['A', 'B'])).toBe('Een collega heeft 2 wijzigingen gemaakt in deze sectie')

    expect(vm.formatBackgroundMessage([])).toBe('Bijgewerkt door een collega')
    expect(vm.formatBackgroundMessage(['S1'])).toBe("Sectie 'S1' bijgewerkt door een collega")
    expect(vm.formatBackgroundMessage(['S1', 'S2'])).toBe("Secties 'S1' en 'S2' bijgewerkt door een collega")
    expect(vm.formatBackgroundMessage(['S1', 'S2', 'S3'])).toBe('3 secties bijgewerkt door een collega')
    wrapper.unmount()
  })
})

describe('AssessmentEditor — navigation functions', () => {
  it('goToLanding pushes to the project route when assessment is set', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const formStub = wrapper.findComponent({ name: 'Form' })
    const navigation = formStub.props('navigation') as {
      goToLanding: () => void
      goToDPIA: () => void
      goToPreScanDPIA: () => void
    }
    navigation.goToLanding()
    expect(routerPush).toHaveBeenCalledWith('/project/p1')
    expect(navigation.goToDPIA()).toBeUndefined()
    expect(navigation.goToPreScanDPIA()).toBeUndefined()
    wrapper.unmount()
  })

  it('goToLanding does nothing when assessment is null (error state)', async () => {
    assessmentsApi.get.mockRejectedValueOnce(new Error('x'))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { navigationFunctions: { goToLanding: () => void } }
    vm.navigationFunctions.goToLanding()
    expect(routerPush).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('namespace and customNamePart fall back when assessment is null', async () => {
    assessmentsApi.get.mockRejectedValueOnce(new Error('x'))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { namespace: string; customNamePart: string }
    expect(vm.namespace).toBe(FormTypeMock.DPIA)
    expect(vm.customNamePart).toBe('')
    wrapper.unmount()
  })

  it('passes the root sections with unresolved comments to Form', async () => {
    schemaStore.isInitialized = true
    // Regular field, section-completion, repeatable instance, and a resolved
    // (count 0) entry that must be ignored.
    collaborationStore.unresolvedCountByField = new Map<string, number>([
      ['2.1.3', 1],
      ['completed.5', 2],
      ['0.1[0]', 3],
      ['9.9', 0],
    ])
    const wrapper = await mountEditor()
    const commented = wrapper.findComponent({ name: 'Form' }).props('commentedRootTaskIds') as string[]
    expect([...commented].sort()).toEqual(['0', '2', '5'])
    wrapper.unmount()
  })
})

describe('AssessmentEditor — remote change watcher', () => {
  async function boot() {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    return wrapper
  }

  it('ignores remote-change polling before syncReady', async () => {
    collaborationStore.load.mockRejectedValueOnce(new Error('load faalt'))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    collaborationStore.assessmentVersion = 5
    collaborationStore.assessmentUpdatedAt = '2026-02-02T00:00:00Z'
    await nextTick()
    expect(sync.handleRemoteChange).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('returns early when there is no polled version', async () => {
    const wrapper = await boot()
    collaborationStore.assessmentVersion = null
    collaborationStore.assessmentUpdatedAt = '2026-02-02T00:00:00Z'
    await nextTick()
    expect(sync.handleRemoteChange).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('returns early when polled version equals the known version/updatedAt', async () => {
    sync.knownVersion.value = 7
    sync.knownUpdatedAt.value = '2026-02-02T00:00:00Z'
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 7
    collaborationStore.assessmentUpdatedAt = '2026-02-02T00:00:00Z'
    await nextTick()
    expect(sync.handleRemoteChange).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  const noRemoteChanges = {
    changeId: 0, activeSectionChanges: [], activeSectionFieldLabels: [], backgroundMerged: 0, backgroundSectionLabels: [],
  }

  // The same account in another tab or on another device: without fetching that
  // content, the next save here would overwrite it while passing the version check.
  it('fetches a newer version made by the same account instead of only bumping the known version', async () => {
    collaborationStore.lastModifiedBySelf = true
    sync.knownVersion.value = 2
    sync.handleRemoteChange.mockResolvedValue(noRemoteChanges)
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 5
    collaborationStore.assessmentUpdatedAt = '2026-03-03T00:00:00Z'
    await flushPromises()
    expect(sync.handleRemoteChange).toHaveBeenCalledTimes(1)
    expect(sync.knownVersion.value).toBe(2)
    wrapper.unmount()
  })

  it('fetches an own change when no version is known yet', async () => {
    collaborationStore.lastModifiedBySelf = true
    sync.knownVersion.value = undefined
    sync.handleRemoteChange.mockResolvedValue(noRemoteChanges)
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 9
    collaborationStore.assessmentUpdatedAt = '2026-03-04T00:00:00Z'
    await flushPromises()
    expect(sync.handleRemoteChange).toHaveBeenCalledTimes(1)
    expect(sync.knownVersion.value).toBeUndefined()
    wrapper.unmount()
  })

  it('only updates the timestamp for an own change to a version this tab already holds', async () => {
    collaborationStore.lastModifiedBySelf = true
    sync.knownVersion.value = 5
    sync.knownUpdatedAt.value = '2026-03-03T00:00:00Z'
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 5
    collaborationStore.assessmentUpdatedAt = '2026-03-03T00:05:00Z'
    await nextTick()
    expect(sync.handleRemoteChange).not.toHaveBeenCalled()
    expect(sync.knownVersion.value).toBe(5)
    expect(sync.knownUpdatedAt.value).toBe('2026-03-03T00:05:00Z')
    wrapper.unmount()
  })

  it('does not lower the known version for an out-of-order own change without updatedAt', async () => {
    collaborationStore.lastModifiedBySelf = true
    sync.knownVersion.value = 10
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 3
    collaborationStore.assessmentUpdatedAt = null
    await nextTick()
    expect(sync.knownVersion.value).toBe(10)
    expect(sync.handleRemoteChange).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('shows the active-section toast and applies deferred changes on action (merged)', async () => {
    collaborationStore.lastModifiedBySelf = false
    sync.handleRemoteChange.mockResolvedValue({
      changeId: 42,
      activeSectionChanges: [{ fieldId: '1.1', newValue: { value: 'x' } }],
      activeSectionFieldLabels: ['Veld A'],
      backgroundMerged: 0,
      backgroundSectionLabels: [],
    })
    sync.applyDeferredChanges.mockResolvedValue('merged')
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 11
    collaborationStore.assessmentUpdatedAt = '2026-04-04T00:00:00Z'
    await flushPromises()
    await nextTick()

    const toast = wrapper.find('nldd-notification')
    expect(toast.exists()).toBe(true)
    expect(toast.attributes('text')).toBe("Een collega heeft een wijziging gemaakt in 'Veld A'")

    await wrapper.find('nldd-notification nldd-button').trigger('click')
    await flushPromises()
    await nextTick()
    expect(sync.applyDeferredChanges).toHaveBeenCalledWith(42)
    expect(wrapper.find('nldd-notification').attributes('text')).toBe('Informatie bijgewerkt')
    wrapper.unmount()
  })

  it('does not show a follow-up toast when deferred apply is not merged', async () => {
    collaborationStore.lastModifiedBySelf = false
    sync.handleRemoteChange.mockResolvedValue({
      changeId: 1,
      activeSectionChanges: [{ fieldId: '2.2', newValue: { value: 'y' } }],
      activeSectionFieldLabels: ['B', 'C'],
      backgroundMerged: 0,
      backgroundSectionLabels: [],
    })
    sync.applyDeferredChanges.mockResolvedValue('conflict')
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 12
    collaborationStore.assessmentUpdatedAt = '2026-04-05T00:00:00Z'
    await flushPromises()
    await nextTick()
    const toast = wrapper.find('nldd-notification')
    expect(toast.attributes('text')).toBe('Een collega heeft 2 wijzigingen gemaakt in deze sectie')

    await wrapper.find('nldd-notification nldd-button').trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows the background toast when only background changes were merged', async () => {
    collaborationStore.lastModifiedBySelf = false
    sync.handleRemoteChange.mockResolvedValue({
      changeId: 5,
      activeSectionChanges: [],
      activeSectionFieldLabels: [],
      backgroundMerged: 2,
      backgroundSectionLabels: ['Sectie 1', 'Sectie 2'],
    })
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 13
    collaborationStore.assessmentUpdatedAt = '2026-04-06T00:00:00Z'
    await flushPromises()
    await nextTick()
    expect(wrapper.find('nldd-notification').attributes('text')).toBe("Secties 'Sectie 1' en 'Sectie 2' bijgewerkt door een collega")
    wrapper.unmount()
  })

  it('shows no toast when there are neither active nor background changes', async () => {
    collaborationStore.lastModifiedBySelf = false
    sync.handleRemoteChange.mockResolvedValue({
      changeId: 0,
      activeSectionChanges: [],
      activeSectionFieldLabels: [],
      backgroundMerged: 0,
      backgroundSectionLabels: [],
    })
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 14
    collaborationStore.assessmentUpdatedAt = '2026-04-07T00:00:00Z'
    await flushPromises()
    await nextTick()
    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    expect(sync.handleRemoteChange).toHaveBeenCalledWith(taskStore.currentRootTaskId[taskStore.activeNamespace])
    wrapper.unmount()
  })
})

describe('AssessmentEditor — navigate watcher (deferred changes)', () => {
  it('applies deferred changes and dismisses the toast on section navigation', async () => {
    sync.hasDeferredChanges.mockReturnValue(true)
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    taskStore.currentRootTaskId = { ...taskStore.currentRootTaskId, [taskStore.activeNamespace]: '5' }
    await nextTick()
    expect(sync.applyDeferredOnNavigate).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('does nothing on navigation when there are no deferred changes', async () => {
    sync.hasDeferredChanges.mockReturnValue(false)
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    taskStore.currentRootTaskId = { ...taskStore.currentRootTaskId, [taskStore.activeNamespace]: '8' }
    await nextTick()
    expect(sync.applyDeferredOnNavigate).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('AssessmentEditor — delete modal dialog watcher', () => {
  it('tolerates a modal element that is not upgraded (no show/hide methods)', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    // Open and close without stubbing show/hide: the optional calls no-op.
    await wrapper
      .findAll('nldd-menu-item')
      .find((i) => i.attributes('text') === 'Assessment verwijderen')!
      .trigger('click')
    await nextTick()
    await wrapper
      .findAll('nldd-modal-dialog nldd-button')
      .find((b) => b.attributes('text') === 'Annuleer')!
      .trigger('click')
    await nextTick()
    expect(wrapper.find('nldd-modal-dialog').exists()).toBe(true)
    wrapper.unmount()
  })
})

// The toast is an nldd-notification: its message is an attribute, its retry a
// slotted nldd-button.
function toastText(wrapper: ReturnType<typeof mount>) {
  return wrapper.find('nldd-notification').attributes('text') ?? ''
}

function toastAction(wrapper: ReturnType<typeof mount>) {
  return wrapper.find('nldd-notification nldd-button')
}

describe('AssessmentEditor — reporting a stuck save or sync', () => {
  it('shows a toast with a retry action once saving keeps failing', async () => {
    const wrapper = await mountEditor()

    sync.saveFailing.value = true
    await nextTick()

    expect(wrapper.find('nldd-notification').exists()).toBe(true)
    expect(toastText(wrapper)).toContain('Geen verbinding met de server')
    expect(toastText(wrapper)).toContain('Opslaan lukt even niet')
    expect(wrapper.find('nldd-notification').attributes('variant')).toBe('critical')
    expect(toastAction(wrapper).attributes('text')).toBe('Opnieuw proberen')
    wrapper.unmount()
  })

  it('reports a failed comment action with a retry', async () => {
    const wrapper = await mountEditor()

    collaborationStore.commentActionError = {
      message: 'Geen verbinding met de server. De opmerking is niet bijgewerkt.',
      retryable: true,
    }
    await nextTick()

    expect(wrapper.find('nldd-notification').exists()).toBe(true)
    expect(toastText(wrapper)).toContain('De opmerking is niet bijgewerkt')
    await toastAction(wrapper).trigger('click')
    expect(collaborationStore.retryCommentAction).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('offers no retry when trying again cannot help', async () => {
    const wrapper = await mountEditor()

    collaborationStore.commentActionError = {
      message: 'Je hebt geen rechten meer om dit te doen. Ververs de pagina.',
      retryable: false,
    }
    await nextTick()

    expect(toastText(wrapper)).toContain('Je hebt geen rechten meer')
    expect(toastAction(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('lets a stuck save outrank a failed comment action', async () => {
    const wrapper = await mountEditor()

    collaborationStore.commentActionError = { message: 'Opmerkingfout', retryable: true }
    sync.saveFailing.value = true
    await nextTick()

    expect(toastText(wrapper)).toContain('Opslaan lukt even niet')
    wrapper.unmount()
  })

  it('drops the comment toast once the action succeeds', async () => {
    const wrapper = await mountEditor()

    collaborationStore.commentActionError = { message: 'Opmerkingfout', retryable: true }
    await nextTick()
    collaborationStore.commentActionError = null
    await nextTick()

    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('gives the failure toast no expiry, unlike a plain notice', async () => {
    const wrapper = await mountEditor()

    sync.saveFailing.value = true
    await nextTick()
    expect(wrapper.find('nldd-notification').attributes('duration')).toBe('0')

    sync.saveFailing.value = false
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string) => void }
    vm.showSyncToast('Een collega heeft een wijziging gemaakt')
    await nextTick()
    expect(wrapper.find('nldd-notification').attributes('duration')).toBe('3000')
    wrapper.unmount()
  })

  it('retries the save when the toast action is used', async () => {
    const wrapper = await mountEditor()

    sync.saveFailing.value = true
    await nextTick()
    await toastAction(wrapper).trigger('click')

    expect(sync.retrySaveNow).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('drops the save toast as soon as saving recovers', async () => {
    const wrapper = await mountEditor()

    sync.saveFailing.value = true
    await nextTick()
    sync.saveFailing.value = false
    await nextTick()

    expect(wrapper.find('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('warns that colleagues\' changes may be missing when the sync keeps failing', async () => {
    const wrapper = await mountEditor()

    collaborationStore.syncFailing = true
    await nextTick()

    expect(toastText(wrapper)).toContain('Geen verbinding met de server. Je ziet mogelijk niet de laatste wijzigingen van anderen')
    wrapper.unmount()
  })

  it('leaves a colleague-change toast alone when the sync recovers', async () => {
    const wrapper = await mountEditor()
    collaborationStore.syncFailing = true
    await nextTick()

    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Een collega heeft een wijziging gemaakt', () => {})
    await nextTick()

    collaborationStore.syncFailing = false
    await nextTick()

    expect(toastText(wrapper)).toBe('Een collega heeft een wijziging gemaakt')
    wrapper.unmount()
  })

  it('prefers the save message over the sync message when both are failing', async () => {
    const wrapper = await mountEditor()

    collaborationStore.syncFailing = true
    sync.saveFailing.value = true
    await nextTick()

    expect(toastText(wrapper)).toContain('Opslaan lukt even niet')
    wrapper.unmount()
  })
})

describe('AssessmentEditor — unload guard', () => {
  function unloadEvent() {
    const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent
    window.dispatchEvent(event)
    return event
  }

  it('blocks unloading while changes are still unsaved', async () => {
    const wrapper = await mountEditor()

    sync.hasUnsavedChanges.value = true
    await nextTick()

    expect(unloadEvent().defaultPrevented).toBe(true)
    wrapper.unmount()
  })

  it('lets the page unload when everything is saved', async () => {
    const wrapper = await mountEditor()

    expect(unloadEvent().defaultPrevented).toBe(false)
    wrapper.unmount()
  })

  it('stops guarding once the editor is unmounted', async () => {
    const wrapper = await mountEditor()
    sync.hasUnsavedChanges.value = true
    await nextTick()

    wrapper.unmount()

    expect(unloadEvent().defaultPrevented).toBe(false)
  })
})
