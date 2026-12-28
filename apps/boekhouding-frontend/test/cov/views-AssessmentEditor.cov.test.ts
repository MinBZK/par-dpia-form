/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest'
import { nextTick, ref } from 'vue'
import { mount as mountUntracked, flushPromises, DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { keepCommentDraft, takeCommentDraft } from '../../src/commentDrafts'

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
  written,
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
  shouldShowTask,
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
    flatTasks: {},
    reset: vi.fn(),
    setActiveNamespace: vi.fn((ns: string) => { taskStore.activeNamespace = ns }),
    init: vi.fn(),
    getRootTaskId: vi.fn(),
    getInstanceById: vi.fn(),
    getTaskByIdFromNamespace: vi.fn(),
    taskById: vi.fn(() => ({})),
  })
  const answerStore: any = reactive({
    answers: {} as Record<string, unknown>,
    reset: vi.fn(),
    setActiveNamespace: vi.fn(),
  })
  const calculationStore = reactive({ reset: vi.fn() })

  // The files the form writes: the format and the version each names.
  const written = vi.fn()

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
    heldBackDropped: ref(0),
    saveFailing: ref(false),
    hasUnsavedChanges: ref(false),
    retrySaveNow: vi.fn().mockResolvedValue(undefined),
    versionForExport: vi.fn(),
    ownsStores: vi.fn(() => true),
    waitForSaveComplete: vi.fn().mockResolvedValue(undefined),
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
    threadsByField: new Map<string, unknown[]>(),
    load: vi.fn().mockResolvedValue(undefined),
    startPolling: vi.fn(),
    stopPolling: vi.fn(),
    pollSoon: vi.fn(),
    setLiveConnected: vi.fn(),
    reset: vi.fn(),
    retryCommentAction: vi.fn().mockResolvedValue(undefined),
  })

  const fieldClickHolder: {
    fn: ((fieldId: string, button: HTMLElement) => void) | null
    canComment: { value: boolean } | null
    questionOf: ((fieldId: string) => string) | null
  } = { fn: null, canComment: null, questionOf: null }
  const buttonFor = vi.fn()
  const useFieldCommentIndicators = vi.fn((
    _ref: unknown,
    onFieldClick: (id: string, button: HTMLElement) => void,
    canComment: { value: boolean },
    questionOf: (fieldId: string) => string,
  ) => {
    fieldClickHolder.fn = onFieldClick
    fieldClickHolder.canComment = canComment
    fieldClickHolder.questionOf = questionOf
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
  const shouldShowTask = vi.fn(() => true)

  return {
    FormTypeMock,
    schemaStore,
    taskStore,
    answerStore,
    calculationStore,
    written,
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
    shouldShowTask,
  }
})

const { sanitizeAnswers } = vi.hoisted(() => ({
  sanitizeAnswers: vi.fn((answers: Record<string, unknown>) => ({
    answers,
    dropped: [] as string[],
    invalidImages: [] as string[],
  })),
}))

const { livePresence, useLivePresence } = vi.hoisted(() => {
  const { ref, shallowRef } = require('vue')
  const livePresence = {
    enabled: false,
    state: ref('off'),
    session: ref(null as { role: string } | null),
    people: shallowRef([] as Array<{ id: string; name: string; places: unknown[] }>),
    presentInRootTasks: ref({} as Record<string, string[]>),
    announcement: ref(''),
    peopleAt: vi.fn((): Array<{ id: string; name: string }> => []),
    connect: vi.fn().mockResolvedValue(undefined),
    retryAfterForbidden: vi.fn(),
    onSignal: vi.fn(),
    formStarted: vi.fn(),
  }
  return { livePresence, useLivePresence: vi.fn((_assessmentId: string, _contentReadonly: { value: boolean }) => ({ ...livePresence })) }
})

vi.mock('../../src/live/useLivePresence', () => ({ useLivePresence }))

// Drives the header slot props the real Form passes down.
const formStubState = { tocCollapsed: false, tocOpen: false, toggleToc: vi.fn() }

const { PERSISTENCE_KEY, HOST_WRITES_KEY } = vi.hoisted(() => ({
  PERSISTENCE_KEY: Symbol('persistence'),
  HOST_WRITES_KEY: Symbol('hostWrites'),
}))

vi.mock('@overheid-assessment/core', async () => ({
  STEP_HEADING_ID: 'current-section-heading',
  // The real one: it raises notifications through the NLDD stub, into the body.
  useNotification: (await vi.importActual<typeof import('../../../../packages/assessment-core/src/composables/useNotification')>(
    '../../../../packages/assessment-core/src/composables/useNotification',
  )).useNotification,
  focusWhenReady: async (el?: HTMLElement | null) => { el?.focus() },
  Form: {
    name: 'Form',
    props: ['navigation', 'contentInert', 'namespace', 'validData', 'showBanner', 'showNavHeader', 'showFileActions', 'autoStart', 'commentedRootTaskIds', 'presentInRootTasks', 'headingLevel'],
    emits: ['started'],
    // The editor puts its title bar in Form's header slot, where the section
    // lines it up with the two columns; render it so it stays assertable. The
    // real Form hands down the folded-away state of the table of contents and
    // the toggle for it, so the stub does too — tocCollapsed is driven from the
    // test via formStubState.
    data: () => ({ formStubState, waiting: false }),
    inject: { persistence: { from: PERSISTENCE_KEY }, hostWrites: { from: HOST_WRITES_KEY, default: null } },
    methods: {
      // The order in which the real Form does this, without a file that fails.
      async exportAs(this: any, format: string) {
        if (this.waiting) return
        this.waiting = true
        const prepared = await this.persistence.prepareExport(format)
        this.waiting = false
        if (!prepared) return
        written(format, prepared.stamp)
        prepared.report?.()
      },
    },
    template: '<div class="form-stub" :data-namespace="namespace">'
      + '<slot name="header" :tocCollapsed="formStubState.tocCollapsed" :tocOpen="formStubState.tocOpen" :toggleToc="formStubState.toggleToc" :exportAs="exportAs" />'
      + '</div>',
  },
  FormType: FormTypeMock,
  useSchemaStore: () => schemaStore,
  useTaskStore: () => taskStore,
  useAnswerStore: () => answerStore,
  useCalculationStore: () => calculationStore,
  PERSISTENCE_KEY,
  HOST_WRITES_KEY,
  taskIsOfTaskType: () => false,
  sanitizeAnswers,
  migrateOptionValueAnswers: (answers: Record<string, unknown>) => answers,
  shouldShowTask,
  parseInstanceId: (id: string) => ({ taskId: id.replace(/\[\d+\]$/, '') }),
  hasValue: (value: unknown) => value !== '',
  // The real one strips the definition panels a term carries.
  getPlainTextWithoutDefinitions: (html: string) => {
    const el = document.createElement('div')
    el.innerHTML = html
    el.querySelectorAll('span.aiv-definition-text').forEach((n) => n.remove())
    return el.textContent ?? ''
  },
}))

const { ApiError } = vi.hoisted(() => ({
  ApiError: class extends Error {
    constructor(message: string, readonly status: number) { super(message) }
  },
}))
vi.mock('../../src/api', () => ({
  ApiError,
  assessments: assessmentsApi,
}))

vi.mock('../../src/ApiPersistence', () => ({
  createApiPersistence,
}))

const { reloadPage } = vi.hoisted(() => ({ reloadPage: vi.fn() }))
vi.mock('../../src/leavingPage', async (original) => ({ ...(await original<object>()), reloadPage }))

const { leaveKeptWork, openDocument } = vi.hoisted(() => ({ leaveKeptWork: vi.fn(), openDocument: vi.fn() }))
vi.mock('../../src/documents', () => ({ leaveKeptWork, openDocument }))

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
import { useLeftAnswers } from '../../src/documents/leftAnswers'

const stubs = {
  ConflictResolutionDialog: {
    name: 'ConflictResolutionDialog',
    props: ['active', 'fields'],
    emits: ['resolve'],
    template: '<div class="conflict-stub" :data-active="active" @click="$emit(\'resolve\', new Map())" />',
  },
  CommentCard: {
    name: 'CommentCard',
    props: ['role', 'fieldId', 'question'],
    emits: ['close'],
    template: '<aside class="comment-card-stub" :data-role="role" :data-field="fieldId" :data-question="question" />',
  },
}

// A test that fails before its own unmount() would leave an editor behind
// whose watchers answer to the mocks of the tests after it.
const mounted: VueWrapper[] = []
const mount = ((...args: Parameters<typeof mountUntracked>) => {
  const wrapper = mountUntracked(...args)
  mounted.push(wrapper)
  return wrapper
}) as typeof mountUntracked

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
  taskStore.getRootTaskId.mockImplementation((id: string) => id)
  taskStore.getInstanceById.mockImplementation((id: string) => ({ id, taskId: id, parentInstanceId: null }))
  taskStore.getTaskByIdFromNamespace.mockReset()
  shouldShowTask.mockReset()
  shouldShowTask.mockReturnValue(true)
  answerStore.answers = { dpia: {}, prescan: {}, iama: {} }
  conflictState.active = false
  conflictState.fields = []
  conflictState.resolve = persistenceResolve
  sync.knownVersion.value = undefined
  sync.knownUpdatedAt.value = undefined
  sync.handleRemoteChange.mockReset()
  sync.applyDeferredChanges.mockReset()
  sync.applyDeferredOnNavigate.mockReset()
  sync.hasDeferredChanges.mockReset()
  sync.heldBackDropped.value = 0
  sync.saveFailing.value = false
  sync.hasUnsavedChanges.value = false
  sync.retrySaveNow.mockReset()
  sync.retrySaveNow.mockResolvedValue(undefined)
  sync.versionForExport.mockReset()
  sync.versionForExport.mockResolvedValue({ reason: 'none' })
  sync.ownsStores.mockReset()
  sync.ownsStores.mockReturnValue(true)
  sync.waitForSaveComplete.mockReset()
  sync.waitForSaveComplete.mockResolvedValue(undefined)
  collaborationStore.syncFailing = false
  collaborationStore.commentActionError = null
  collaborationStore.retryCommentAction.mockClear()
  collaborationStore.assessmentVersion = null
  collaborationStore.assessmentUpdatedAt = null
  collaborationStore.lastModifiedBySelf = true
  collaborationStore.unresolvedCountByField = new Map()
  collaborationStore.threadsByField = new Map()
  collaborationStore.load.mockResolvedValue(undefined)
  livePresence.enabled = false
  livePresence.state.value = 'off'
  livePresence.session.value = null
  livePresence.people.value = []
  livePresence.presentInRootTasks.value = {}
  livePresence.announcement.value = ''
  livePresence.connect.mockResolvedValue(undefined)

  openDocument.mockReset()
  leaveKeptWork.mockReset().mockResolvedValue(false)
  reloadPage.mockReset()
  assessmentsApi.get.mockResolvedValue(makeAssessment())
  assessmentsApi.rename.mockResolvedValue(makeAssessment({ name: 'DPIA: Nieuw' }))
  assessmentsApi.delete.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  for (const wrapper of mounted.splice(0)) if (!wrapper.vm.$.isUnmounted) wrapper.unmount()
  // The comment card is teleported to the body, so an unmounted editor can
  // still leave its nodes behind for the next test to find.
  document.body.innerHTML = ''
})

