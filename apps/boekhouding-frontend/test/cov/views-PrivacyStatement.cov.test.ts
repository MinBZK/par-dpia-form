/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const config = vi.hoisted(() => ({ liveTyping: false }))
vi.mock('../../src/config', () => ({ getConfig: () => config }))

import PrivacyStatement from '../../src/views/PrivacyStatement.vue'
import { useBackLink } from '../../src/composables/useBackLink'
import { previousPage } from '../../src/router'

const { backLink, set } = useBackLink()

afterEach(() => {
  set(null)
  previousPage.value = null
  window.history.replaceState(null, '', window.location.href)
})

describe('PrivacyStatement', () => {
  describe('back link', () => {
    it('names the page the reader came from', () => {
      previousPage.value = { text: 'Projecten', to: '/projecten' }

      mount(PrivacyStatement)

      expect(backLink.value).toEqual({ text: 'Projecten', to: '/projecten' })
    })

    it('falls back to the start page when there is no previous page', () => {
      previousPage.value = null

      mount(PrivacyStatement)

      expect(backLink.value).toEqual({ text: 'Startpagina', to: '/' })
    })
  })

  describe('static privacy content', () => {
    it('renders the page heading and contact e-mail', () => {
      const wrapper = mount(PrivacyStatement)

      expect(wrapper.find('h1').text()).toBe('Privacyverklaring')
      expect(wrapper.text()).toContain('Ministerie van Binnenlandse Zaken en Koninkrijksrelaties')

      const mailto = wrapper
        .findAll('a')
        .find((a) => a.attributes('href') === 'mailto:digigilde@rijksoverheid.nl')
      expect(mailto).toBeTruthy()
    })

    it('names presence among the data, only for when live samenwerken is on', () => {
      const wrapper = mount(PrivacyStatement)

      const entry = wrapper.findAll('li').find((li) => li.text().startsWith('Aanwezigheid in een assessment'))
      expect(entry?.text()).toContain('alleen als live samenwerken aan staat')
      // The same three things docs/gegevensverwerking.md lists.
      expect(entry?.text()).toContain('je weergavenaam, je interne gebruikers-id en waar je in het assessment bent')
    })

    it('says who sees your presence and that it is not kept', () => {
      const text = mount(PrivacyStatement).text().replace(/\s+/g, ' ')

      expect(text).toContain('Staat live samenwerken aan, dan zien de leden van het project die hetzelfde assessment op dat moment open hebben je naam en waar je in het assessment bent')
      expect(text.match(/niet opgeslagen/g)).toHaveLength(1)
      expect(text).toContain('Deze aanwezigheid wordt niet opgeslagen en niet gelogd.')
    })

    it.each([true, false])('says that they see what you type only where they do: %s', (liveTyping) => {
      config.liveTyping = liveTyping
      expect(mount(PrivacyStatement).text().includes('Wat je typt, kunnen zij dan ook meteen zien.')).toBe(liveTyping)
    })
  })
})
