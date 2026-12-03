/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { RouteRecordRaw } from 'vue-router'

const mockIsAuthenticated = { value: true }
const mockLogin = vi.fn().mockResolvedValue(undefined)

vi.mock('../../src/composables/useAuth', () => ({
  useAuth: () => ({
    isAuthenticated: mockIsAuthenticated,
    login: mockLogin,
  }),
}))

// Stub view SFCs so the lazy `() => import(...)` loaders resolve without pulling in heavy deps.
function stub(name: string) {
  return { default: { name } }
}
vi.mock('../../src/views/LandingPage.vue', () => stub('LandingPage'))
vi.mock('../../src/views/ProjectList.vue', () => stub('ProjectList'))
vi.mock('../../src/views/ProjectDetail.vue', () => stub('ProjectDetail'))
vi.mock('../../src/views/ProjectMembers.vue', () => stub('ProjectMembers'))
vi.mock('../../src/views/AssessmentEditor.vue', () => stub('AssessmentEditor'))
vi.mock('../../src/views/VersionHistory.vue', () => stub('VersionHistory'))
vi.mock('../../src/views/PrivacyStatement.vue', () => stub('PrivacyStatement'))
vi.mock('../../src/views/AccessibilityStatement.vue', () => stub('AccessibilityStatement'))
vi.mock('../../src/views/AboutAssessments.vue', () => stub('AboutAssessments'))
vi.mock('../../src/views/StatusPage.vue', () => stub('StatusPage'))
vi.mock('../../src/views/NotFound.vue', () => stub('NotFound'))

let router: typeof import('../../src/router').router
let previousPage: typeof import('../../src/router').previousPage

beforeEach(async () => {
  vi.resetModules()
  mockIsAuthenticated.value = true
  mockLogin.mockClear()
  mockLogin.mockResolvedValue(undefined)
  const mod = await import('../../src/router')
  router = mod.router
  previousPage = mod.previousPage
})

function records(): RouteRecordRaw[] {
  return router.getRoutes() as unknown as RouteRecordRaw[]
}

function byName(name: string) {
  const rec = router.getRoutes().find((r) => r.name === name)
  if (!rec) throw new Error(`route ${name} not found`)
  return rec
}

describe('router route table', () => {
  it('registers every named route with its path', () => {
    const paths = new Map(router.getRoutes().map((r) => [r.name, r.path]))
    expect(paths.get('home')).toBe('/')
    expect(paths.get('projects')).toBe('/projecten')
    expect(paths.get('project')).toBe('/project/:projectId')
    expect(paths.get('members')).toBe('/project/:projectId/leden')
    expect(paths.get('assessment-editor')).toBe('/assessment/:assessmentId')
    expect(paths.get('version-history')).toBe('/assessment/:assessmentId/versies')
    expect(paths.get('privacy')).toBe('/privacy')
    expect(paths.get('accessibility')).toBe('/toegankelijkheid')
    expect(paths.get('about')).toBe('/over')
    expect(paths.get('status')).toBe('/status')
    expect(paths.get('not-found')).toBe('/:pathMatch(.*)*')
  })

  it('marks the public routes with meta.public and leaves the rest unset', () => {
    expect(byName('home').meta?.public).toBe(true)
    expect(byName('privacy').meta?.public).toBe(true)
    expect(byName('accessibility').meta?.public).toBe(true)
    expect(byName('about').meta?.public).toBe(true)
    expect(byName('status').meta?.public).toBe(true)
    expect(byName('not-found').meta?.public).toBe(true)

    expect(byName('projects').meta?.public).toBeUndefined()
    expect(byName('project').meta?.public).toBeUndefined()
    expect(byName('assessment-editor').meta?.public).toBeUndefined()
  })

  it('invokes every lazy component loader and resolves the stubbed module', async () => {
    const expected: Record<string, string> = {
      home: 'LandingPage',
      projects: 'ProjectList',
      project: 'ProjectDetail',
      members: 'ProjectMembers',
      'assessment-editor': 'AssessmentEditor',
      'version-history': 'VersionHistory',
      privacy: 'PrivacyStatement',
      accessibility: 'AccessibilityStatement',
      about: 'AboutAssessments',
      status: 'StatusPage',
      'not-found': 'NotFound',
    }

    for (const [name, componentName] of Object.entries(expected)) {
      const rec = byName(name)
      const loader = (rec as unknown as { components?: { default: unknown } }).components
        ?.default as () => Promise<{ default: { name: string } }>
      expect(typeof loader).toBe('function')
      const mod = await loader()
      expect(mod.default.name).toBe(componentName)
    }
  })

  it('passes route params as props for parametrised routes', () => {
    for (const name of ['project', 'members', 'assessment-editor', 'version-history']) {
      const rec = byName(name)
      const props = (rec as unknown as { props: Record<string, unknown> }).props
      expect(props.default).toBe(true)
    }
  })
})