// Notifications are raised with NLDDNotification.show(), which puts them in the
// body rather than in the view.
const inBody = (selector: string) => new DOMWrapper(document.body).find(selector)

describe('AssessmentEditor — loading and error states', () => {
  it('shows the loading message before the assessment resolves', async () => {
    let resolveGet!: (v: unknown) => void
    assessmentsApi.get.mockReturnValueOnce(new Promise((r) => { resolveGet = r }))
    const wrapper = mount(AssessmentEditor, {
      props: { assessmentId: 'a1' },
      global: { stubs },
    })
    expect(wrapper.text()).toContain('Assessment laden...')
    expect(wrapper.get('[role="status"]').text()).toBe('Assessment laden...')
    resolveGet(makeAssessment())
    await flushPromises()
    wrapper.unmount()
  })

  it('renders the error alert and navigates back to the project when get() rejects', async () => {
    assessmentsApi.get.mockRejectedValueOnce(new Error('Kapot'))
    const wrapper = await mountEditor()
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    // Nothing else is on the page, so the error is its main heading.
    expect(wrapper.get('[role="alert"] h1').text()).toBe('Foutmelding')
    expect(wrapper.text()).toContain('Kapot')

    const backBtn = wrapper.find('[role="alert"] nldd-button')
    expect(backBtn.attributes('text')).toBe('Terug naar project')
    await backBtn.trigger('click')
    expect(routerPush).toHaveBeenCalledWith('/projecten')
    wrapper.unmount()
  })

  it.each([[403, 'forbidden'], [404, 'deleted']])('leaves what the tab kept when the server says %i', async (status, refused) => {
    assessmentsApi.get.mockRejectedValueOnce(new ApiError('Geen toegang', status))
    const wrapper = await mountEditor()
    expect(leaveKeptWork).toHaveBeenCalledWith(expect.objectContaining({ assessmentId: 'a1' }), refused, expect.any(Function))
    expect(wrapper.text()).toContain('Geen toegang')

    const prepare = leaveKeptWork.mock.calls[0][2] as () => Promise<boolean>
    expect(await prepare()).toBe(true)
    expect(schemaStore.init).toHaveBeenCalledOnce()
    wrapper.unmount()
    expect(await prepare()).toBe(false)
  })

  it.each([
    [403, 'Je hebt geen toegang meer tot dit assessment'],
    [404, 'Dit assessment is er niet meer'],
  ])('says what happened to an assessment that this tab has work of when the server says %i', async (status, title) => {
    leaveKeptWork.mockResolvedValue(true)
    assessmentsApi.get.mockRejectedValueOnce(new ApiError('Mag niet', status))
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs }, attachTo: document.body })
    await vi.waitFor(() => expect(document.activeElement!.textContent).toBe(title))
    expect(wrapper.text()).not.toContain('Foutmelding')
    await wrapper.find('nldd-button[text="Naar je projecten"]').trigger('click')
    expect(routerPush).toHaveBeenCalledWith('/projecten')
    wrapper.unmount()
  })

  it('keeps it in the tab when the server only does not answer, or when the list fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    assessmentsApi.get.mockRejectedValueOnce(new ApiError('Storing', 503))
    const failed = await mountEditor()
    expect(leaveKeptWork).not.toHaveBeenCalled()
    failed.unmount()

    leaveKeptWork.mockRejectedValue(new Error('a new version was deployed'))
    assessmentsApi.get.mockRejectedValueOnce(new ApiError('Geen toegang', 403))
    const wrapper = await mountEditor()
    expect(wrapper.text()).toContain('Geen toegang')
    expect(console.error).toHaveBeenCalledOnce()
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

  it('sets no back link and starts no polling when the editor is left before the assessment loads', async () => {
    schemaStore.isInitialized = true
    let resolveGet!: (assessment: ReturnType<typeof makeAssessment>) => void
    assessmentsApi.get.mockReturnValueOnce(new Promise((resolve) => { resolveGet = resolve }))
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs } })
    await flushPromises()

    wrapper.unmount()
    resolveGet(makeAssessment())
    await flushPromises()

    expect(backLinkSet).not.toHaveBeenCalled()
    expect(collaborationStore.load).not.toHaveBeenCalled()
    expect(collaborationStore.startPolling).not.toHaveBeenCalled()
  })

  it('starts no polling when the editor is left while the comments load', async () => {
    schemaStore.isInitialized = true
    let resolveLoad!: () => void
    collaborationStore.load.mockReturnValueOnce(new Promise<void>((resolve) => { resolveLoad = resolve }))
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs } })
    await flushPromises()

    wrapper.unmount()
    resolveLoad()
    await flushPromises()

    expect(collaborationStore.startPolling).not.toHaveBeenCalled()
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
    expect(wrapper.find('nldd-title > h1').text()).toBe('DPIA: Project X')
    wrapper.unmount()
  })

  it('shows the name as-is when it already starts with the label', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'dpia', name: 'DPIA: Bestaand' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('nldd-title > h1').text()).toBe('DPIA: Bestaand')
    wrapper.unmount()
  })

  it('names the assessment in the page title', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'dpia', name: 'Project X' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(document.title.startsWith('DPIA: Project X')).toBe(true)
    wrapper.unmount()
  })

  it('uses the Pre-scan DPIA label for prescan assessments', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ assessmentType: 'prescan', name: 'Iets' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('nldd-title > h1').text()).toBe('Pre-scan DPIA: Iets')
    wrapper.unmount()
  })
})

