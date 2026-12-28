import { ref } from 'vue'
import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { useAuth } from './composables/useAuth'
import { setPageTitle } from './composables/usePageTitle'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'home',
    meta: { title: 'Startpagina', backLabel: 'Startpagina', public: true },
    component: () => import('./views/LandingPage.vue'),
  },
  {
    path: '/projecten',
    name: 'projects',
    meta: { title: 'Projecten', backLabel: 'Projecten' },
    component: () => import('./views/ProjectList.vue'),
  },
  {
    path: '/project/:projectId',
    name: 'project',
    meta: { title: 'Project', backLabel: 'Project' },
    component: () => import('./views/ProjectDetail.vue'),
    props: true,
  },
  {
    path: '/project/:projectId/leden',
    name: 'members',
    meta: { title: 'Leden beheren', backLabel: 'Projectleden' },
    component: () => import('./views/ProjectMembers.vue'),
    props: true,
  },
  {
    path: '/assessment/:assessmentId',
    name: 'assessment-editor',
    meta: { title: 'Assessment', backLabel: 'Assessment' },
    component: () => import('./views/AssessmentEditor.vue'),
    props: true,
  },
  {
    path: '/assessment/:assessmentId/versies',
    name: 'version-history',
    meta: { title: 'Versiegeschiedenis', backLabel: 'Versiegeschiedenis' },
    component: () => import('./views/VersionHistory.vue'),
    props: true,
  },
  {
    path: '/privacy',
    name: 'privacy',
    meta: { title: 'Privacyverklaring', informational: true, backLabel: 'Privacyverklaring', public: true },
    component: () => import('./views/PrivacyStatement.vue'),
  },
  {
    path: '/toegankelijkheid',
    name: 'accessibility',
    meta: { title: 'Toegankelijkheidsverklaring', informational: true, backLabel: 'Toegankelijkheid', public: true },
    component: () => import('./views/AccessibilityStatement.vue'),
  },
  {
    path: '/over',
    name: 'about',
    meta: { title: 'Over Invulhulpen', informational: true, backLabel: 'Over Invulhulpen', public: true },
    component: () => import('./views/AboutAssessments.vue'),
  },
  {
    path: '/status',
    name: 'status',
    meta: { title: 'Status', informational: true, backLabel: 'Status', public: true },
    component: () => import('./views/StatusPage.vue'),
  },
  {
    // Catch-all 404; public so it doesn't trigger the login redirect.
    // Must stay last so it only matches when no other route does.
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('./views/NotFound.vue'),
    meta: { title: 'Pagina niet gevonden', public: true },
  },
]

// Where a "back" from an informational page should point: the page the reader
// came from, named. Recorded in beforeEach so it is set before the next view's
// setup runs.
export const previousPage = ref<{ text: string; to: string } | null>(null)

export const router = createRouter({
  history: createWebHistory(),
  routes,
  // A new page starts at the top; only browser back/forward restores where the
  // reader was. A jump within the page is left to the browser.
  scrollBehavior: (to, from, savedPosition) =>
    savedPosition ?? (to.path === from.path ? false : { top: 0 }),
})

router.beforeEach(async (to, from) => {
  // Informational pages are reachable from the footer of every page, so they
  // never become the place a reader goes "back" to: that would trap them in a
  // loop between two of them. The last working page stays the destination.
  if (from.name && !from.meta.informational && from.fullPath !== to.fullPath) {
    previousPage.value = { text: (from.meta.backLabel as string | undefined) ?? 'Vorige pagina', to: from.fullPath }
  }

  if (to.meta.public) return true

  const { isAuthenticated, login } = useAuth()
  if (!isAuthenticated.value) {
    await login()
    return false
  }

  return true
})

router.afterEach((to, _from, failure) => {
  if (!failure) setPageTitle(to.meta.title as string | undefined)
})