describe('router beforeEach guard', () => {
  it('allows navigation to a public route without checking auth', async () => {
    mockIsAuthenticated.value = false
    await router.push('/privacy')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe('privacy')
    expect(mockLogin).not.toHaveBeenCalled()
  })

  it('allows navigation to a protected route when authenticated', async () => {
    mockIsAuthenticated.value = true
    await router.push('/projecten')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe('projects')
    expect(mockLogin).not.toHaveBeenCalled()
  })

  it('blocks a protected route and triggers login when unauthenticated', async () => {
    mockIsAuthenticated.value = false

    // Aborted navigation resolves to a NavigationFailure, not a rejection.
    const failure = await router.push('/projecten')

    expect(mockLogin).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.name).not.toBe('projects')
    expect(failure).toBeTruthy()
  })
})

describe('page title', () => {
  it('names the page first and the site last', async () => {
    await router.push('/projecten')
    expect(document.title).toBe('Projecten – Invulhulpen')
    await router.push('/toegankelijkheid')
    expect(document.title).toBe('Toegankelijkheidsverklaring – Invulhulpen')
  })

  it('gives every route a title', () => {
    expect(router.getRoutes().filter((r) => !r.meta.title)).toEqual([])
  })

  it('keeps the title of the page the reader stays on when navigation is blocked', async () => {
    await router.push('/privacy')
    mockIsAuthenticated.value = false
    await router.push('/projecten')
    expect(document.title).toBe('Privacyverklaring – Invulhulpen')
  })
})

describe('previousPage', () => {
  it('remembers the page the reader leaves, named by its route', async () => {
    mockIsAuthenticated.value = true
    previousPage.value = null

    await router.push('/projecten')
    await router.push('/over')

    expect(previousPage.value).toEqual({ text: 'Projecten', to: '/projecten' })
  })

  it('falls back to a generic name for a route without a label', async () => {
    mockIsAuthenticated.value = true
    previousPage.value = null

    await router.push('/bestaat-niet')
    await router.push('/over')

    expect(previousPage.value).toEqual({ text: 'Vorige pagina', to: '/bestaat-niet' })
  })

  it('does not let one informational page become the way back from another', async () => {
    mockIsAuthenticated.value = true
    await router.push('/projecten')
    await router.push('/over')
    expect(previousPage.value).toEqual({ text: 'Projecten', to: '/projecten' })

    await router.push('/toegankelijkheid')

    // Still the last working page, not the page just left.
    expect(previousPage.value).toEqual({ text: 'Projecten', to: '/projecten' })
  })

  it('stays put on a navigation to the same path', async () => {
    mockIsAuthenticated.value = true
    await router.push('/over')
    previousPage.value = null

    await router.push('/over')

    expect(previousPage.value).toBeNull()
  })
})

describe('scroll behaviour', () => {
  const scroll = () =>
    router.options.scrollBehavior as (
      to: unknown,
      from: unknown,
      saved: { left: number; top: number } | null,
    ) => unknown

  it('opens a new page at the top', () => {
    expect(scroll()({ path: '/projecten' }, { path: '/' }, null)).toEqual({ top: 0 })
  })

  it('leaves a jump within the page to the browser', () => {
    expect(scroll()({ path: '/projecten', hash: '#main' }, { path: '/projecten' }, null)).toBe(false)
  })

  it('restores the reader\u2019s place on back and forward', () => {
    expect(scroll()({ path: '/projecten' }, { path: '/' }, { left: 0, top: 640 })).toEqual({ left: 0, top: 640 })
  })
})