describe('AssessmentEditor — role-based access', () => {
  it('keeps the name a plain heading and offers "Naam bewerken" in the actions menu to an owner', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const h1 = wrapper.find('nldd-title > h1')
    expect(h1.attributes('role')).toBeUndefined()
    // Only programmatic focus, for when the name field closes.
    expect(h1.attributes('tabindex')).toBe('-1')
    expect(h1.attributes('aria-label')).toBeUndefined()
    const edit = wrapper.get('nldd-title > nldd-toolbar nldd-menu-item[text="Naam bewerken"]')
    expect(edit.attributes('slot')).toBe('overflow')
    expect(edit.attributes('icon')).toBe('pencil')
    expect(wrapper.find('.assessment-editor__form').attributes('inert')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows the viewer banner for a viewer, without dimming the form', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'viewer' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    // Dimming the whole form would take its text and links below the contrast minimum.
    expect(wrapper.find('.assessment-editor__form').classes()).not.toContain('form-readonly')
    const banner = wrapper.find('nldd-banner')
    expect(banner.attributes('text')).toBe('Je hebt alleen leesrechten op deze assessment.')
    expect(banner.attributes('variant')).toBe('accent')
    expect(wrapper.find('nldd-title > h1').exists()).toBe(true)
    expect(wrapper.find('nldd-menu-item[text="Naam bewerken"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders the step titles one level under the assessment name', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.findComponent({ name: 'Form' }).props('headingLevel')).toBe(2)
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

describe('AssessmentEditor — table of contents', () => {
  // nldd-sidebar-section folds the contents into a sheet and leaves the trigger
  // to us; this app hides the banner, so it goes in the toolbar of the editor
  // instead.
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
    // nldd-button reads popup-type; an aria attribute on the host never reaches the inner button.
    expect(button.attributes('popup-type')).toBe('dialog')
    expect(button.attributes('aria-haspopup')).toBeUndefined()
    expect(button.attributes('expanded')).toBeUndefined()

    await button.trigger('click')
    expect(formStubState.toggleToc).toHaveBeenCalled()
    wrapper.unmount()

    formStubState.tocOpen = true
    wrapper = await mountEditor()
    expect(wrapper.findAll('nldd-button').find((b) => b.attributes('text') === 'Stappen')!
      .attributes('expanded')).toBeDefined()
    formStubState.tocOpen = false

    formStubState.tocCollapsed = false
    wrapper.unmount()
  })

})

// The comments of one question open as a card at that question.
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

  function cardStub() {
    return document.querySelector('nldd-popover.comment-card .comment-card-stub')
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
    expect(cardStub()).toBeNull()
    wrapper.unmount()
  })

  it('opens the card at the button of the question', async () => {
    const { wrapper, card } = await mountWithCard()

    const button = await openCard('2.1')

    const stub = cardStub()!
    expect(stub.getAttribute('data-field')).toBe('2.1')
    expect(stub.getAttribute('data-role')).toBe('owner')
    // anchorElement, not an `anchor` id: that would turn the button into a toggle.
    expect(card.anchorElement).toBe(button)
    expect(card.hasAttribute('anchor')).toBe(false)
    expect(card.show).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('passes a viewer role default to the card when role is missing', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: undefined }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    await openCard('2.1')

    expect(cardStub()!.getAttribute('data-role')).toBe('viewer')
    wrapper.unmount()
  })

  it('names the question in the label of the card', async () => {
    const { wrapper, card } = await mountWithCard()
    addQuestion(wrapper, '2.1',
      'Wat is  het\n <span>doel<span class="aiv-definition-text">uitleg van het begrip</span></span>?')
    addQuestion(wrapper, '12.1', 'Een andere vraag')

    await openCard('2.1')

    expect(card.getAttribute('accessible-label')).toBe('Opmerkingen bij: Wat is het doel?')
    expect(cardStub()!.getAttribute('data-question')).toBe('Wat is het doel?')
    // The comment buttons under the questions are named from the same text.
    expect(fieldClickHolder.questionOf!('2.1')).toBe('Wat is het doel?')
    wrapper.unmount()
  })

  it('falls back to a plain label for a question that is not in the form', async () => {
    const { wrapper, card } = await mountWithCard()
    addQuestion(wrapper, '2.1', 'Wat is het doel?')

    await openCard('2.1')
    await openCard('9.9')

    expect(card.getAttribute('accessible-label')).toBe('Opmerkingen')
    expect(cardStub()!.getAttribute('data-question')).toBe('')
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
    expect(cardStub()!.getAttribute('data-field')).toBe('3.3')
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
    expect(cardStub()!.getAttribute('data-role')).toBe('viewer')
    wrapper.unmount()
  })

  it('survives a popover that has not been upgraded yet', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()

    // jsdom upgrades no custom elements, so neither method exists.
    await openCard('2.1')
    expect(cardStub()).not.toBeNull()

    await wrapper.findComponent({ name: 'CommentCard' }).vm.$emit('close')
    expect(cardStub()).not.toBeNull()
    wrapper.unmount()
  })

  it('hides the card when it asks to close', async () => {
    const { wrapper, card } = await mountWithCard()
    await openCard('3.3')
    expect(card.hide).toHaveBeenCalledTimes(1)

    await wrapper.findComponent({ name: 'CommentCard' }).vm.$emit('close')
    await nextTick()

    expect(card.hide).toHaveBeenCalledTimes(2)
    // The popover reports back with `close`; only that clears the field.
    expect(cardStub()!.getAttribute('data-field')).toBe('3.3')
    wrapper.unmount()
  })

  it('clears the field and the pending selection when the popover closes', async () => {
    const { wrapper, card } = await mountWithCard()
    selectionIn.mockReturnValue({ start: 4, end: 17, quote: 'bewaartermijn' })
    await openCard('3.3')
    expect(cardStub()).not.toBeNull()
    expect(pendingAnchor.value).not.toBeNull()

    card.dispatchEvent(new CustomEvent('close'))
    await nextTick()

    expect(cardStub()).toBeNull()
    expect(pendingAnchor.value).toBeNull()
    wrapper.unmount()
  })

  it('puts the cursor in the new-comment field once the card is open', async () => {
    const { wrapper, card } = await mountWithCard()
    await openCard('2.1')
    // What the real card renders for someone who may comment.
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

    expect(cardStub()).not.toBeNull()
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
    expect(cardStub()!.getAttribute('data-field')).toBe('2.1')
    expect(card.show).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  describe('comments at a question that is not shown', () => {
    // Step '0' holds every field below; '9.1' is in another step.
    function setThreads(...fieldIds: string[]) {
      collaborationStore.threadsByField = new Map(fieldIds.map((id) => [id, [{ id: `t-${id}` }]]))
      taskStore.getRootTaskId.mockImplementation((id: string) => (id.startsWith('9.') ? '9' : '0'))
      taskStore.getTaskByIdFromNamespace.mockImplementation((_ns: string, taskId: string) =>
        ({ task: `Vraag <strong>${taskId}</strong>` }))
    }

    const banner = (wrapper: Awaited<ReturnType<typeof mountEditor>>) =>
      wrapper.find('nldd-banner[icon="comment"]')

    it('says nothing while every question with comments is on screen', async () => {
      setThreads('2.1')
      const { wrapper } = await mountWithCard()

      expect(banner(wrapper).exists()).toBe(false)
      wrapper.unmount()
    })

    it('names the questions of this step that an answer hides or that were removed', async () => {
      setThreads('2.1', '2.2', '2.3[1]', '9.1')
      shouldShowTask.mockImplementation((taskId: string) => taskId !== '2.2' && taskId !== '9.1')
      taskStore.getInstanceById.mockImplementation((id: string) => {
        if (id === '2.3[1]') return null
        return { id, taskId: id, parentInstanceId: null }
      })
      const { wrapper } = await mountWithCard()

      expect(banner(wrapper).attributes('text')).toBe('Opmerkingen bij vragen die nu niet getoond worden')
      expect(banner(wrapper).findAll('nldd-button').map((b) => [b.attributes('text'), b.attributes('accessible-label')]))
        .toEqual([
          ['Vraag 2.2', 'Opmerkingen bij: Vraag 2.2'],
          ['Vraag 2.3', 'Opmerkingen bij: Vraag 2.3'],
        ])
      wrapper.unmount()
    })

    it('falls back to the field id for a question the schema no longer has', async () => {
      setThreads('7.7')
      taskStore.getInstanceById.mockReturnValue(null)
      taskStore.getTaskByIdFromNamespace.mockReturnValue(null)
      const { wrapper } = await mountWithCard()

      expect(banner(wrapper).get('nldd-button').attributes('text')).toBe('7.7')
      wrapper.unmount()
    })

    it('opens the comments of a hidden question at its button in the notice', async () => {
      setThreads('2.2')
      shouldShowTask.mockReturnValue(false)
      const { wrapper, card } = await mountWithCard()
      const button = banner(wrapper).get('nldd-button')

      await button.trigger('click')
      await nextTick()

      expect(cardStub()!.getAttribute('data-field')).toBe('2.2')
      expect(cardStub()!.getAttribute('data-question')).toBe('Vraag 2.2')
      expect(card.anchorElement).toBe(button.element)
      expect(card.getAttribute('accessible-label')).toBe('Opmerkingen bij: Vraag 2.2')
      wrapper.unmount()
    })
  })

  it('forgets unsent comment drafts when the editor closes', async () => {
    const { wrapper } = await mountWithCard()
    keepCommentDraft('2.1', {
      newComment: 'Half af', anchor: null, replyingTo: null, replyBody: '', editingId: null, editBody: '',
    })

    wrapper.unmount()

    expect(takeCommentDraft('2.1')).toBeUndefined()
  })

  it('ignores a click on a mark in a field that has no button', async () => {
    const { wrapper, card } = await mountWithCard()
    buttonFor.mockReturnValue(undefined)

    anchorsHolder.onAnnotationClick!('2.1')
    await nextTick()
    await nextTick()

    expect(cardStub()).toBeNull()
    expect(card.show).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('AssessmentEditor — inline name editing', () => {
  function nameField(wrapper: Awaited<ReturnType<typeof mountEditor>>) {
    return wrapper.find('nldd-form-field nldd-text-field')
  }

  function setNameFieldValue(wrapper: Awaited<ReturnType<typeof mountEditor>>, value: string) {
    nameField(wrapper).element.dispatchEvent(new CustomEvent('input', { detail: { value } }))
  }

  it('enters edit mode on owner heading click and shows the current custom part', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    const input = nameField(wrapper)
    expect(input.exists()).toBe(true)
    expect(input.attributes('value')).toBe('Oud')
    expect(wrapper.find('nldd-form-field').attributes('label')).toBe('Naam van deze DPIA')
    wrapper.unmount()
  })

  it('uses the full name as the edit value when there is no type prefix', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'Zonder prefix' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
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
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    vm.nameInput = fakeHost
    await vm.startEditName()
    expect(fakeHost.focus).toHaveBeenCalled()
    expect(fakeHost.shadowRoot.querySelector).toHaveBeenCalledWith('input')
    expect(select).toHaveBeenCalled()
    wrapper.unmount()
  })

  it('gives a viewer no way into edit mode', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'viewer' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    expect(wrapper.find('nldd-menu-item[text="Naam bewerken"]').exists()).toBe(false)
    expect(nameField(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  it('cancels editing without saving via Escape', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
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
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    const cancelBtn = wrapper
      .findAll('nldd-button-group nldd-button')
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
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    setNameFieldValue(wrapper, 'Nieuw')
    await nextTick()
    await nameField(wrapper).trigger('keydown.enter')
    await flushPromises()
    expect(assessmentsApi.rename).toHaveBeenCalledWith('a1', 'DPIA: Nieuw')
    expect(wrapper.find('nldd-title > h1').text()).toBe('DPIA: Nieuw')
    wrapper.unmount()
  })

  it('falls back to target.value when the input event carries no detail', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    assessmentsApi.rename.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Fallback' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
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
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    setNameFieldValue(wrapper, '   ')
    await nextTick()
    const saveBtn = wrapper
      .findAll('nldd-button-group nldd-button')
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
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    const saveBtn = wrapper
      .findAll('nldd-button-group nldd-button')
      .find((b) => b.attributes('text') === 'Opslaan')!
    await saveBtn.trigger('click')
    await flushPromises()
    expect(assessmentsApi.rename).not.toHaveBeenCalled()
    expect(nameField(wrapper).exists()).toBe(false)
    wrapper.unmount()
  })

  // The menu item that opened the field sits in the toolbar's own overflow
  // menu, so focus goes to the heading with the name.
  it.each([
    ['cancelling', 'Annuleer'],
    ['saving', 'Opslaan'],
  ])('returns focus to the name heading after %s', async (_name, buttonText) => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    setNameFieldValue(wrapper, 'Nieuw')
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    await wrapper.findAll('nldd-button-group nldd-button')
      .find((b) => b.attributes('text') === buttonText)!.trigger('click')
    await flushPromises()
    expect(focus.mock.contexts).toContain(wrapper.get('nldd-title > h1').element)
    focus.mockRestore()
    wrapper.unmount()
  })

  it('reports a failed rename and keeps the field open with what was typed', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    assessmentsApi.rename.mockRejectedValueOnce(new Error('netwerkfout'))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    setNameFieldValue(wrapper, 'Nieuw')
    await nextTick()
    await nameField(wrapper).trigger('keydown.enter')
    await flushPromises()

    expect(nameField(wrapper).attributes('value')).toBe('Nieuw')
    const toast = inBody('nldd-notification')
    // critical: announced as an alert and left up until it is dealt with.
    expect(toast.attributes('variant')).toBe('critical')
    expect(toast.attributes('duration')).toBe('0')
    expect(toast.attributes('text')).toBe('De naam is niet opgeslagen. Probeer het opnieuw.')

    // Saving again clears the report along with the field.
    assessmentsApi.rename.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Nieuw' }))
    await nameField(wrapper).trigger('keydown.enter')
    await flushPromises()
    expect(nameField(wrapper).exists()).toBe(false)
    expect(inBody('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('leaves a notice about something else up when the edit ends', async () => {
    assessmentsApi.get.mockResolvedValueOnce(makeAssessment({ role: 'owner', name: 'DPIA: Oud' }))
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string) => void }
    await wrapper.find('nldd-menu-item[text="Naam bewerken"]').trigger('select')
    await nextTick()
    vm.showSyncToast('Bijgewerkt door een collega')
    await nameField(wrapper).trigger('keydown.escape')
    await flushPromises()
    expect(inBody('nldd-notification').attributes('text')).toBe('Bijgewerkt door een collega')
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

  it('triggers the PDF, JSON and Markdown exports, each naming the version it was made from', async () => {
    schemaStore.isInitialized = true
    const stamp = { version: 12, versionHash: 'a3f9c2e1b07d4c55e1f0a9d8c7b6a5948372615049382716a5b4c3d2e1f00918' }
    sync.versionForExport.mockResolvedValue({ stamp })
    const wrapper = await mountEditor()

    select(menuItem(wrapper, 'Download als PDF')!)
    await flushPromises()
    expect(written).toHaveBeenCalledWith('pdf', stamp)

    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()
    expect(written).toHaveBeenCalledWith('json', stamp)

    select(menuItem(wrapper, 'Download als Markdown')!)
    await flushPromises()
    expect(written).toHaveBeenCalledWith('markdown', stamp)

    expect(sync.versionForExport).toHaveBeenCalledTimes(3)
    expect(sync.versionForExport).toHaveBeenCalledWith(expect.any(AbortSignal), expect.any(Function))
    expect(inBody('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    ['unsaved', 'Je laatste wijzigingen zijn nog niet opgeslagen. Ze staan wel in de export.'],
    ['unanswered', 'De server gaf niet op tijd antwoord. Probeer het later opnieuw.'],
    ['failed', 'Het versienummer kon niet worden opgehaald. Probeer het later opnieuw.'],
    ['behind', 'Dit assessment is intussen ergens anders gewijzigd. Die wijziging staat niet in de export.'],
    ['reload', 'Dit assessment is ergens anders gewijzigd. Je ziet dat pas als je de pagina opnieuw laadt. Exporteer daarna nog een keer.'],
    ['changed', 'Er wordt nu veel gewijzigd in dit assessment. Probeer het straks opnieuw.'],
    ['none', 'Er is nog geen versie met precies deze inhoud. Na de volgende wijziging in dit assessment staat het versienummer er wel in.'],
  ])('still exports when no version can be named (%s), and says why', async (reason, why) => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockResolvedValue({ reason })
    const wrapper = await mountEditor()

    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()

    expect(written).toHaveBeenCalledWith('json', undefined)
    const notice = inBody('nldd-notification')
    expect(notice.attributes('text')).toBe('Deze export heeft geen versienummer')
    expect(notice.attributes('supporting-text')).toBe(why)
    expect(notice.attributes('variant')).toBe('warning')
    wrapper.unmount()
  })

  it('still exports when finding the version fails outright', async () => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockRejectedValue(new Error('boom'))
    const wrapper = await mountEditor()

    select(menuItem(wrapper, 'Download als PDF')!)
    await flushPromises()

    expect(written).toHaveBeenCalledWith('pdf', undefined)
    expect(inBody('nldd-notification').attributes('supporting-text'))
      .toBe('Het versienummer kon niet worden opgehaald. Probeer het later opnieuw.')
    wrapper.unmount()
  })

  it('does not wait longer than five seconds for a server that does not answer, and stops the search then', async () => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockReturnValue(new Promise(() => {}))
    const wrapper = await mountEditor()
    vi.useFakeTimers()
    try {
      select(menuItem(wrapper, 'Download als Markdown')!)
      await vi.advanceTimersByTimeAsync(4_999)
      const search = sync.versionForExport.mock.calls[0][0] as AbortSignal
      expect(written).not.toHaveBeenCalled()
      expect(search.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      expect(written).toHaveBeenCalledWith('markdown', undefined)
      expect(search.aborted).toBe(true)
      expect(inBody('nldd-notification').attributes('supporting-text'))
        .toBe('De server gaf niet op tijd antwoord. Probeer het later opnieuw.')
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })

  it('takes the notice of an earlier export away when the next one names its version', async () => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockResolvedValueOnce({ reason: 'failed' })
    const wrapper = await mountEditor()
    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()
    expect(inBody('nldd-notification').exists()).toBe(true)

    sync.versionForExport.mockResolvedValueOnce({ stamp: { version: 3, versionHash: 'f'.repeat(64) } })
    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()

    expect(inBody('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  type ToastVm = { showSyncToast: (m: string, a?: () => void, o?: { kind?: 'failure'; actionLabel?: string }) => void }
  const STAMPED = { stamp: { version: 3, versionHash: 'f'.repeat(64) } }
  // The search reports a change of a colleague it took over, as the real one does.
  const takingOver = async (_signal: AbortSignal, onTakeOver: () => void) => {
    onTakeOver()
    return STAMPED
  }

  it('says the information was updated when the export takes a change of a colleague over', async () => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockImplementation(takingOver)
    const wrapper = await mountEditor()

    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()

    expect(inBody('nldd-notification').attributes('text')).toBe('Informatie bijgewerkt')
    expect(written).toHaveBeenCalledWith('json', STAMPED.stamp)
    wrapper.unmount()
  })

  it('puts that message in the place of the [Bijwerken] prompt for the change it took over', async () => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockImplementation(takingOver)
    const wrapper = await mountEditor()
    const update = vi.fn()
    ;(wrapper.vm as unknown as ToastVm).showSyncToast('Een collega heeft een wijziging gemaakt', update)
    await nextTick()

    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()

    const notices = new DOMWrapper(document.body).findAll('nldd-notification')
    expect(notices.map((notice) => notice.attributes('text'))).toEqual(['Informatie bijgewerkt'])
    expect(notices[0].find('nldd-button').exists()).toBe(false)
    wrapper.unmount()
  })

  it('leaves the [Bijwerken] prompt when the export took nothing over', async () => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockResolvedValue(STAMPED)
    const wrapper = await mountEditor()
    ;(wrapper.vm as unknown as ToastVm).showSyncToast('Een collega heeft een wijziging gemaakt', vi.fn())
    await nextTick()

    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()

    expect(inBody('nldd-notification').attributes('text')).toBe('Een collega heeft een wijziging gemaakt')
    wrapper.unmount()
  })

  it('leaves a failure that offers a retry in place, also when the export took a change over', async () => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockImplementation(takingOver)
    const wrapper = await mountEditor()
    ;(wrapper.vm as unknown as ToastVm).showSyncToast('Opslaan lukt even niet', vi.fn(), { kind: 'failure', actionLabel: 'Opnieuw proberen' })
    await nextTick()

    select(menuItem(wrapper, 'Download als JSON')!)
    await flushPromises()

    expect(inBody('nldd-notification').attributes('text')).toBe('Opslaan lukt even niet')
    wrapper.unmount()
  })

  const notices = () => new DOMWrapper(document.body).findAll('nldd-notification').map((notice) => notice.attributes('text'))

  // The version holds everything that is stored, and the form shows a part of it.
  describe('of a version that also holds an answer to a question that is not shown', () => {
    const LEFT_OUT = 'Deze versie bevat ook antwoorden op vragen die niet meer getoond worden. Die staan niet in de export.'

    beforeEach(() => {
      schemaStore.isInitialized = true
      sync.versionForExport.mockResolvedValue(STAMPED)
      answerStore.answers = { dpia: { '1.1': { value: 'Voorstel' }, '2.1.7[0]': { value: 'Een toelichting' } } }
      taskStore.getInstanceById.mockImplementation((id: string) => ({ id, taskId: id.replace(/\[\d+\]$/, '') }))
      shouldShowTask.mockImplementation(((taskId: string) => taskId !== '2.1.7') as () => boolean)
    })

    afterEach(() => {
      taskStore.getInstanceById.mockReset()
      shouldShowTask.mockReset().mockReturnValue(true)
    })

    it.each(['PDF', 'JSON', 'Markdown'])('says that the %s file does not have it', async (format) => {
      const wrapper = await mountEditor()

      select(menuItem(wrapper, `Download als ${format}`)!)
      await flushPromises()

      const notice = inBody('nldd-notification')
      expect(notice.attributes('text')).toBe('Niet alles uit versie 3 staat in de export')
      expect(notice.attributes('supporting-text')).toBe(LEFT_OUT)
      expect(notice.attributes('variant')).toBe('accent')
      wrapper.unmount()
    })

    it('says nothing when that answer was emptied', async () => {
      answerStore.answers = { dpia: { '1.1': { value: 'Voorstel' }, '2.1.7[0]': { value: '' } } }
      const wrapper = await mountEditor()

      select(menuItem(wrapper, 'Download als PDF')!)
      await flushPromises()

      expect(notices()).toEqual([])
      wrapper.unmount()
    })

    it.each([
      ['PDF', ['Niet alles uit versie 3 staat in de export']],
      ['JSON', []],
    ])('knows whether the %s file has an answer to a question the form does not have', async (format, expected) => {
      answerStore.answers = { dpia: { '1.1': { value: 'Voorstel' }, '99.1': { value: 'Oud antwoord' } } }
      taskStore.getInstanceById.mockImplementation((id: string) => (id === '1.1' ? { id, taskId: id } : undefined))
      const wrapper = await mountEditor()

      select(menuItem(wrapper, `Download als ${format}`)!)
      await flushPromises()

      expect(notices()).toEqual(expected)
      wrapper.unmount()
    })
  })

  it('shows after a second that a download from the menu is on its way, until the file is there', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    vi.useFakeTimers()
    try {
      const search = searching()
      select(menuItem(wrapper, 'Download als JSON')!)
      await vi.advanceTimersByTimeAsync(999)
      expect(notices()).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(notices()).toEqual(['Export wordt voorbereid'])
      // It stays for as long as the wait does.
      await vi.advanceTimersByTimeAsync(3_900)
      expect(notices()).toEqual(['Export wordt voorbereid'])

      await search.found()
      expect(notices()).toEqual([])
      expect(written).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })

  // The version is being looked up: the test decides when it is found.
  function searching() {
    let found!: (version: unknown) => void
    sync.versionForExport.mockReturnValue(new Promise((resolve) => { found = resolve }))
    return { found: async (version: unknown = STAMPED) => { found(version); await flushPromises() } }
  }

  it('writes no file for someone who left the editor while the version was looked up', async () => {
    schemaStore.isInitialized = true
    const search = searching()
    const wrapper = await mountEditor()
    select(menuItem(wrapper, 'Download als PDF')!)
    await flushPromises()

    wrapper.unmount()
    await search.found({ reason: 'behind' })

    expect(written).not.toHaveBeenCalled()
    expect(inBody('nldd-notification').exists()).toBe(false)
    expect((sync.versionForExport.mock.calls[0][0] as AbortSignal).aborted).toBe(true)
  })

  it('writes no file when the form holds another assessment by the time the version is found', async () => {
    schemaStore.isInitialized = true
    const search = searching()
    const wrapper = await mountEditor()
    select(menuItem(wrapper, 'Download als PDF')!)
    await flushPromises()

    sync.ownsStores.mockReturnValue(false)
    await search.found()

    expect(written).not.toHaveBeenCalled()
    expect(inBody('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([500, 1_500])('writes no file after five seconds either, and shows nothing, for someone who left after %d ms', async (left) => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockReturnValue(new Promise(() => {}))
    const wrapper = await mountEditor()
    vi.useFakeTimers()
    try {
      select(menuItem(wrapper, 'Download als PDF')!)
      await vi.advanceTimersByTimeAsync(left)
      wrapper.unmount()
      await vi.advanceTimersByTimeAsync(600)
      expect(inBody('nldd-notification').exists()).toBe(false)
      await vi.advanceTimersByTimeAsync(5_000)

      expect(written).not.toHaveBeenCalled()
      expect(inBody('nldd-notification').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves that notice alone when the menu is used again while the first export waits', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    vi.useFakeTimers()
    try {
      const search = searching()
      select(menuItem(wrapper, 'Download als JSON')!)
      await vi.advanceTimersByTimeAsync(1_000)
      const notice = inBody('nldd-notification').element
      select(menuItem(wrapper, 'Download als PDF')!)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(inBody('nldd-notification').element).toBe(notice)

      await search.found()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(notices()).toEqual([])
      expect(written.mock.calls).toEqual([['json', STAMPED.stamp]])
    } finally {
      vi.useRealTimers()
    }
    wrapper.unmount()
  })

  type Provided = { prepareExport(format: string): Promise<{ stamp?: unknown; report?: () => void } | null>; flushSave: unknown }
  const provided = (wrapper: Awaited<ReturnType<typeof mountEditor>>) =>
    (wrapper.findComponent({ name: 'Form' }).vm.$ as unknown as { provides: Record<symbol, Provided> })
      .provides[PERSISTENCE_KEY as symbol]

  it('gives the export button of the form itself the same version', async () => {
    schemaStore.isInitialized = true
    const stamp = { version: 12, versionHash: 'a'.repeat(64) }
    sync.versionForExport.mockResolvedValue({ stamp })
    const wrapper = await mountEditor()

    expect(await provided(wrapper).prepareExport('json')).toEqual({ stamp })
    expect(provided(wrapper).flushSave).toBeTypeOf('function')
    wrapper.unmount()
  })

  // Whether the file can be made is only known later, and there is nothing to
  // say about the version of a file that is not there.
  it.each([
    ['that names no version', { reason: 'failed' }, 'Deze export heeft geen versienummer'],
    ['that leaves an answer out', STAMPED, 'Niet alles uit versie 3 staat in de export'],
  ])('leaves it to the form when to show the notice about a file %s', async (_what, found, notice) => {
    schemaStore.isInitialized = true
    sync.versionForExport.mockResolvedValue(found)
    answerStore.answers = { dpia: { '1.1': { value: 'Voorstel' } } }
    shouldShowTask.mockReturnValue(false)
    const wrapper = await mountEditor()

    const prepared = await provided(wrapper).prepareExport('pdf')
    expect(notices()).toEqual([])

    prepared!.report!()
    expect(notices()).toEqual([notice])
    wrapper.unmount()
  })

  it('tells the form to write no file for someone who has left', async () => {
    schemaStore.isInitialized = true
    const search = searching()
    const wrapper = await mountEditor()

    const preparing = provided(wrapper).prepareExport('json')
    wrapper.unmount()
    await search.found()

    expect(await preparing).toBeNull()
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
    expect(inBody('nldd-notification').exists()).toBe(true)

    conflictState.active = true
    await nextTick()
    expect(inBody('nldd-notification').exists()).toBe(false)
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
    expect(inBody('nldd-notification').exists()).toBe(true)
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
    const toast = inBody('nldd-notification')
    expect(toast.attributes('duration')).toBe('3000')
    expect(inBody('nldd-notification nldd-button').exists()).toBe(false)

    await toast.trigger('dismiss')
    await nextTick()
    expect(inBody('nldd-notification').exists()).toBe(false)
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
    expect(inBody('nldd-notification').attributes('text')).toBe('Tweede')
    wrapper.unmount()
  })

  it('dismisses the toast via the action button (action present)', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const action = vi.fn()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Met actie', action)
    await nextTick()
    const toast = inBody('nldd-notification')
    expect(toast.attributes('variant')).toBe('accent')
    expect(toast.attributes('duration')).toBe('0')
    const actionBtn = inBody('nldd-notification nldd-button')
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
    await inBody('nldd-notification').trigger('dismiss')
    await nextTick()
    expect(inBody('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('shows a second message after the first, in place of it', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string, a?: () => void) => void }
    vm.showSyncToast('Eerste')
    await nextTick()
    const first = inBody('nldd-notification').element
    vm.showSyncToast('Tweede')
    await nextTick()
    expect(first.isConnected).toBe(false)
    expect(document.body.querySelectorAll('nldd-notification')).toHaveLength(1)
    expect(inBody('nldd-notification').attributes('text')).toBe('Tweede')
    wrapper.unmount()
  })

  it('takes its notification along when it unmounts', async () => {
    schemaStore.isInitialized = true
    const wrapper = await mountEditor()
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string) => void }
    vm.showSyncToast('Geen verbinding')
    await nextTick()
    const toast = inBody('nldd-notification').element

    wrapper.unmount()

    expect(toast.isConnected).toBe(false)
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
    expect(inBody('nldd-notification').exists()).toBe(false)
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
    // The task store resolves each field id to its root; two fields in one
    // section count once, and a resolved (count 0) entry is ignored.
    const roots: Record<string, string> = {
      '1.1': '1.0',
      '1.2[0]': '1.0',
      'completed.5': '5',
      '9.9': '9',
    }
    taskStore.getRootTaskId.mockImplementation((id: string) => roots[id])
    collaborationStore.unresolvedCountByField = new Map<string, number>([
      ['1.1', 1],
      ['1.2[0]', 3],
      ['completed.5', 2],
      ['9.9', 0],
    ])
    const wrapper = await mountEditor()
    const commented = wrapper.findComponent({ name: 'Form' }).props('commentedRootTaskIds') as string[]
    expect([...commented].sort()).toEqual(['1.0', '5'])
    expect(taskStore.getRootTaskId).not.toHaveBeenCalledWith('9.9')
    wrapper.unmount()
  })
})

describe('AssessmentEditor - colleagues in the assessment', () => {
  const noor = { id: 'u-noor', name: 'Noor de Vries', places: [] }
  const ali = { id: 'u-ali', name: 'Ali Yılmaz', places: [] }
  const sam = { id: 'u-sam', name: 'Sam Jansen', places: [] }
  const ROW = 'nldd-container[min-height]'
  const BUTTON = 'nldd-button[start-icon="person-2"]'

  // Unmounted after every test, also one that failed halfway: a mounted editor
  // left behind keeps reacting to the shared mocks of the tests after it.
  const mounted: Array<ReturnType<typeof mount>> = []
  async function open(props: { assessmentId?: string } = {}) {
    const wrapper = await mountEditor(props)
    mounted.push(wrapper)
    return wrapper
  }

  beforeEach(() => {
    schemaStore.isInitialized = true
  })

  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
  })

  it('opens the live connection for this assessment once it has loaded', async () => {
    await open({ assessmentId: 'a-42' })
    expect(useLivePresence).toHaveBeenCalledExactlyOnceWith('a-42', expect.anything())
    expect(livePresence.connect).toHaveBeenCalledTimes(1)
  })

  // Who can only read is shown at a step and not at a field.
  it.each([
    ['owner', false],
    ['editor', false],
    ['commenter', true],
    ['viewer', true],
  ])('tells the live connection whether a %s can only read the answers', async (role, readonly) => {
    assessmentsApi.get.mockResolvedValue(makeAssessment({ role }))
    await open()
    expect(useLivePresence.mock.calls[0][1].value).toBe(readonly)
  })

  it('does not connect while the assessment is still loading', async () => {
    let resolveGet!: (assessment: ReturnType<typeof makeAssessment>) => void
    assessmentsApi.get.mockReturnValueOnce(new Promise((resolve) => { resolveGet = resolve }))
    mounted.push(mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs } }))
    await flushPromises()
    expect(livePresence.connect).not.toHaveBeenCalled()

    resolveGet(makeAssessment())
    await vi.waitFor(() => expect(livePresence.connect).toHaveBeenCalledTimes(1))
  })

  it('does not connect when the assessment could not be loaded', async () => {
    assessmentsApi.get.mockRejectedValueOnce(new Error('Kapot'))
    await open()
    expect(livePresence.connect).not.toHaveBeenCalled()
  })

  it('does not connect when the editor is left while the comments load', async () => {
    let resolveLoad!: () => void
    collaborationStore.load.mockReturnValueOnce(new Promise<void>((resolve) => { resolveLoad = resolve }))
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs } })
    await flushPromises()

    wrapper.unmount()
    resolveLoad()
    await flushPromises()

    expect(livePresence.connect).not.toHaveBeenCalled()
  })

  it.each(['owner', 'editor', 'commenter', 'viewer'])('connects for a %s as well', async (role) => {
    assessmentsApi.get.mockResolvedValue(makeAssessment({ role }))
    await open()
    expect(livePresence.connect).toHaveBeenCalledTimes(1)
  })

  it('tells the connection when the form has started', async () => {
    const wrapper = await open()
    expect(livePresence.formStarted).not.toHaveBeenCalled()
    wrapper.findComponent({ name: 'Form' }).vm.$emit('started')
    expect(livePresence.formStarted).toHaveBeenCalledTimes(1)
  })

  it('keeps the row under the title in place while nobody else is there', async () => {
    livePresence.enabled = true
    const wrapper = await open()

    const row = wrapper.get(ROW)
    expect(row.element.children).toHaveLength(0)
    expect(wrapper.find('nldd-avatar').exists()).toBe(false)
    // Below the title, in the header of the form.
    expect(wrapper.get('.form-stub h1').element.compareDocumentPosition(row.element) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy()
  })

  it('names the others in that row, two by name and the rest as a number', async () => {
    livePresence.enabled = true
    livePresence.people.value = [ali, noor]
    const wrapper = await open()

    const button = wrapper.get(`${ROW} ${BUTTON}`)
    expect(button.attributes('text')).toBe('Ook aanwezig: Ali Yılmaz en Noor de Vries')

    livePresence.people.value = [ali, noor, sam]
    await nextTick()
    expect(button.attributes('text')).toBe('Ook aanwezig: Ali Yılmaz, Noor de Vries en 1 andere')
  })

  it('lists everyone behind that button, by full name', async () => {
    // The real element keeps `name` as a property and does not reflect it.
    customElements.define('nldd-avatar', class extends HTMLElement { name = '' })
    livePresence.enabled = true
    livePresence.people.value = [ali, noor, sam]
    const wrapper = await open()

    const list = wrapper.get(`${BUTTON} > nldd-popover[slot="popup"]`)
    expect(list.attributes('accessible-label')).toBe('Ook aanwezig')
    expect(list.findAll('nldd-list-item').map((row) => row.text())).toEqual(['Ali Yılmaz', 'Noor de Vries', 'Sam Jansen'])
    // The name as an attribute: the avatar takes its initials from there, and
    // it is decoration beside the name in words.
    expect(list.findAll('nldd-avatar').map((avatar) => avatar.element.getAttribute('name')))
      .toEqual(['Ali Yılmaz', 'Noor de Vries', 'Sam Jansen'])
    expect(list.findAll('nldd-avatar').every((avatar) => avatar.element.hasAttribute('decorative'))).toBe(true)
  })

  it('follows who comes and goes without replacing the row', async () => {
    livePresence.enabled = true
    const wrapper = await open()
    const row = wrapper.get(ROW).element

    livePresence.people.value = [noor]
    await nextTick()
    expect(wrapper.get(BUTTON).attributes('text')).toBe('Ook aanwezig: Noor de Vries')
    expect(wrapper.get(ROW).element).toBe(row)

    livePresence.people.value = []
    await nextTick()
    expect(wrapper.find(BUTTON).exists()).toBe(false)
    expect(wrapper.get(ROW).element).toBe(row)
  })

  // Taking the control away with the last colleague would take the keyboard
  // focus with it, and with it the reader's place on the page.
  it('keeps the button while it has the focus when the last colleague leaves, and lets it go after', async () => {
    livePresence.enabled = true
    livePresence.people.value = [noor]
    const wrapper = await open()
    const button = wrapper.get(BUTTON)

    await button.trigger('focusin')
    livePresence.people.value = []
    await nextTick()
    expect(wrapper.get(BUTTON).element).toBe(button.element)
    expect(button.attributes('text')).toBe('Ook aanwezig: niemand')
    expect(button.find('nldd-list').exists()).toBe(false)
    expect(button.get('nldd-popover nldd-text').text()).toBe('Er is nu niemand anders aanwezig.')

    await button.trigger('focusout')
    expect(wrapper.find(BUTTON).exists()).toBe(false)
  })

  it('keeps the button while its list is open, and lets it go when the list closes', async () => {
    livePresence.enabled = true
    livePresence.people.value = [noor]
    const wrapper = await open()
    const button = wrapper.get(BUTTON)

    await button.get('nldd-popover').trigger('open')
    livePresence.people.value = []
    await nextTick()
    expect(wrapper.get(BUTTON).element).toBe(button.element)
    expect(button.get('nldd-popover nldd-text').text()).toBe('Er is nu niemand anders aanwezig.')

    // The component sends its close without bubbling.
    button.get('nldd-popover').element.dispatchEvent(new Event('close'))
    await nextTick()
    expect(wrapper.find(BUTTON).exists()).toBe(false)
  })

  it('keeps it when the list closes and the focus comes back to the button', async () => {
    livePresence.enabled = true
    livePresence.people.value = [noor]
    const wrapper = await open()
    const button = wrapper.get(BUTTON)
    await button.get('nldd-popover').trigger('open')
    livePresence.people.value = []

    button.get('nldd-popover').element.dispatchEvent(new Event('close'))
    await button.trigger('focusin')
    expect(wrapper.get(BUTTON).element).toBe(button.element)

    await button.trigger('focusout')
    expect(wrapper.find(BUTTON).exists()).toBe(false)
  })

  it('keeps it through a move of the focus from the button into its list', async () => {
    livePresence.enabled = true
    livePresence.people.value = [noor]
    const wrapper = await open()
    const button = wrapper.get(BUTTON)
    await button.trigger('focusin')
    livePresence.people.value = []
    await nextTick()

    button.element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    button.get('nldd-popover').element.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    await nextTick()
    expect(wrapper.get(BUTTON).element).toBe(button.element)
  })

  it('keeps it while the reader is in another window, where the focus stays on the button', async () => {
    livePresence.enabled = true
    livePresence.people.value = [noor]
    const wrapper = await open()
    const button = wrapper.get(BUTTON)
    await button.trigger('focusin')
    livePresence.people.value = []

    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    await button.trigger('focusout')
    expect(wrapper.get(BUTTON).element).toBe(button.element)

    hasFocus.mockReturnValue(true)
    await button.trigger('focusout')
    expect(wrapper.find(BUTTON).exists()).toBe(false)
    hasFocus.mockRestore()
  })

  it('shows the names again when a colleague comes back while it was kept', async () => {
    livePresence.enabled = true
    livePresence.people.value = [noor]
    const wrapper = await open()
    const button = wrapper.get(BUTTON)
    await button.trigger('focusin')
    livePresence.people.value = []
    await nextTick()

    livePresence.people.value = [ali]
    await nextTick()
    expect(wrapper.get(BUTTON).element).toBe(button.element)
    expect(button.attributes('text')).toBe('Ook aanwezig: Ali Yılmaz')
    expect(button.findAll('nldd-list-item').map((row) => row.text())).toEqual(['Ali Yılmaz'])
    expect(button.find('nldd-popover nldd-text').exists()).toBe(false)
  })

  it('takes a name with markup as text', async () => {
    livePresence.enabled = true
    livePresence.people.value = [{ id: 'u-x', name: '<img src=x onerror=alert(1)> **vet**', places: [] }]
    const wrapper = await open()

    expect(wrapper.get(BUTTON).attributes('text'))
      .toBe('Ook aanwezig: <img src=x onerror=alert(1)> **vet**')
    const row = wrapper.get('nldd-popover[slot="popup"] nldd-list-item')
    expect(row.get('nldd-text-cell p').text()).toBe('<img src=x onerror=alert(1)> **vet**')
    expect(row.find('img, strong, b').exists()).toBe(false)
  })

  it('hands Form who is in which step', async () => {
    livePresence.enabled = true
    livePresence.presentInRootTasks.value = { '2': ['Noor de Vries'] }
    const wrapper = await open()
    const form = wrapper.findComponent({ name: 'Form' })
    expect(form.props('presentInRootTasks')).toEqual({ '2': ['Noor de Vries'] })

    livePresence.presentInRootTasks.value = { '2': ['Noor de Vries'], '3': ['Ali Yılmaz'] }
    await nextTick()
    expect(form.props('presentInRootTasks')).toEqual({ '2': ['Noor de Vries'], '3': ['Ali Yılmaz'] })
  })

  it('says who came or went in a polite live region that is always there', async () => {
    livePresence.enabled = true
    const wrapper = await open()
    const region = wrapper.get('p[role="status"][aria-live="polite"]')
    expect(region.classes()).toContain('sr-only')
    expect(region.text()).toBe('')

    livePresence.announcement.value = 'Noor de Vries is nu ook aanwezig.'
    await nextTick()
    expect(region.text()).toBe('Noor de Vries is nu ook aanwezig.')
    expect(wrapper.get('p[role="status"][aria-live="polite"]').element).toBe(region.element)
  })

  it('has nothing of this with the switch off', async () => {
    livePresence.people.value = [noor]
    livePresence.presentInRootTasks.value = { '2': ['Noor de Vries'] }
    const wrapper = await open()

    expect(wrapper.find('p[role="status"][aria-live="polite"]').exists()).toBe(false)
    expect(wrapper.find(ROW).exists()).toBe(false)
    expect(wrapper.find(BUTTON).exists()).toBe(false)
    expect(wrapper.find('nldd-avatar').exists()).toBe(false)
    // Without it the form reserves no place in the rows of the step list.
    expect(wrapper.findComponent({ name: 'Form' }).props('presentInRootTasks')).toBeUndefined()
  })
})

