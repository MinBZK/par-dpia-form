/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'

const isAuthenticated = ref(false)
const user = ref<{ id: string; email: string; displayName: string } | null>(null)
const login = vi.fn()
const logout = vi.fn()

vi.mock('../../src/composables/useAuth', () => ({
  useAuth: () => ({
    isAuthenticated,
    user,
    login,
    logout,
    sessionExpired: ref(false),
    relogin: vi.fn(),
  }),
}))

const route = reactive({ path: '/projecten' })
const routerPush = vi.fn()
const routerBack = vi.fn()
const routerAfterEach = vi.fn()
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: routerPush, back: routerBack, afterEach: routerAfterEach }),
}))

vi.mock('@overheid-assessment/core', () => ({
  AppBanner: {
    name: 'AppBanner',
    props: ['message', 'title', 'homeUrl', 'backText'],
    emits: ['back'],
    // Renders the slots so the header menus are part of the mounted tree.
    template:
      '<div class="app-banner-stub" :data-home-url="homeUrl" :data-message="message" ' +
      ':data-back-text="backText" @click="$emit(\'back\')">' +
      '<slot name="global" /><slot name="utility" /></div>',
  },
  ThemeMenuItems: {
    name: 'ThemeMenuItems',
    template: '<div class="theme-menu-items-stub" />',
  },
  useTheme: vi.fn(() => ({ theme: ref('auto'), setTheme: vi.fn() })),
}))

// The list comes in a chunk of its own.
const loadLeftAnswers = vi.fn()
vi.mock('../../src/components/LeftAnswers.vue', () => {
  loadLeftAnswers()
  return { __esModule: true, default: { emits: ['emptied'], template: '<div class="left-answers-stub" @click="$emit(\'emptied\')" />' } }
})

vi.mock('../../src/components/KeptWork.vue', () => ({ __esModule: true, default: { template: '<div class="kept-work-stub" />' } }))

vi.mock('../../src/components/LogoutDialog.vue', () => ({
  __esModule: true,
  default: {
    props: ['open'],
    emits: ['cancel', 'logout'],
    template: '<div v-if="open" class="logout-stub" @click="$emit(\'cancel\')" @dblclick="$emit(\'logout\')" />',
  },
}))

let App: typeof import('../../src/App.vue').default

beforeEach(async () => {
  vi.resetModules()
  isAuthenticated.value = false
  user.value = null
  route.path = '/projecten'
  login.mockClear()
  logout.mockClear()
  routerPush.mockClear()
  routerBack.mockClear()
  routerAfterEach.mockClear()
  loadLeftAnswers.mockClear()
  sessionStorage.clear()
  App = (await import('../../src/App.vue')).default
})

type AfterEach = (
  to: { path: string },
  from: { path: string; matched: unknown[] },
  failure?: Error,
) => void
const afterEachHook = () => routerAfterEach.mock.calls.at(-1)![0] as AfterEach

function mountApp() {
  return mount(App, mountOptions())
}

function mountOptions() {
  return {
    global: {
      mocks: {
        $route: route,
      },
      stubs: {
        SessionExpiredDialog: { template: '<div class="session-expired-stub" />' },
        'router-view': { template: '<div class="router-view-stub" />' },
        'router-link': {
          props: ['to'],
          template: '<a class="router-link-stub" :href="to"><slot /></a>',
        },
      },
    },
  }
}

function menuBarItem(wrapper: ReturnType<typeof mountApp>, text: string) {
  return wrapper.findAll('nldd-menu-bar-item').find((i) => i.attributes('text') === text)
}

