<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { AppBanner, ThemeMenuItems, useTheme } from '@overheid-assessment/core'
import { useAuth } from './composables/useAuth'
import { useAnchorNav } from './composables/useAnchorNav'
import { useBackLink } from './composables/useBackLink'
import { becomesSaved } from './documents/inUse'
import { useKeptWork } from './documents/keptWork'
import { useLeftAnswers } from './documents/leftAnswers'
import { leaveOnPurpose } from './leavingPage'
import SessionExpiredDialog from './components/SessionExpiredDialog.vue'

import '@nldd/design-system/shell'
import '@nldd/design-system/page'
import '@nldd/design-system/page-footer'
import '@nldd/design-system/skip-link'
import '@nldd/design-system/menu-bar'
import '@nldd/design-system/menu-bar-item'
import '@nldd/design-system/menu'

const router = useRouter()
const { isAuthenticated, user, login, logout } = useAuth()
// Apply a stored theme preference on every page, not only once the account
// menu (the place to change it) has rendered.
useTheme()

// Views declare their back link; a change of page clears it before the next
// view mounts and sets its own. A jump within the page (the skip link) keeps
// the view, so it must keep the link and the focus too.
const { backLink, set: setBackLink } = useBackLink()
const mainRef = ref<HTMLElement | null>(null)
router.afterEach((to, from, failure) => {
  if (failure || to.path === from.path) return
  setBackLink(null)
  // The element that had focus is gone with the previous page. The first load
  // has no previous page and leaves focus to the browser.
  if (from.matched.length === 0) return
  nextTick(() => mainRef.value?.focus({ preventScroll: true }))
})
const goBack = () => {
  const link = backLink.value
  if (!link) return
  if (link.to) router.push(link.to)
  else router.back()
}

// Loaded with the first form that can put something on the list: without a
// connection it would come too late.
const LeftAnswers = defineAsyncComponent(() => import('./components/LeftAnswers.vue'))
const KeptWork = defineAsyncComponent(() => import('./components/KeptWork.vue'))
const { items: leftAnswers, openForm } = useLeftAnswers()
const { works: keptWork } = useKeptWork()
const needsLeftAnswers = ref(false)
watch(() => leftAnswers.value.length + keptWork.value.length > 0 || openForm.value !== null, (needs) => {
  if (needs) needsLeftAnswers.value = true
}, { immediate: true })

const LogoutDialog = defineAsyncComponent(() => import('./components/LogoutDialog.vue'))
const isAskingToLogout = ref(false)
async function onLogout() {
  // What is on the list stays there, and what is kept does while its assessment is closed, however long this waits.
  const isWaitingInVain = leftAnswers.value.length > 0 || keptWork.value.some(({ isSending }) => !isSending)
  if (!isWaitingInVain && await becomesSaved()) await logout()
  else isAskingToLogout.value = true
}
function logoutAnyway() {
  leaveOnPurpose()
  void logout()
}

const onFooterNav = useAnchorNav()

const homeUrl = computed(() => isAuthenticated.value ? '/projecten' : '/')
const displayName = computed(() => user.value?.displayName || 'Account')
</script>

<template>
  <nldd-shell>
    <nldd-page>
      <div slot="header">
        <nldd-skip-link text="Naar hoofdinhoud" href="#main-content"></nldd-skip-link>
        <AppBanner :homeUrl="homeUrl" :backText="backLink?.text" @back="goBack">
          <template #utility>
            <nldd-menu-bar slot="utility" accessible-label="Account">
              <nldd-menu-bar-item v-if="isAuthenticated" icon="user" :text="displayName"
                expandable>
                <nldd-menu accessible-label="Accountmenu">
                  <nldd-menu-group text="Weergave">
                    <ThemeMenuItems />
                  </nldd-menu-group>
                  <nldd-menu-item text="Uitloggen" icon="logout"
                    @select="onLogout"></nldd-menu-item>
                </nldd-menu>
              </nldd-menu-bar-item>
              <nldd-menu-bar-item v-else icon="login" text="Inloggen"
                @select="login()"></nldd-menu-bar-item>
            </nldd-menu-bar>
          </template>
        </AppBanner>
      </div>

      <main id="main-content" ref="mainRef" tabindex="-1" class="app-main">
        <LeftAnswers v-if="needsLeftAnswers" @emptied="mainRef?.focus({ preventScroll: true })" />
        <KeptWork v-if="needsLeftAnswers" />
        <router-view :key="$route.path" />
        <SessionExpiredDialog />
        <LogoutDialog v-if="needsLeftAnswers" :open="isAskingToLogout"
          @cancel="isAskingToLogout = false" @logout="logoutAnyway" />
      </main>

      <nldd-page-footer slot="footer">
        <nldd-page-footer-legal-bar slot="legal-bar" @click="onFooterNav">
          <!-- start: who runs this. end: the legal links. -->
          <nldd-page-footer-legal-bar-item slot="start"
            text="Ministerie van Binnenlandse Zaken en Koninkrijksrelaties"></nldd-page-footer-legal-bar-item>
          <nldd-page-footer-legal-bar-item slot="end" href="/privacy"
            text="Privacyverklaring"></nldd-page-footer-legal-bar-item>
          <nldd-page-footer-legal-bar-item slot="end" href="/toegankelijkheid"
            text="Toegankelijkheid"></nldd-page-footer-legal-bar-item>
          <nldd-page-footer-legal-bar-item slot="end" href="/over"
            text="Over Invulhulpen"></nldd-page-footer-legal-bar-item>
          <nldd-page-footer-legal-bar-item slot="end" href="/status"
            text="Status"></nldd-page-footer-legal-bar-item>
        </nldd-page-footer-legal-bar>
      </nldd-page-footer>
    </nldd-page>
  </nldd-shell>
</template>