describe('AssessmentEditor - changes announced over the live connection', () => {
  let wrapper: Awaited<ReturnType<typeof mountEditor>>

  beforeEach(async () => {
    wrapper = await mountEditor()
  })

  afterEach(() => {
    wrapper.unmount()
  })

  async function announce(signal: Record<string, unknown>): Promise<void> {
    const [type, listener] = livePresence.onSignal.mock.calls[0]
    expect(type).toBe('changed')
    listener({ type: 'changed', ...signal })
    await flushPromises()
  }

  it('fetches soon when a colleague placed a comment', async () => {
    await announce({})
    expect(collaborationStore.pollSoon).toHaveBeenCalledTimes(1)
  })

  it('fetches soon when a colleague saved a newer revision', async () => {
    sync.knownVersion.value = 7
    await announce({ revision: 8 })
    expect(collaborationStore.pollSoon).toHaveBeenCalledTimes(1)
  })

  it('fetches nothing for a save of this tab itself', async () => {
    sync.knownVersion.value = 7
    await announce({ revision: 7 })
    expect(collaborationStore.pollSoon).not.toHaveBeenCalled()
  })

  it('lets a save of its own that is still out finish before it decides', async () => {
    let finishSave!: () => void
    sync.waitForSaveComplete.mockReturnValueOnce(new Promise<void>((resolve) => { finishSave = resolve }))
    sync.knownVersion.value = 7

    await announce({ revision: 8 })
    expect(collaborationStore.pollSoon).not.toHaveBeenCalled()

    sync.knownVersion.value = 8
    finishSave()
    await flushPromises()
    expect(collaborationStore.pollSoon).not.toHaveBeenCalled()
  })

  it.each(['off', 'connecting', 'disconnected', 'refused'] as const)(
    'tells the poll the live connection is not up while it is %s',
    async (state) => {
      livePresence.state.value = 'connected'
      await nextTick()
      expect(collaborationStore.setLiveConnected).toHaveBeenLastCalledWith(true)

      livePresence.state.value = state
      await nextTick()
      expect(collaborationStore.setLiveConnected).toHaveBeenLastCalledWith(false)
    },
  )
})