describe('App.vue', () => {
  it('renders the layout with banner, router-view, dialog and footer links', () => {
    const wrapper = mountApp()

    expect(wrapper.find('nldd-shell').exists()).toBe(true)
    expect(wrapper.find('nldd-page').exists()).toBe(true)
    expect(wrapper.find('[slot="header"]').exists()).toBe(true)
    expect(wrapper.find('.app-banner-stub').exists()).toBe(true)
    expect(wrapper.find('.router-view-stub').exists()).toBe(true)
    expect(wrapper.find('.session-expired-stub').exists()).toBe(true)

    const skipLink = wrapper.find('nldd-skip-link')
    expect(skipLink.attributes('text')).toBe('Naar hoofdinhoud')
    expect(skipLink.attributes('href')).toBe('#main-content')
    expect(wrapper.find('main#main-content').attributes('tabindex')).toBe('-1')
    expect(wrapper.find('nldd-page-footer').exists()).toBe(true)

    // start: who runs this, without a link. end: the four legal links.
    const owner = wrapper.find('nldd-page-footer-legal-bar-item[slot="start"]')
    expect(owner.attributes('text')).toBe('Ministerie van Binnenlandse Zaken en Koninkrijksrelaties')
    expect(owner.attributes('href')).toBeUndefined()

    const footerItems = wrapper.findAll('nldd-page-footer-legal-bar-item[slot="end"]')
    expect(footerItems).toHaveLength(4)
    expect(footerItems.map((l) => l.attributes('text'))).toEqual([
      'Privacyverklaring',
      'Toegankelijkheid',
      'Over Invulhulpen',
      'Status',
    ])
    expect(footerItems.map((l) => l.attributes('href'))).toEqual([
      '/privacy',
      '/toegankelijkheid',
      '/over',
      '/status',
    ])
    expect(footerItems.every((l) => l.attributes('slot') === 'end')).toBe(true)
  })

  describe('back link in the top bar', () => {
    it('passes the declared back link to the banner and pushes its route on back', async () => {
      const wrapper = mountApp()
      const { useBackLink } = await import('../../src/composables/useBackLink')
      useBackLink().set({ text: 'Terug naar projecten', to: '/projecten' })
      await wrapper.vm.$nextTick()

      const banner = wrapper.find('.app-banner-stub')
      expect(banner.attributes('data-back-text')).toBe('Terug naar projecten')

      await banner.trigger('click')
      expect(routerPush).toHaveBeenCalledWith('/projecten')
    })

    it('walks the browser history when the back link has no route', async () => {
      const wrapper = mountApp()
      const { useBackLink } = await import('../../src/composables/useBackLink')
      useBackLink().set({ text: 'Terug' })
      await wrapper.vm.$nextTick()

      await wrapper.find('.app-banner-stub').trigger('click')
      expect(routerBack).toHaveBeenCalledTimes(1)
    })

    it('ignores back without a declared link and clears the link on route change', async () => {
      const wrapper = mountApp()
      const { useBackLink } = await import('../../src/composables/useBackLink')
      useBackLink().set(null)
      await wrapper.vm.$nextTick()

      await wrapper.find('.app-banner-stub').trigger('click')
      expect(routerPush).not.toHaveBeenCalled()
      expect(routerBack).not.toHaveBeenCalled()

      // App registers an afterEach hook that clears the link between pages.
      useBackLink().set({ text: 'Terug' })
      afterEachHook()({ path: '/projecten' }, { path: '/project/p1', matched: [{}] })
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.app-banner-stub').attributes('data-back-text')).toBeUndefined()
    })

    it('keeps the link when the navigation failed', async () => {
      const wrapper = mountApp()
      const { useBackLink } = await import('../../src/composables/useBackLink')
      useBackLink().set({ text: 'Terug' })
      afterEachHook()({ path: '/projecten' }, { path: '/project/p1', matched: [{}] }, new Error('aborted'))
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.app-banner-stub').attributes('data-back-text')).toBe('Terug')
    })

    it('keeps the link on a jump within the page', async () => {
      const wrapper = mountApp()
      const { useBackLink } = await import('../../src/composables/useBackLink')
      useBackLink().set({ text: 'Terug' })
      afterEachHook()({ path: '/project/p1' }, { path: '/project/p1', matched: [{}] })
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.app-banner-stub').attributes('data-back-text')).toBe('Terug')
    })
  })

  describe('answers that are not stored', () => {
    const item = { id: 1, assessmentId: 'a1' }

    it('loads the list with the first form that uses the document, and not before', async () => {
      const wrapper = mountApp()
      await flushPromises()
      expect(loadLeftAnswers).not.toHaveBeenCalled()
      const { useLeftAnswers } = await import('../../src/documents/leftAnswers')
      const stop = useLeftAnswers().follow({ assessmentId: 'a1', storedNow: () => null, unsent: () => [] })
      await vi.waitFor(() => expect(wrapper.find('.left-answers-stub').exists()).toBe(true))
      stop()
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.left-answers-stub').exists()).toBe(true)
    })

    it('shows what an earlier page left, and gives the focus a place after the last one', async () => {
      user.value = { id: 'sam', email: '', displayName: 'Sam' }
      sessionStorage.setItem('left-answers:sam', JSON.stringify([item]))
      const wrapper = mount(App, { ...mountOptions(), attachTo: document.body })
      await vi.waitFor(() => expect(wrapper.find('.left-answers-stub').exists()).toBe(true))
      await wrapper.find('.left-answers-stub').trigger('click')
      expect(document.activeElement).toBe(wrapper.find('main#main-content').element)
      wrapper.unmount()
    })
  })

  describe('logging out with answers that are not stored', () => {
    const logoutItem = (wrapper: ReturnType<typeof mountApp>) =>
      wrapper.findAll('nldd-menu-item').find((each) => each.attributes('text') === 'Uitloggen')!
    const isHeld = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }

    it('asks first, and holds nobody after that', async () => {
      isAuthenticated.value = true
      user.value = { id: 'sam', email: '', displayName: 'Sam' }
      sessionStorage.setItem('left-answers:sam', JSON.stringify([{ id: 1, assessmentId: 'a1' }]))
      const wrapper = mountApp()
      await vi.waitFor(() => expect(wrapper.find('.left-answers-stub').exists()).toBe(true))
      const { holdPage } = await import('../../src/leavingPage')
      const release = holdPage(() => true)

      await logoutItem(wrapper).trigger('select')
      await vi.waitFor(() => expect(wrapper.find('.logout-stub').exists()).toBe(true))
      await wrapper.find('.logout-stub').trigger('click')
      expect(wrapper.find('.logout-stub').exists()).toBe(false)
      expect([logout.mock.calls.length, isHeld()]).toEqual([0, true])

      await logoutItem(wrapper).trigger('select')
      await wrapper.vm.$nextTick()
      await wrapper.find('.logout-stub').trigger('dblclick')
      expect([logout.mock.calls.length, isHeld()]).toEqual([1, false])
      release()
    })
  })

  describe('an assessment that is closed and has something left to store', () => {
    const logOut = (wrapper: ReturnType<typeof mountApp>) => wrapper.find('nldd-menu-item[text="Uitloggen"]').trigger('select')
    beforeEach(() => {
      vi.useFakeTimers()
      isAuthenticated.value = true
      user.value = { id: 'sam', email: '', displayName: 'Sam' }
    })
    afterEach(() => { vi.useRealTimers() })

    it('is on the page, and logging out asks about it at once', async () => {
      sessionStorage.setItem('document:sam:a1', 'dpia Toets\nwerk')
      const wrapper = mountApp()
      await vi.waitFor(() => expect(wrapper.find('.kept-work-stub').exists()).toBe(true))
      await logOut(wrapper)
      await vi.waitFor(() => expect(wrapper.find('.logout-stub').exists()).toBe(true))
      expect(logout).not.toHaveBeenCalled()
    })

    it('gets the time for its last request', async () => {
      const wrapper = mountApp()
      const { holdKeptWork } = await import('../../src/documents/keptWork')
      const { createStorage } = await import('../../src/documents/storage')
      const storage = createStorage('sam', { id: 'a1', name: 'Toets', form: 'dpia' as any })
      const letGo = holdKeptWork('a1', storage)
      storage.write('werk')
      void letGo(new Promise((resolve) => { setTimeout(() => resolve(true), 500) }))
      await logOut(wrapper)
      await vi.advanceTimersByTimeAsync(400)
      expect(logout).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(300)
      expect(logout).toHaveBeenCalledOnce()
      expect(wrapper.find('.logout-stub').exists()).toBe(false)
    })
  })

  describe('focus after navigation', () => {
    const mountAttached = () => {
      const wrapper = mount(App, { ...mountOptions(), attachTo: document.body })
      const main = wrapper.find('main#main-content').element as HTMLElement
      return { wrapper, main }
    }

    it('moves focus to the main content on a change of page, without scrolling', async () => {
      const { wrapper, main } = mountAttached()
      const focus = vi.spyOn(main, 'focus')
      afterEachHook()({ path: '/projecten' }, { path: '/project/p1', matched: [{}] })
      await wrapper.vm.$nextTick()
      expect(focus).toHaveBeenCalledWith({ preventScroll: true })
      expect(document.activeElement).toBe(main)
      wrapper.unmount()
    })

    it('leaves focus alone on the first load', async () => {
      const { wrapper, main } = mountAttached()
      afterEachHook()({ path: '/projecten' }, { path: '/', matched: [] })
      await wrapper.vm.$nextTick()
      expect(document.activeElement).not.toBe(main)
      wrapper.unmount()
    })

    it('leaves focus alone on a jump within the page and on a failed navigation', async () => {
      const { wrapper, main } = mountAttached()
      afterEachHook()({ path: '/project/p1' }, { path: '/project/p1', matched: [{}] })
      afterEachHook()({ path: '/projecten' }, { path: '/project/p1', matched: [{}] }, new Error('aborted'))
      await wrapper.vm.$nextTick()
      expect(document.activeElement).not.toBe(main)
      wrapper.unmount()
    })

    it('does nothing when the app is gone before the focus moves', async () => {
      const { wrapper, main } = mountAttached()
      const focus = vi.spyOn(main, 'focus')
      afterEachHook()({ path: '/projecten' }, { path: '/project/p1', matched: [{}] })
      wrapper.unmount()
      await Promise.resolve()
      expect(focus).not.toHaveBeenCalled()
    })
  })

  describe('footer navigation interception', () => {
    // The real anchors sit in the legal-bar items' shadow roots; in jsdom we
    // append a light-DOM anchor so the composed click path contains one.
    function clickAnchor(
      wrapper: ReturnType<typeof mountApp>,
      href: string,
      init: MouseEventInit = {},
    ) {
      const bar = wrapper.find('nldd-page-footer-legal-bar').element
      const anchor = document.createElement('a')
      anchor.href = href
      bar.appendChild(anchor)
      const event = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true, ...init })
      anchor.dispatchEvent(event)
      anchor.remove()
      return event
    }

    it('routes a plain same-origin click through the router', () => {
      const wrapper = mountApp()
      const event = clickAnchor(wrapper, `${window.location.origin}/privacy`)

      expect(routerPush).toHaveBeenCalledWith('/privacy')
      expect(event.defaultPrevented).toBe(true)
    })

    it('leaves modified clicks, non-primary buttons and external links alone', () => {
      const wrapper = mountApp()

      clickAnchor(wrapper, `${window.location.origin}/privacy`, { metaKey: true })
      clickAnchor(wrapper, `${window.location.origin}/privacy`, { ctrlKey: true })
      clickAnchor(wrapper, `${window.location.origin}/privacy`, { shiftKey: true })
      clickAnchor(wrapper, `${window.location.origin}/privacy`, { altKey: true })
      clickAnchor(wrapper, `${window.location.origin}/privacy`, { button: 1 })
      clickAnchor(wrapper, 'https://example.test/elders')

      // A click without an anchor in its path is ignored too.
      const bar = wrapper.find('nldd-page-footer-legal-bar').element
      bar.dispatchEvent(new MouseEvent('click', { bubbles: true }))

      // And a click something else already handled stays untouched.
      const handled = clickAnchorWithPreventedDefault(wrapper)
      expect(handled.defaultPrevented).toBe(true)

      expect(routerPush).not.toHaveBeenCalled()
    })

    function clickAnchorWithPreventedDefault(wrapper: ReturnType<typeof mountApp>) {
      const bar = wrapper.find('nldd-page-footer-legal-bar').element
      const anchor = document.createElement('a')
      anchor.href = `${window.location.origin}/privacy`
      anchor.addEventListener('click', (e) => e.preventDefault(), { once: true })
      bar.appendChild(anchor)
      const event = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true })
      anchor.dispatchEvent(event)
      anchor.remove()
      return event
    }
  })

  it('homeUrl is "/" when the user is not authenticated', () => {
    isAuthenticated.value = false
    const wrapper = mountApp()

    expect(wrapper.find('.app-banner-stub').attributes('data-home-url')).toBe('/')
  })

  it('homeUrl is "/projecten" when the user is authenticated', () => {
    isAuthenticated.value = true
    const wrapper = mountApp()

    expect(wrapper.find('.app-banner-stub').attributes('data-home-url')).toBe('/projecten')
  })

  describe('header menus', () => {
    it('shows only the Inloggen item when not authenticated, and it calls login()', async () => {
      const wrapper = mountApp()

      expect(wrapper.find('nldd-menu-bar[accessible-label="Hoofdmenu"]').exists()).toBe(false)
      const inloggen = menuBarItem(wrapper, 'Inloggen')
      expect(inloggen).toBeDefined()
      expect(inloggen!.attributes('icon')).toBe('login')

      await inloggen!.trigger('select')
      expect(login).toHaveBeenCalledTimes(1)
    })

    it('leaves the global slot empty: the logo already links home', () => {
      isAuthenticated.value = true
      const wrapper = mountApp()
      expect(menuBarItem(wrapper, 'Projecten')).toBeUndefined()
      expect(wrapper.findAll('nldd-menu-bar')).toHaveLength(1)
    })

    it('shows the account menu with the display name and logs out via the menu item', async () => {
      isAuthenticated.value = true
      user.value = { id: 'u1', email: 'sam@example.com', displayName: 'Sam van der Berg' }
      const wrapper = mountApp()

      const account = menuBarItem(wrapper, 'Sam van der Berg')
      expect(account).toBeDefined()
      expect(account!.attributes('icon')).toBe('user')
      expect(account!.attributes('expandable')).toBe('')
      // The accessible name is the visible name; the menu carries its own.
      expect(account!.attributes('accessible-label')).toBeUndefined()
      expect(account!.find('nldd-menu').attributes('accessible-label')).toBe('Accountmenu')
      expect(menuBarItem(wrapper, 'Inloggen')).toBeUndefined()

      const uitloggen = wrapper.find('nldd-menu-item[text="Uitloggen"]')
      expect(uitloggen.exists()).toBe(true)
      await uitloggen.trigger('select')
      expect(logout).toHaveBeenCalledTimes(1)

      // The account menu carries the theme choice as a labeled group.
      const group = wrapper.find('nldd-menu nldd-menu-group')
      expect(group.attributes('text')).toBe('Weergave')
      expect(group.find('.theme-menu-items-stub').exists()).toBe(true)
    })

    it('falls back to "Account" as display name when the user profile is not loaded', () => {
      isAuthenticated.value = true
      user.value = null
      const wrapper = mountApp()

      expect(menuBarItem(wrapper, 'Account')).toBeDefined()
    })
  })
})
