/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils'
import { LIVE_PROBE_RETRY_DELAY_MS, type LiveProbeConnection } from '../../src/composables/useLiveProbe'
import { LIVE_PROBE_STORAGE_KEY } from '../../src/storageKeys'

const getToken = vi.hoisted(() => vi.fn<() => Promise<string>>())

vi.mock('../../src/composables/useAuth', () => ({ useAuth: () => ({ getToken }) }))

import LiveProbeSection from '../../src/components/LiveProbeSection.vue'

const TOKEN = 'header.payload.signature'
const T0 = Date.parse('2026-12-23T12:00:00.000Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

class FakeSocket {
  static readonly CLOSED = 3
  static instances: FakeSocket[] = []

  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  sent: string[] = []
  closed: Array<[number, string]> = []

  constructor(public url: string) {
    FakeSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(code: number, reason: string): void {
    this.closed.push([code, reason])
  }

  connect(): void {
    this.onopen!()
    this.onmessage!({ data: JSON.stringify({ type: 'ready', heartbeat: 25 }) })
  }

  drop(code = 1006, reason = '', wasClean = false): void {
    this.onclose!({ code, reason, wasClean })
  }
}

function connection(overrides: Partial<LiveProbeConnection> = {}): LiveProbeConnection {
  return {
    heartbeat: 25,
    attempt: 1,
    startedAt: at(0),
    openedAt: at(0),
    readyAt: at(0),
    closedAt: at(0),
    durationMs: 0,
    code: 1006,
    reason: '',
    wasClean: false,
    stoppedByPage: false,
    error: null,
    ...overrides,
  }
}

function storeLog(connections: LiveProbeConnection[]): void {
  localStorage.setItem(LIVE_PROBE_STORAGE_KEY, JSON.stringify({ connections, cspViolations: [] }))
}

let wrapper: VueWrapper
let writeText: ReturnType<typeof vi.fn>

// Under fake timers this lets the awaited token arrive and the page re-render.
const settle = () => vi.advanceTimersByTimeAsync(0)

const card = (heartbeat: number) => wrapper.get(`[data-test="live-card-${heartbeat}"]`)
const banner = (heartbeat: number) => card(heartbeat).get('[data-test="live-state"]')
const toggle = (heartbeat: number) => card(heartbeat).get('[data-test="live-toggle"]')
const rows = () => wrapper.findAll('[data-test="live-log-row"]')
const cells = (row: DOMWrapper<Element>) => row.findAll('nldd-text-cell').map((cell) => cell.attributes('text'))

async function startCard(heartbeat: number): Promise<FakeSocket> {
  await toggle(heartbeat).trigger('click')
  await settle()
  return FakeSocket.instances[FakeSocket.instances.length - 1]
}

async function setRetry(detail: unknown): Promise<void> {
  wrapper.get('[data-test="live-retry"]').element.dispatchEvent(new CustomEvent('change', { detail }))
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(T0)
  localStorage.clear()
  FakeSocket.instances = []
  vi.stubGlobal('WebSocket', FakeSocket)
  getToken.mockResolvedValue(TOKEN)
  writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})

afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('LiveProbeSection', () => {
  describe('before anything is measured', () => {
    it('is a section named by its heading', () => {
      wrapper = mount(LiveProbeSection)

      const section = wrapper.get('[data-test="live-probe"]')
      expect(section.element.tagName).toBe('SECTION')
      expect(wrapper.get(`#${section.attributes('aria-labelledby')}`).text()).toBe('Live-verbinding')
    })

    it('says when a measurement counts, how the log can be lost and to use one tab', () => {
      wrapper = mount(LiveProbeSection)

      const notes = wrapper.get('[data-test="live-intro"]').findAll('li').map((note) => note.text())
      expect(notes).toHaveLength(3)
      expect(notes[0]).toMatch(/^"Verbonden" is nog geen uitslag\./)
      expect(notes[0]).toContain('Een meting telt pas als de verbinding gesloten is')
      expect(notes[1]).toMatch(/^Kopieer het logboek voordat je uitlogt of de pagina opnieuw laadt\./)
      expect(notes[1]).toContain('Uitloggen wist het')
      expect(notes[1]).toContain('"Einde niet vastgelegd"')
      expect(notes[2]).toMatch(/^Gebruik één tabblad\./)
    })

    it('offers the four measurements, each with what it measures', () => {
      wrapper = mount(LiveProbeSection)

      expect([0, 20, 25, 60].map((heartbeat) => card(heartbeat).get('h3').text())).toEqual([
        'Stil',
        'Hartslag 20 s',
        'Hartslag 25 s',
        'Hartslag 60 s',
      ])
      expect(card(0).get('nldd-text').text()).toBe(
        'De server stuurt niets. Zo zie je hoe lang een stille verbinding open blijft.',
      )
      expect(card(20).get('nldd-text').text()).toBe('De server stuurt elke 20 seconden een hartslag.')
      expect(card(60).get('nldd-text').text()).toBe('De server stuurt elke 60 seconden een hartslag.')
    })

    it('shows every measurement as not started, in words, with a start button that names it', () => {
      wrapper = mount(LiveProbeSection)

      for (const [heartbeat, name] of [[0, 'Stil'], [25, 'Hartslag 25 s']] as const) {
        expect(banner(heartbeat).attributes('text')).toBe('Nog niet gestart')
        expect(banner(heartbeat).attributes('variant')).toBe('neutral')
        expect(toggle(heartbeat).attributes('text')).toBe('Start meting')
        expect(toggle(heartbeat).attributes('start-icon')).toBe('media-play')
        expect(toggle(heartbeat).attributes('accessible-label')).toBe(`Start meting: ${name}`)
      }
    })

    it('announces the state through one live region per card, the banner itself stays silent', () => {
      wrapper = mount(LiveProbeSection)

      const regions = card(20).findAll('[role="status"]')
      expect(regions).toHaveLength(1)
      expect(regions[0].attributes('aria-atomic')).toBe('true')
      expect(regions[0].text()).toBe('Meting Hartslag 20 s: Nog niet gestart')
      expect(banner(20).attributes('aria-hidden')).toBe('true')
    })

    it('shows an empty log with a sentence instead of rows, and no warning', () => {
      wrapper = mount(LiveProbeSection)

      const table = wrapper.get('[data-test="live-log"]')
      expect(table.attributes('accessible-label')).toBe('Logboek van de live-verbindingen')
      expect(cells(table.get('nldd-table-row[slot="header"]'))).toEqual([
        'Meting',
        'Geopend',
        'Ingelogd',
        'Gesloten',
        'Duur',
        'Afloop',
      ])
      expect(rows()).toHaveLength(0)
      expect(table.get('[slot="empty"]').attributes('text')).toBe('Nog geen verbindingen gemeten')
      expect(wrapper.find('[data-test="live-csp"]').exists()).toBe(false)
      expect(wrapper.get('[data-test="live-retry"]').attributes('checked')).toBeUndefined()
    })
  })

  describe('one measurement', () => {
    it('logs in with the token of the logged-in user and shows each step in words', async () => {
      wrapper = mount(LiveProbeSection)

      const socket = await startCard(25)

      expect(getToken).toHaveBeenCalledTimes(1)
      expect(banner(25).attributes('text')).toBe('Verbinden')
      expect(banner(25).attributes('variant')).toBe('neutral')
      expect(toggle(25).attributes('text')).toBe('Stop meting')
      expect(toggle(25).attributes('start-icon')).toBe('media-stop')
      expect(toggle(25).attributes('accessible-label')).toBe('Stop meting: Hartslag 25 s')
      expect(banner(20).attributes('text')).toBe('Nog niet gestart')

      socket.connect()
      await settle()

      expect(socket.sent).toEqual([JSON.stringify({ type: 'auth', token: TOKEN, heartbeat: 25 })])
      expect(banner(25).attributes('text')).toBe('Verbonden')
      expect(banner(25).attributes('variant')).toBe('accent')
      expect(card(25).get('[data-test="live-state-status"]').text()).toBe('Meting Hartslag 25 s: Verbonden')
      expect(toggle(25).attributes('text')).toBe('Stop meting')
    })

    it('lists the open connection in the log as still running', async () => {
      wrapper = mount(LiveProbeSection)
      const socket = await startCard(0)
      vi.setSystemTime(T0 + 7_000)
      socket.connect()
      await settle()

      expect(rows()).toHaveLength(1)
      expect(rows()[0].get('nldd-text-cell').attributes('row-header')).toBeDefined()
      const [name, opened, ready, closed, duration, outcome] = cells(rows()[0])
      expect(name).toBe('Stil')
      expect(opened).toMatch(/^23 dec, \d{2}:00:07$/)
      expect(ready).toBe(opened)
      expect(closed).toBe('-')
      expect(duration).toBe('-')
      expect(outcome).toBe('Loopt nog')
    })

    it('shows a connection the server closed as broken, with code, reason and duration', async () => {
      wrapper = mount(LiveProbeSection)
      const socket = await startCard(25)
      socket.connect()

      vi.setSystemTime(T0 + 42_000)
      socket.drop(1012, 'De server wordt herstart', true)
      await settle()

      expect(banner(25).attributes('text')).toBe('Verbroken')
      expect(banner(25).attributes('variant')).toBe('warning')
      expect(toggle(25).attributes('text')).toBe('Start meting')
      expect(cells(rows()[0]).slice(3)).toEqual([
        expect.stringMatching(/^23 dec, \d{2}:00:42$/),
        '42 s',
        'Code 1012 (De server wordt herstart) - netjes gesloten',
      ])
    })

    it('shows a connection that never got ready as failed', async () => {
      wrapper = mount(LiveProbeSection)
      const socket = await startCard(60)

      socket.drop()
      await settle()

      expect(banner(60).attributes('text')).toBe('Verbinden mislukt')
      expect(banner(60).attributes('variant')).toBe('critical')
      expect(cells(rows()[0])).toEqual([
        'Hartslag 60 s',
        '-',
        '-',
        expect.stringMatching(/^23 dec, \d{2}:00:00$/),
        '-',
        'Niet opengegaan, code 1006 - niet netjes gesloten',
      ])
    })

    it('says so when there was no valid token to log in with', async () => {
      getToken.mockRejectedValue(new Error('Sessie verlopen'))
      wrapper = mount(LiveProbeSection)

      await startCard(20)

      expect(FakeSocket.instances).toHaveLength(0)
      expect(banner(20).attributes('text')).toBe('Verbinden mislukt')
      expect(cells(rows()[0])[5]).toBe('Geen geldig token, log opnieuw in')
    })

    it('shows a stop as pending until the server answers, then as stopped by you', async () => {
      wrapper = mount(LiveProbeSection)
      const socket = await startCard(25)
      socket.connect()
      await settle()
      expect(toggle(25).attributes('loading')).toBeUndefined()

      await toggle(25).trigger('click')

      expect(socket.closed).toEqual([[1000, 'Gestopt op de statuspagina']])
      expect(banner(25).attributes('text')).toBe('Stoppen')
      expect(banner(25).attributes('variant')).toBe('neutral')
      expect(card(25).get('[data-test="live-state-status"]').text()).toBe('Meting Hartslag 25 s: Stoppen')
      expect(toggle(25).attributes('text')).toBe('Stop meting')
      expect(toggle(25).attributes('loading')).toBeDefined()
      expect(toggle(25).attributes('loading-text')).toBe('Bezig met stoppen')
      expect(cells(rows()[0]).slice(3)).toEqual(['-', '-', 'Gestopt, wacht op het antwoord van de server'])

      socket.drop(1000, 'Gestopt op de statuspagina', true)
      await settle()

      expect(banner(25).attributes('text')).toBe('Gestopt')
      expect(banner(25).attributes('variant')).toBe('neutral')
      expect(toggle(25).attributes('text')).toBe('Start meting')
      expect(toggle(25).attributes('loading')).toBeUndefined()
      expect(cells(rows()[0])[5]).toBe('Code 1000 (Gestopt op de statuspagina) - netjes gesloten - door jou gestopt')
    })

    it('says that the path was already gone when the server never answers the stop', async () => {
      wrapper = mount(LiveProbeSection)
      const socket = await startCard(25)
      socket.connect()
      await settle()
      vi.setSystemTime(T0 + 75_000)
      await toggle(25).trigger('click')

      vi.setSystemTime(T0 + 135_000)
      socket.drop(1006, '', false)
      await settle()

      expect(banner(25).attributes('text')).toBe('Was al weggevallen')
      expect(banner(25).attributes('variant')).toBe('critical')
      expect(toggle(25).attributes('text')).toBe('Start meting')
      expect(cells(rows()[0]).slice(4)).toEqual([
        'Onbekend',
        'Door jou gestopt, maar de server antwoordde niet meer (code 1006). De verbinding was al weg, sinds wanneer is onbekend',
      ])
    })

    it('shows the close at the maximum lifetime as the result it is, and does not try again', async () => {
      wrapper = mount(LiveProbeSection)
      await setRetry({ checked: true })
      const socket = await startCard(0)
      socket.connect()

      vi.setSystemTime(T0 + 7_200_000)
      socket.drop(1000, 'Maximale duur bereikt', true)
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(FakeSocket.instances).toHaveLength(1)
      expect(banner(0).attributes('text')).toBe('Maximale duur gehaald')
      expect(banner(0).attributes('variant')).toBe('success')
      expect(toggle(0).attributes('text')).toBe('Start meting')
      expect(cells(rows()[0]).slice(4)).toEqual([
        '2 u 0 min 0 s',
        'Maximale duur gehaald, de server sloot de verbinding zelf (code 1000)',
      ])
    })

    it('shows a measurement that was stopped before it had a socket', async () => {
      getToken.mockReturnValue(new Promise(() => {}))
      wrapper = mount(LiveProbeSection)
      await startCard(25)

      await toggle(25).trigger('click')

      expect(banner(25).attributes('text')).toBe('Gestopt')
      expect(cells(rows()[0])[5]).toBe('Gestopt voor het verbinden')
    })
  })

  describe('several measurements', () => {
    it('starts all four with one button', async () => {
      wrapper = mount(LiveProbeSection)

      await wrapper.get('[data-test="live-start-all"]').trigger('click')
      await settle()
      FakeSocket.instances.forEach((socket) => socket.onopen!())

      expect(FakeSocket.instances.map((socket) => JSON.parse(socket.sent[0]).heartbeat)).toEqual([0, 20, 25, 60])
      expect([0, 20, 25, 60].map((heartbeat) => banner(heartbeat).attributes('text'))).toEqual([
        'Verbinden',
        'Verbinden',
        'Verbinden',
        'Verbinden',
      ])
    })

    it('lists the newest connection first', async () => {
      wrapper = mount(LiveProbeSection)
      const first = await startCard(20)
      first.drop()
      await settle()

      await startCard(60)

      expect(rows().map((row) => cells(row)[0])).toEqual(['Hartslag 60 s', 'Hartslag 20 s'])
    })
  })

  describe('the optional retry', () => {
    it('tells that a new attempt follows, and lists it as the second attempt', async () => {
      wrapper = mount(LiveProbeSection)
      await setRetry({ checked: true })
      expect(wrapper.get('[data-test="live-retry"]').attributes('checked')).toBe('true')
      const socket = await startCard(25)
      socket.connect()

      socket.drop(1012, 'De server wordt herstart', true)
      await settle()

      expect(banner(25).attributes('text')).toBe('Verbroken, nieuwe poging volgt')
      expect(card(25).get('[data-test="live-state-status"]').text()).toBe(
        'Meting Hartslag 25 s: Verbroken, nieuwe poging volgt',
      )
      expect(toggle(25).attributes('text')).toBe('Stop meting')

      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS)

      expect(FakeSocket.instances).toHaveLength(2)
      expect(banner(25).attributes('text')).toBe('Verbinden')
      expect(rows().map((row) => cells(row)[0])).toEqual(['Hartslag 25 s, tweede poging', 'Hartslag 25 s'])
    })

    it('lets you call off the new attempt', async () => {
      wrapper = mount(LiveProbeSection)
      await setRetry({ checked: true })
      const socket = await startCard(25)
      socket.drop()
      await settle()
      expect(banner(25).attributes('text')).toBe('Verbinden mislukt, nieuwe poging volgt')

      await toggle(25).trigger('click')
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(FakeSocket.instances).toHaveLength(1)
      expect(banner(25).attributes('text')).toBe('Verbinden mislukt')
      expect(toggle(25).attributes('text')).toBe('Start meting')
    })

    it.each([
      ['switched off again', { checked: false }],
      ['a change event without detail', undefined],
    ])('does not retry after %s', async (_label, detail) => {
      wrapper = mount(LiveProbeSection)
      await setRetry({ checked: true })
      await setRetry(detail)
      expect(wrapper.get('[data-test="live-retry"]').attributes('checked')).toBeUndefined()
      const socket = await startCard(25)

      socket.drop()
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS * 5)

      expect(FakeSocket.instances).toHaveLength(1)
      expect(banner(25).attributes('text')).toBe('Verbinden mislukt')
    })
  })

  describe('the log of earlier visits', () => {
    it('shows what was measured before the page was reloaded', () => {
      storeLog([
        connection({ heartbeat: 0, durationMs: 350 }),
        connection({ heartbeat: 20, durationMs: 59_999 }),
        connection({ heartbeat: 25, durationMs: 185_000 }),
        connection({ heartbeat: 60, durationMs: 7_203_000, code: 1000, reason: 'Maximale duur bereikt', wasClean: true }),
        connection({ heartbeat: 60, durationMs: 3_600_000 }),
      ])

      wrapper = mount(LiveProbeSection)

      expect(rows().map((row) => cells(row)[4])).toEqual(['1 u 0 min 0 s', '2 u 0 min 3 s', '3 min 5 s', '59 s', '350 ms'])
      expect(cells(rows()[1])[5]).toBe('Maximale duur gehaald, de server sloot de verbinding zelf (code 1000)')
      expect([0, 20, 25, 60].map((heartbeat) => banner(heartbeat).attributes('text'))).toEqual([
        'Nog niet gestart',
        'Nog niet gestart',
        'Nog niet gestart',
        'Nog niet gestart',
      ])
    })

    it('marks a connection whose end was never recorded', () => {
      storeLog([connection({ closedAt: null, durationMs: null, code: null, reason: null, wasClean: null })])

      wrapper = mount(LiveProbeSection)

      expect(cells(rows()[0]).slice(3)).toEqual(['-', '-', 'Einde niet vastgelegd, de pagina is herladen of gesloten'])
    })

    it('clears the log on request', async () => {
      storeLog([connection(), connection({ heartbeat: 20 })])
      wrapper = mount(LiveProbeSection)
      expect(rows()).toHaveLength(2)

      await wrapper.get('[data-test="live-clear"]').trigger('click')

      expect(rows()).toHaveLength(0)
      expect(JSON.parse(localStorage.getItem(LIVE_PROBE_STORAGE_KEY)!)).toEqual({ connections: [], cspViolations: [] })
    })
  })

  describe('a connection that does not open', () => {
    const hint = () => wrapper.find('[data-test="live-unopened"]')

    it('says that the server may have refused the origin, and which log line tells', async () => {
      wrapper = mount(LiveProbeSection)
      expect(hint().exists()).toBe(false)
      const socket = await startCard(20)

      socket.drop()
      await settle()

      expect(hint().attributes('variant')).toBe('warning')
      expect(hint().attributes('text')).toBe('Een verbinding ging niet open')
      expect(hint().attributes('supporting-text')).toBe(
        `De browser zegt niet waarom. De server kan de herkomst van deze pagina (${window.location.origin}) hebben geweigerd: in de log van de backend staat dan de regel "Live: upgrade refused, origin not allowed", en dit adres hoort dan in PUBLIC_HOST of CORS_ORIGIN. Het kan ook dat de proef op de backend niet aan staat, dat de server net herstart of dat de route ertussen geen websocket doorlaat.`,
      )
    })

    it('stays quiet about a connection that opened and was refused at login', async () => {
      wrapper = mount(LiveProbeSection)
      const socket = await startCard(20)
      socket.onopen!()

      socket.drop(4401, 'Ongeldig token', true)
      await settle()

      expect(banner(20).attributes('text')).toBe('Verbinden mislukt')
      expect(cells(rows()[0])[5]).toBe('Code 4401 (Ongeldig token) - netjes gesloten')
      expect(hint().exists()).toBe(false)
    })

    it('stays quiet about a connection you stopped before it opened', async () => {
      wrapper = mount(LiveProbeSection)
      const socket = await startCard(20)

      await toggle(20).trigger('click')
      socket.drop()
      await settle()

      expect(cells(rows()[0])[5]).toBe('Code 1006 - niet netjes gesloten - door jou gestopt')
      expect(hint().exists()).toBe(false)
    })

    it('stays quiet about a connection the browser itself refused', async () => {
      getToken.mockRejectedValue(new Error('Sessie verlopen'))
      wrapper = mount(LiveProbeSection)

      await startCard(20)

      expect(banner(20).attributes('text')).toBe('Verbinden mislukt')
      expect(hint().exists()).toBe(false)
    })

    it('goes once the measurement connects again', async () => {
      wrapper = mount(LiveProbeSection)
      const refused = await startCard(20)
      refused.drop()
      await settle()
      expect(hint().exists()).toBe(true)

      const next = await startCard(20)
      expect(hint().exists()).toBe(false)
      next.connect()
      await settle()

      expect(hint().exists()).toBe(false)
      expect(rows()).toHaveLength(2)
    })

    it('stays quiet when a second attempt fails right after a connection that did open', async () => {
      wrapper = mount(LiveProbeSection)
      await setRetry({ checked: true })
      const socket = await startCard(20)
      socket.connect()
      socket.drop(1012, 'De server wordt herstart', true)
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS)

      FakeSocket.instances[1].drop()
      await settle()

      expect(banner(20).attributes('text')).toBe('Verbinden mislukt')
      expect(cells(rows()[0])[5]).toBe('Niet opengegaan, code 1006 - niet netjes gesloten')
      expect(hint().exists()).toBe(false)
    })

    it('speaks up when neither the first nor the second attempt opened', async () => {
      wrapper = mount(LiveProbeSection)
      await setRetry({ checked: true })
      const socket = await startCard(20)
      socket.drop()
      await vi.advanceTimersByTimeAsync(LIVE_PROBE_RETRY_DELAY_MS)

      FakeSocket.instances[1].drop()
      await settle()

      expect(hint().exists()).toBe(true)
    })

    it('looks at a second attempt on its own when the log no longer has the first', () => {
      storeLog([connection({ attempt: 2, openedAt: null, readyAt: null, durationMs: null })])

      wrapper = mount(LiveProbeSection)

      expect(hint().exists()).toBe(true)
    })

    it('is back after a reload and goes when the log is cleared', async () => {
      storeLog([
        connection({ openedAt: null, readyAt: null, durationMs: null }),
        connection({ heartbeat: 60, code: 1000, wasClean: true }),
      ])
      wrapper = mount(LiveProbeSection)
      expect(hint().exists()).toBe(true)
      expect(cells(rows()[1])[5]).toBe('Niet opengegaan, code 1006 - niet netjes gesloten')

      await wrapper.get('[data-test="live-clear"]').trigger('click')

      expect(hint().exists()).toBe(false)
    })
  })

  describe('a block by the Content-Security-Policy', () => {
    function violation(blockedURI: string): void {
      document.dispatchEvent(
        Object.assign(new Event('securitypolicyviolation'), {
          effectiveDirective: 'connect-src',
          violatedDirective: 'connect-src',
          blockedURI,
          originalPolicy: "default-src 'self'; connect-src 'self' https://keycloak.example.test",
        }),
      )
    }

    it('says in words that the browser blocked the connection, and what blocked it', async () => {
      wrapper = mount(LiveProbeSection)

      vi.setSystemTime(T0 + 7_000)
      violation('wss://pr-12.example.test/api/v1/live')
      await settle()

      const warning = wrapper.get('[data-test="live-csp"]')
      expect(warning.attributes('variant')).toBe('critical')
      expect(warning.attributes('text')).toBe('De browser blokkeerde een verbinding')
      expect(warning.attributes('supporting-text')).toMatch(
        /^Het beveiligingsbeleid van deze pagina \(CSP\) stond op 23 dec, \d{2}:00:07 geen verbinding toe met wss:\/\/pr-12\.example\.test\/api\/v1\/live\. Het gaat om het onderdeel connect-src van dat beleid\. Het hele beleid staat in het gekopieerde logboek\.$/,
      )
    })

    it('shows the latest block when there are several', async () => {
      wrapper = mount(LiveProbeSection)

      violation('wss://x/1')
      violation('wss://x/2')
      await settle()

      expect(wrapper.findAll('[data-test="live-csp"]')).toHaveLength(1)
      expect(wrapper.get('[data-test="live-csp"]').attributes('supporting-text')).toContain('wss://x/2.')
    })
  })

  describe('copying the log', () => {
    const copy = () => wrapper.get('[data-test="live-copy"]')
    const feedback = () => wrapper.get('[data-test="live-copy-feedback"]')

    it('offers to copy the log as JSON', () => {
      wrapper = mount(LiveProbeSection)

      expect(copy().attributes('text')).toBe('Kopieer logboek als JSON')
      expect(copy().attributes('start-icon')).toBe('copy')
      expect(feedback().text()).toBe('')
      expect(feedback().attributes('aria-live')).toBe('polite')
    })

    it('puts the log on the clipboard as JSON and confirms it', async () => {
      storeLog([connection({ code: 1012, reason: 'De server wordt herstart', wasClean: true })])
      wrapper = mount(LiveProbeSection)

      await copy().trigger('click')
      await settle()

      expect(writeText).toHaveBeenCalledTimes(1)
      expect(JSON.parse(writeText.mock.calls[0][0])).toEqual({
        exportedAt: at(0),
        page: window.location.origin,
        userAgent: navigator.userAgent,
        connections: [connection({ code: 1012, reason: 'De server wordt herstart', wasClean: true })],
        cspViolations: [],
      })
      expect(copy().attributes('text')).toBe('Gekopieerd')
      expect(copy().attributes('start-icon')).toBe('check-mark')
      expect(feedback().text()).toBe('Logboek gekopieerd naar het klembord.')
    })

    it('restores the button after the confirmation delay, counted from the last click', async () => {
      wrapper = mount(LiveProbeSection)
      await copy().trigger('click')
      await vi.advanceTimersByTimeAsync(2000)

      await copy().trigger('click')
      await vi.advanceTimersByTimeAsync(2000)
      expect(copy().attributes('text')).toBe('Gekopieerd')

      await vi.advanceTimersByTimeAsync(500)

      expect(copy().attributes('text')).toBe('Kopieer logboek als JSON')
      expect(feedback().text()).toBe('')
    })

    it('says so when the clipboard refuses', async () => {
      writeText.mockRejectedValue(new Error('clipboard blocked'))
      wrapper = mount(LiveProbeSection)

      await copy().trigger('click')
      await settle()

      expect(copy().attributes('text')).toBe('Kopiëren mislukt')
      expect(copy().attributes('start-icon')).toBe('exclamation-triangle')
      expect(feedback().text()).toBe('Kopiëren naar het klembord lukte niet.')
    })
  })
})