describe('AssessmentEditor - saving in the document that everybody writes in', () => {
  const docSync = {
    ...sync,
    knownVersion: ref<number | undefined>(4),
    knownUpdatedAt: ref<string | undefined>(undefined),
    handleRemoteChange: vi.fn(),
    saveFailing: ref(false),
    hasUnsavedChanges: ref(false),
  }
  const toCheck = ref<ReadonlySet<string>>(new Set())
  const status = ref({ saved: true, failures: 0, kept: true, stopped: null as string | null })
  const persistence = {
    isUnfit: ref(false),
    conflictState: { active: false, fields: [], resolve: vi.fn() },
    sync: docSync,
    status,
    toCheck,
    checked: vi.fn(),
    saveAppState: vi.fn(),
    hostWrites: { bindText: vi.fn() },
    reopen: vi.fn(),
    giveUp: vi.fn(),
    leftField: vi.fn(),
    close: vi.fn(),
  }
  type Asked = { mayWrite: () => boolean; onForbidden: () => void; tell: (message: string) => void; onOtherAnswer: (id: string) => void }
  const asked = () => openDocument.mock.calls[0][0] as Asked
  const form = (wrapper: VueWrapper) => wrapper.findComponent({ name: 'Form' }).vm as any

  beforeEach(() => {
    persistence.isUnfit.value = false
    status.value = { saved: true, failures: 0, kept: true, stopped: null }
    openDocument.mockResolvedValue({ persistence })
    docSync.handleRemoteChange.mockResolvedValue(
      { backgroundMerged: 0, activeSectionChanges: [], backgroundSectionLabels: [], activeSectionFieldLabels: [], changeId: 0 })
  })

  it('takes the form away when the answers are replaced by some that it cannot show', async () => {
    const wrapper = await mountEditor()
    document.body.append(wrapper.element)
    persistence.isUnfit.value = true
    await flushPromises()
    expect(wrapper.findComponent({ name: 'Form' }).exists()).toBe(false)
    expect(wrapper.get('h1').text()).toBe('De antwoorden zijn vervangen')
    expect(document.activeElement).toBe(wrapper.get('h1').element)
    expect(wrapper.text()).toContain('Wat je nog niet had opgeslagen, blijft bewaard.')
    expect(collaborationStore.stopPolling).toHaveBeenCalled()
    await wrapper.get('nldd-button[text="Opnieuw laden"]').trigger('click')
    expect(reloadPage).toHaveBeenLastCalledWith(true)
    status.value = { ...status.value, kept: false }
    await nextTick()
    expect(wrapper.text()).not.toContain('blijft bewaard')
    await wrapper.get('nldd-button[text="Opnieuw laden"]').trigger('click')
    expect(reloadPage).toHaveBeenLastCalledWith(false)
    wrapper.unmount()
  })

  it('tells that document when somebody leaves a field', async () => {
    const wrapper = await mountEditor()
    wrapper.find('.assessment-editor__form').element.dispatchEvent(new FocusEvent('focusout'))
    expect(persistence.leftField).toHaveBeenCalledOnce()
  })

  it.each(['owner', 'editor'])('gives the form of an %s that document, before it is on screen', async (role) => {
    const loaded = makeAssessment({ role, assessmentType: 'dpia' })
    assessmentsApi.get.mockResolvedValue(loaded)
    let opened!: (outcome: unknown) => void
    openDocument.mockReturnValue(new Promise((resolve) => { opened = resolve }))
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs } })
    await vi.waitFor(() => expect(openDocument).toHaveBeenCalledOnce())
    expect(openDocument).toHaveBeenCalledWith(expect.objectContaining({ assessmentId: 'a1', form: 'dpia', loaded }))
    expect(wrapper.text()).toContain('Assessment laden...')

    opened({ persistence })
    await flushPromises()
    expect(form(wrapper).persistence.saveAppState).toBe(persistence.saveAppState)
    expect(form(wrapper).hostWrites).toBe(persistence.hostWrites)
    wrapper.unmount()
    expect(persistence.close).toHaveBeenCalledOnce()
  })

  it.each(['viewer', 'commenter'])('leaves a %s the ordinary way', async (role) => {
    openDocument.mockResolvedValue(null)
    assessmentsApi.get.mockResolvedValue(makeAssessment({ role }))
    const wrapper = await mountEditor()
    expect(asked().mayWrite()).toBe(false)
    expect(form(wrapper).hostWrites).toBeNull()
  })

  it('saves the ordinary way without it', async () => {
    openDocument.mockResolvedValue(null)
    const wrapper = await mountEditor()
    const ordinary = createApiPersistence.mock.results[0].value
    expect(form(wrapper).persistence.saveAppState).toBe(ordinary.saveAppState)
    expect(form(wrapper).hostWrites).toBeNull()
    form(wrapper).persistence.snapshotBaseline()
    expect(ordinary.snapshotBaseline).toHaveBeenCalledOnce()
  })

  describe('and there is no document', () => {
    const NOT_TOGETHER = 'Samen in hetzelfde antwoord typen kan nu niet in dit assessment. Je antwoorden worden wel opgeslagen.'
    const without = async (reason: string | null) => {
      const handOver = vi.fn()
      openDocument.mockResolvedValue({ persistence: null, reason, handOver })
      return { wrapper: await mountEditor(), handOver }
    }

    it('gives the ordinary save what this tab still had, before that looks for it', async () => {
      const { wrapper, handOver } = await without('no-answer')
      const ordinary = createApiPersistence.mock.results[0].value
      expect(handOver).not.toHaveBeenCalled()
      form(wrapper).persistence.snapshotBaseline()
      expect(handOver).toHaveBeenCalledBefore(ordinary.snapshotBaseline)
    })

    it.each(['no-answer', 'document-unavailable', 'unreadable'])('says so: %s', async (reason) => {
      const { wrapper } = await without(reason)
      expect(inBody('nldd-notification').attributes()).toMatchObject({ text: NOT_TOGETHER, variant: 'accent' })
      wrapper.unmount()
    })

    it.each([null, 'forbidden', 'session'])('says nothing where something else does: %s', async (reason) => {
      await without(reason)
      expect(document.body.textContent + document.body.innerHTML).not.toContain('Samen in hetzelfde antwoord')
    })

    it('offers to load the page again for a newer version', async () => {
      const { wrapper } = await without('reload')
      expect(inBody('nldd-notification').attributes('text'))
        .toBe('Er is een nieuwe versie van Invulhulpen. Laad de pagina opnieuw, je tekst blijft bewaard.')
      wrapper.unmount()
    })
  })

  describe('and it stops', () => {
    const message = () => inBody('nldd-notification').attributes('text')

    it.each([
      ['reload', 'Er is een nieuwe versie van Invulhulpen. Laad de pagina opnieuw, je tekst blijft bewaard.'],
      ['document-unavailable', 'Opslaan lukt nu niet. Laad de pagina opnieuw, je tekst blijft bewaard.'],
    ])('offers to load the page again: %s', async (stopped, text) => {
      const wrapper = await mountEditor()
      status.value = { ...status.value, saved: false, stopped }
      docSync.saveFailing.value = true
      await nextTick()
      expect(message()).toBe(text)
      inBody('nldd-notification nldd-button').trigger('click')
      expect(reloadPage).toHaveBeenCalledExactlyOnceWith(true)
      docSync.saveFailing.value = false
      wrapper.unmount()
    })

    it('asks to copy first when the browser keeps nothing', async () => {
      const wrapper = await mountEditor()
      status.value = { ...status.value, kept: false, stopped: 'reload' }
      await nextTick()
      expect(message()).toBe('Er is een nieuwe versie van Invulhulpen. Je browser heeft geen ruimte om je tekst te bewaren. '
        + 'Kopieer eerst wat je wilt bewaren en laad daarna de pagina opnieuw.')
      inBody('nldd-notification nldd-button').trigger('click')
      expect(reloadPage).toHaveBeenCalledExactlyOnceWith(false)
      wrapper.unmount()
    })

    it('leaves it to the login and to the rights of this person otherwise', async () => {
      await mountEditor()
      status.value = { ...status.value, stopped: 'session' }
      await nextTick()
      expect(document.body.querySelector('nldd-notification')).toBeNull()
    })
  })

  it.each([
    ['says so when somebody else takes away the question that a person is in', true],
    ['leaves that to a form of one person', false],
  ])('%s', async (_what, isShared) => {
    if (!isShared) openDocument.mockResolvedValue(null)
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs }, attachTo: document.body })
    await vi.waitFor(() => expect(wrapper.find('.assessment-editor__form').exists()).toBe(true))
    await flushPromises()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const field = wrapper.get('.assessment-editor__form').element.appendChild(document.createElement('input'))
    field.focus()
    field.remove()
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(100)
    vi.useRealTimers()
    expect(useLeftAnswers().happened.value !== null).toBe(isShared)
    wrapper.unmount()
  })

  it('says without a connection that the tab has to stay open when the browser keeps nothing', async () => {
    const wrapper = await mountEditor()
    docSync.saveFailing.value = true
    status.value = { ...status.value, kept: false }
    await nextTick()
    expect(inBody('nldd-notification').attributes('text')).toBe('Geen verbinding met de server. Opslaan lukt even niet, '
      + 'we proberen het opnieuw. Je browser heeft geen ruimte om je tekst te bewaren. Sluit dit tabblad niet.')
    docSync.saveFailing.value = false
    wrapper.unmount()
  })

  it('lets go of it when the page is gone by the time it is there', async () => {
    let opened!: (outcome: unknown) => void
    openDocument.mockReturnValue(new Promise((resolve) => { opened = resolve }))
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs } })
    await vi.waitFor(() => expect(openDocument).toHaveBeenCalledOnce())
    wrapper.unmount()
    opened({ persistence })
    await flushPromises()
    expect(persistence.close).toHaveBeenCalledOnce()
  })

  it('hears from a poll only of what it does not have', async () => {
    await mountEditor()
    collaborationStore.lastModifiedBySelf = false
    collaborationStore.assessmentVersion = 4
    collaborationStore.assessmentUpdatedAt = '2026-12-27T10:00:00Z'
    await flushPromises()
    expect(docSync.handleRemoteChange).not.toHaveBeenCalled()
    collaborationStore.assessmentVersion = 5
    await flushPromises()
    expect(docSync.handleRemoteChange).toHaveBeenCalledOnce()
    expect(sync.handleRemoteChange).not.toHaveBeenCalled()
  })

  it('says what happened to what somebody did, and that saving keeps failing', async () => {
    const wrapper = await mountEditor()
    asked().tell('De rij is niet toegevoegd.')
    await nextTick()
    expect(inBody('nldd-notification').html()).toContain('De rij is niet toegevoegd.')

    docSync.saveFailing.value = true
    await nextTick()
    expect(inBody('nldd-notification').html()).toContain('Geen verbinding met de server')
    docSync.saveFailing.value = false
    wrapper.unmount()
  })

  it('turns read-only at once when somebody may only read, and says it until that is closed', async () => {
    const wrapper = await mountEditor()
    expect(form(wrapper).contentInert).toBe(false)
    assessmentsApi.get.mockResolvedValue(makeAssessment({ role: 'viewer' }))
    livePresence.session.value = { role: 'viewer' }
    await nextTick()
    expect(form(wrapper).contentInert).toBe(true)
    expect(asked().mayWrite()).toBe(false)
    await flushPromises()
    expect(wrapper.html()).toContain('Je hebt alleen leesrechten')
    expect(inBody('nldd-notification').html()).toContain('Je kunt dit assessment alleen nog lezen.')
    expect(persistence.reopen).toHaveBeenCalled()
  })

  it('takes a notice away that would lie on top of the list of answers', async () => {
    const { isShown } = useLeftAnswers()
    onTestFinished(() => { isShown.value = false })
    const openList = async () => {
      isShown.value = false
      await nextTick()
      isShown.value = true
      await nextTick()
    }
    const wrapper = await mountEditor()
    await openList()
    assessmentsApi.get.mockResolvedValue(makeAssessment({ role: 'viewer' }))
    livePresence.session.value = { role: 'viewer' }
    await flushPromises()
    expect(inBody('nldd-notification').exists()).toBe(true)
    await openList()
    expect(document.querySelector('nldd-notification')).toBeNull()
    asked().tell('Net gebeurd')
    await openList()
    expect(document.querySelector('nldd-notification')).not.toBeNull()
    wrapper.unmount()
  })

  it('closes for somebody who is no member any more, with the answers on the list', async () => {
    const wrapper = mount(AssessmentEditor, { props: { assessmentId: 'a1' }, global: { stubs }, attachTo: document.body })
    mounted.push(wrapper)
    await vi.waitFor(() => expect(wrapper.findComponent({ name: 'Form' }).exists()).toBe(true))
    assessmentsApi.get.mockRejectedValue(new ApiError('Geen toegang', 403))
    asked().onForbidden()
    await flushPromises()
    expect(persistence.giveUp.mock.calls).toEqual([[false]])
    expect(collaborationStore.stopPolling).toHaveBeenCalledOnce()
    expect(wrapper.findComponent({ name: 'Form' }).exists()).toBe(false)
    expect(document.activeElement!.textContent).toBe('Je hebt geen toegang meer tot dit assessment')
    await wrapper.get('nldd-button[text="Naar je projecten"]').trigger('click')
    expect(routerPush).toHaveBeenCalledWith('/projecten')
  })

  it('shows at a question that a colleague changed the answer, and says it', async () => {
    const wrapper = await mountEditor()
    vi.useFakeTimers()
    const row = document.createElement('div')
    row.append(document.createElement('nldd-button'))
    buttonFor.mockReturnValue(row.firstElementChild)
    const label = document.createElement('span')
    label.id = 'label-dpia-2.1'
    label.textContent = 'Wat is het doel?'
    wrapper.get('.assessment-editor__form').element.append(label)
    vi.stubGlobal('CSS', { escape: (text: string) => text.replaceAll('.', '\\.') })
    onTestFinished(() => { vi.unstubAllGlobals() })
    livePresence.peopleAt.mockReturnValue([{ id: 'u-noor', name: 'Noor de Vries' }])
    asked().onOtherAnswer('2.1')
    expect(row.textContent).toBe('Zojuist gewijzigd')
    vi.advanceTimersByTime(3_000)
    await nextTick()
    expect(wrapper.findAll('p[role="status"]').map((region) => region.text()))
      .toContain('Noor de Vries heeft het antwoord gewijzigd bij: Wat is het doel?')
    expect(livePresence.peopleAt).toHaveBeenCalledWith('2.1')
  })

  it('marks an answer to check once the form has started, until somebody says it is right', async () => {
    toCheck.value = new Set(['2.1'])
    // jsdom has no CSS.escape, which finds the question of a field.
    vi.stubGlobal('CSS', { escape: (text: string) => text })
    onTestFinished(() => {
      toCheck.value = new Set()
      vi.unstubAllGlobals()
    })
    taskStore.getRootTaskId.mockReturnValue('2')
    const wrapper = await mountEditor()
    const row = document.createElement('div')
    row.className = 'form-field__footer'
    row.append(document.createElement('nldd-button'))
    wrapper.get('.assessment-editor__form').element.append(row)
    buttonFor.mockReturnValue(row.firstElementChild)
    expect(wrapper.find('.answer-to-check').exists()).toBe(false)

    taskStore.getTaskByIdFromNamespace.mockReturnValue(undefined)
    shouldShowTask.mockReturnValue(false)
    wrapper.findComponent({ name: 'Form' }).vm.$emit('started')
    await nextTick()
    expect(wrapper.find('.answer-to-check').exists()).toBe(false)
    shouldShowTask.mockReturnValue(true)
    toCheck.value = new Set(['2.1'])
    await nextTick()
    expect(wrapper.get('.answer-to-check').element.nextElementSibling).toBe(row)
    expect(inBody('nldd-notification').html()).toContain('Controleer een antwoord')
    taskStore.getTaskByIdFromNamespace.mockReturnValue({ task: 'Persoonsgegevens' })
    toCheck.value = new Set(['2.1', '2.2'])
    await nextTick()
    expect(inBody('nldd-notification').html()).toContain('Persoonsgegevens')
    await wrapper.get('.answer-to-check nldd-button').trigger('click')
    expect(persistence.checked).toHaveBeenCalledWith('2.1')
  })

  it('shows nothing at a question that is not on screen', async () => {
    const wrapper = await mountEditor()
    vi.useFakeTimers()
    buttonFor.mockReturnValue(undefined)
    asked().onOtherAnswer('2.1')
    vi.advanceTimersByTime(3_000)
    await nextTick()
    expect(wrapper.html()).not.toContain('gewijzigd')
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

    const toast = inBody('nldd-notification')
    expect(toast.exists()).toBe(true)
    expect(toast.attributes('text')).toBe("Een collega heeft een wijziging gemaakt in 'Veld A'")

    await inBody('nldd-notification nldd-button').trigger('click')
    await flushPromises()
    await nextTick()
    expect(sync.applyDeferredChanges).toHaveBeenCalledWith(42)
    expect(inBody('nldd-notification').attributes('text')).toBe('Informatie bijgewerkt')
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
    const toast = inBody('nldd-notification')
    expect(toast.attributes('text')).toBe('Een collega heeft 2 wijzigingen gemaakt in deze sectie')

    await inBody('nldd-notification nldd-button').trigger('click')
    await flushPromises()
    await nextTick()
    expect(inBody('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('takes the offer to update away once a refused save has taken the change of the colleague in', async () => {
    collaborationStore.lastModifiedBySelf = false
    sync.handleRemoteChange.mockResolvedValue({
      changeId: 3,
      activeSectionChanges: [{ fieldId: '1.1', newValue: { value: 'x' } }],
      activeSectionFieldLabels: ['Veld A'],
      backgroundMerged: 0,
      backgroundSectionLabels: [],
    })
    const wrapper = await boot()
    collaborationStore.assessmentVersion = 15
    collaborationStore.assessmentUpdatedAt = '2026-04-08T00:00:00Z'
    await flushPromises()
    await nextTick()
    expect(inBody('nldd-notification nldd-button').attributes('text')).toBe('Bijwerken')

    sync.heldBackDropped.value++
    await nextTick()

    expect(inBody('nldd-notification').exists()).toBe(false)
    expect(sync.applyDeferredChanges).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('leaves a notice about something else up when that happens', async () => {
    const wrapper = await boot()
    sync.saveFailing.value = true
    await nextTick()
    expect(inBody('nldd-notification').attributes('variant')).toBe('critical')

    sync.heldBackDropped.value++
    await nextTick()

    expect(inBody('nldd-notification').attributes('variant')).toBe('critical')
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
    expect(inBody('nldd-notification').attributes('text')).toBe("Secties 'Sectie 1' en 'Sectie 2' bijgewerkt door een collega")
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
    expect(inBody('nldd-notification').exists()).toBe(false)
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
  return inBody('nldd-notification').attributes('text') ?? ''
}

function toastAction(wrapper: ReturnType<typeof mount>) {
  return inBody('nldd-notification nldd-button')
}

describe('AssessmentEditor — reporting a stuck save or sync', () => {
  it('shows a toast with a retry action once saving keeps failing', async () => {
    const wrapper = await mountEditor()

    sync.saveFailing.value = true
    await nextTick()

    expect(inBody('nldd-notification').exists()).toBe(true)
    expect(toastText(wrapper)).toContain('Geen verbinding met de server')
    expect(toastText(wrapper)).toContain('Opslaan lukt even niet')
    expect(inBody('nldd-notification').attributes('variant')).toBe('critical')
    expect(toastAction(wrapper).attributes('text')).toBe('Opnieuw proberen')

    // A retry leaves the failure up: if it fails again, saveFailing stays true
    // and nothing would bring the notification back.
    await toastAction(wrapper).trigger('click')
    expect(sync.retrySaveNow).toHaveBeenCalled()
    expect(inBody('nldd-notification').exists()).toBe(true)
    wrapper.unmount()
  })

  it('reports a failed comment action with a retry', async () => {
    const wrapper = await mountEditor()

    collaborationStore.commentActionError = {
      message: 'Geen verbinding met de server. De opmerking is niet bijgewerkt.',
      retryable: true,
    }
    await nextTick()

    expect(inBody('nldd-notification').exists()).toBe(true)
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

    expect(inBody('nldd-notification').exists()).toBe(false)
    wrapper.unmount()
  })

  it('gives the failure toast no expiry, unlike a plain notice', async () => {
    const wrapper = await mountEditor()

    sync.saveFailing.value = true
    await nextTick()
    expect(inBody('nldd-notification').attributes('duration')).toBe('0')

    sync.saveFailing.value = false
    const vm = wrapper.vm as unknown as { showSyncToast: (m: string) => void }
    vm.showSyncToast('Een collega heeft een wijziging gemaakt')
    await nextTick()
    expect(inBody('nldd-notification').attributes('duration')).toBe('3000')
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

    expect(inBody('nldd-notification').exists()).toBe(false)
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
