<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAuth } from '../composables/useAuth'
import {
  LIVE_PROBE_HEARTBEATS,
  liveProbeEnding,
  useLiveProbe,
  type LiveProbeConnection,
  type LiveProbeHeartbeat,
  type LiveProbeMeasurement,
  type LiveProbeState,
} from '../composables/useLiveProbe'
import '@nldd/design-system/banner'
import '@nldd/design-system/button'
import '@nldd/design-system/card'
import '@nldd/design-system/collection'
import '@nldd/design-system/container'
import '@nldd/design-system/inline-dialog'
import '@nldd/design-system/rich-text'
import '@nldd/design-system/switch-field'
import '@nldd/design-system/table'
import '@nldd/design-system/text'
import '@nldd/design-system/text-cell'
import '@nldd/design-system/title'

interface StateMeta {
  label: string
  variant: 'neutral' | 'accent' | 'success' | 'warning' | 'critical'
}

// Green is for a result. An open connection is not one yet: the browser
// cannot see that the path died until something is sent over it.
const STATE_META: Record<LiveProbeState, StateMeta> = {
  idle: { label: 'Nog niet gestart', variant: 'neutral' },
  connecting: { label: 'Verbinden', variant: 'neutral' },
  connected: { label: 'Verbonden', variant: 'accent' },
  stopping: { label: 'Stoppen', variant: 'neutral' },
  closed: { label: 'Verbroken', variant: 'warning' },
  failed: { label: 'Verbinden mislukt', variant: 'critical' },
  stopped: { label: 'Gestopt', variant: 'neutral' },
  lost: { label: 'Was al weggevallen', variant: 'critical' },
  completed: { label: 'Maximale duur gehaald', variant: 'success' },
}

const { getToken } = useAuth()
const { log, measurements, retry, start, stop, clear, exportJson } = useLiveProbe(getToken)

const copyState = ref<'idle' | 'done' | 'error'>('idle')

// A browser hides why a websocket did not open, the status of the refusal
// included. A block by the Content-Security-Policy never gets a close code.
function neverOpened(connection: LiveProbeConnection): boolean {
  return connection.code !== null && connection.openedAt === null && !connection.stoppedByPage
}

const rows = computed(() => [...log.connections].reverse())
const lastCspViolation = computed(() => log.cspViolations[log.cspViolations.length - 1])
const pageOrigin = window.location.origin

// Only what a measurement did last, so the hint goes once it connects again.
// A second attempt that fails right after a connection that did open is a
// server that went away, not a refused origin.
const someNeverOpened = computed(() =>
  LIVE_PROBE_HEARTBEATS.some((heartbeat) => {
    const tries = log.connections.filter((connection) => connection.heartbeat === heartbeat)
    const last = tries[tries.length - 1]
    if (last === undefined || !neverOpened(last)) return false
    return last.attempt === 1 || typeof tries[tries.length - 2]?.openedAt !== 'string'
  }),
)

const copyFeedback = computed(() =>
  copyState.value === 'done'
    ? 'Logboek gekopieerd naar het klembord.'
    : copyState.value === 'error'
      ? 'Kopiëren naar het klembord lukte niet.'
      : '',
)
const copyLabel = computed(() =>
  copyState.value === 'done'
    ? 'Gekopieerd'
    : copyState.value === 'error'
      ? 'Kopiëren mislukt'
      : 'Kopieer logboek als JSON',
)
const copyIcon = computed(() =>
  copyState.value === 'done' ? 'check-mark' : copyState.value === 'error' ? 'exclamation-triangle' : 'copy',
)

function title(heartbeat: LiveProbeHeartbeat): string {
  return heartbeat === 0 ? 'Stil' : `Hartslag ${heartbeat} s`
}

function description(heartbeat: LiveProbeHeartbeat): string {
  return heartbeat === 0
    ? 'De server stuurt niets. Zo zie je hoe lang een stille verbinding open blijft.'
    : `De server stuurt elke ${heartbeat} seconden een hartslag.`
}

function stateLabel(measurement: LiveProbeMeasurement): string {
  return STATE_META[measurement.state].label + (measurement.retryPending ? ', nieuwe poging volgt' : '')
}

function isRunning(measurement: LiveProbeMeasurement): boolean {
  return (
    ['connecting', 'connected', 'stopping'].includes(measurement.state) || measurement.retryPending
  )
}

function toggle(heartbeat: LiveProbeHeartbeat): void {
  if (isRunning(measurements[heartbeat])) stop(heartbeat)
  else void start(heartbeat)
}

function startAll(): void {
  LIVE_PROBE_HEARTBEATS.forEach((heartbeat) => void start(heartbeat))
}

function onRetryChange(event: Event): void {
  retry.value = (event as CustomEvent<{ checked?: boolean }>).detail?.checked === true
}

function formatTime(iso: string | null): string {
  if (iso === null) return '-'
  return new Date(iso).toLocaleString('nl-NL', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function formatDuration(connection: LiveProbeConnection): string {
  const ms = connection.durationMs
  if (ms === null) return isLost(connection) ? 'Onbekend' : '-'
  if (ms < 1000) return `${ms} ms`
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor(total / 60) % 60
  return [hours && `${hours} u`, (hours || minutes) && `${minutes} min`, `${total % 60} s`]
    .filter(Boolean)
    .join(' ')
}

function isLost(connection: LiveProbeConnection): boolean {
  return connection.code !== null && liveProbeEnding(connection) === 'lost'
}

function outcome(connection: LiveProbeConnection): string {
  if (connection.error !== null) return connection.error
  if (connection.closedAt === null) {
    if (!LIVE_PROBE_HEARTBEATS.some((heartbeat) => measurements[heartbeat].connection === connection)) {
      return 'Einde niet vastgelegd, de pagina is herladen of gesloten'
    }
    return connection.stoppedByPage ? 'Gestopt, wacht op het antwoord van de server' : 'Loopt nog'
  }
  if (connection.code === null) return 'Gestopt voor het verbinden'
  const ending = liveProbeEnding(connection)
  if (ending === 'completed') {
    return `Maximale duur gehaald, de server sloot de verbinding zelf (code ${connection.code})`
  }
  if (ending === 'lost') {
    return `Door jou gestopt, maar de server antwoordde niet meer (code ${connection.code}). De verbinding was al weg, sinds wanneer is onbekend`
  }
  return [
    neverOpened(connection) ? `Niet opengegaan, code ${connection.code}` : `Code ${connection.code}`,
    connection.reason && `(${connection.reason})`,
    connection.wasClean ? '- netjes gesloten' : '- niet netjes gesloten',
    connection.stoppedByPage && '- door jou gestopt',
  ]
    .filter(Boolean)
    .join(' ')
}

let revertTimer: ReturnType<typeof setTimeout> | undefined
async function copyLog(): Promise<void> {
  clearTimeout(revertTimer)
  try {
    await navigator.clipboard.writeText(exportJson())
    copyState.value = 'done'
  } catch {
    copyState.value = 'error'
  }
  revertTimer = setTimeout(() => {
    copyState.value = 'idle'
  }, 2500)
}
</script>

<template>
  <section aria-labelledby="status-live" data-test="live-probe">
    <nldd-container gap="16">
      <nldd-title size="display-4"><h2 id="status-live">Live-verbinding</h2></nldd-title>
      <nldd-rich-text data-test="live-intro">
        <p>
          Hier meet je of een live-verbinding met de achterkant open blijft. Start een of meer
          metingen en laat dit tabblad open staan. Elke verbinding komt in het logboek hieronder.
        </p>
        <ul>
          <li>
            "Verbonden" is nog geen uitslag. Een browser merkt niet dat een verbinding onderweg is
            weggevallen zolang er niets overheen gaat. Een meting telt pas als de verbinding
            gesloten is: de server sluit hem na twee uur zelf, of je stopt hem en krijgt een nette
            sluiting terug.
          </li>
          <li>
            Kopieer het logboek voordat je uitlogt of de pagina opnieuw laadt. Het staat alleen in
            deze browser. Uitloggen wist het, en na opnieuw laden staat bij een meting die nog liep
            "Einde niet vastgelegd".
          </li>
          <li>
            Gebruik één tabblad. Twee tabbladen in dezelfde browser overschrijven elkaars logboek.
          </li>
        </ul>
      </nldd-rich-text>

      <nldd-banner
        v-if="lastCspViolation"
        variant="critical"
        text="De browser blokkeerde een verbinding"
        :supporting-text="`Het beveiligingsbeleid van deze pagina (CSP) stond op ${formatTime(lastCspViolation.at)} geen verbinding toe met ${lastCspViolation.blockedUri}. Het gaat om het onderdeel ${lastCspViolation.directive} van dat beleid. Het hele beleid staat in het gekopieerde logboek.`"
        data-test="live-csp"
      ></nldd-banner>

      <!-- The log line is quoted from the backend (liveServer.ts). -->
      <nldd-banner
        v-if="someNeverOpened"
        variant="warning"
        text="Een verbinding ging niet open"
        :supporting-text="`De browser zegt niet waarom. De server kan de herkomst van deze pagina (${pageOrigin}) hebben geweigerd: in de log van de backend staat dan de regel &quot;Live: upgrade refused, origin not allowed&quot;, en dit adres hoort dan in PUBLIC_HOST of CORS_ORIGIN. Het kan ook dat de proef op de backend niet aan staat, dat de server net herstart of dat de route ertussen geen websocket doorlaat.`"
        data-test="live-unopened"
      ></nldd-banner>

      <nldd-switch-field
        label="Probeer het één keer opnieuw als een verbinding wegvalt"
        :checked="retry || undefined"
        data-test="live-retry"
        @change="onRetryChange"
      ></nldd-switch-field>

      <nldd-container layout="wrap">
        <nldd-button
          appearance="secondary"
          size="md"
          start-icon="media-play"
          text="Start alle metingen"
          data-test="live-start-all"
          @click="startAll"
        ></nldd-button>
      </nldd-container>

      <nldd-collection layout="grid" item-min-width="220px" gap="16">
        <nldd-card v-for="heartbeat in LIVE_PROBE_HEARTBEATS" :key="heartbeat" :data-test="`live-card-${heartbeat}`">
          <nldd-container padding="16" gap="8">
            <h3>{{ title(heartbeat) }}</h3>
            <nldd-text size="xs">
              <p>{{ description(heartbeat) }}</p>
            </nldd-text>
          </nldd-container>
          <nldd-container slot="footer" padding="16" padding-top="0" gap="8">
            <!-- Same split as the status cards above: the banner shows the
                 state, one stable region announces it with the name of the
                 measurement in front. -->
            <p class="sr-only" role="status" aria-atomic="true" data-test="live-state-status">Meting {{ title(heartbeat) }}: {{ stateLabel(measurements[heartbeat]) }}</p>
            <nldd-banner
              aria-hidden="true"
              :variant="STATE_META[measurements[heartbeat].state].variant"
              :text="stateLabel(measurements[heartbeat])"
              data-test="live-state"
            ></nldd-banner>
            <nldd-container layout="wrap">
              <!-- loading, not disabled: the stop waits for the server, and
                   the button keeps the focus that the click gave it. -->
              <nldd-button
                appearance="secondary"
                size="md"
                :start-icon="isRunning(measurements[heartbeat]) ? 'media-stop' : 'media-play'"
                :text="isRunning(measurements[heartbeat]) ? 'Stop meting' : 'Start meting'"
                :accessible-label="`${isRunning(measurements[heartbeat]) ? 'Stop meting' : 'Start meting'}: ${title(heartbeat)}`"
                :loading="measurements[heartbeat].state === 'stopping' || undefined"
                loading-text="Bezig met stoppen"
                data-test="live-toggle"
                @click="toggle(heartbeat)"
              ></nldd-button>
            </nldd-container>
          </nldd-container>
        </nldd-card>
      </nldd-collection>

      <nldd-title size="display-5"><h3>Logboek</h3></nldd-title>
      <nldd-table
        columns="minmax(7rem,1fr) repeat(3,minmax(9rem,1fr)) minmax(6rem,1fr) minmax(14rem,2fr)"
        accessible-label="Logboek van de live-verbindingen"
        data-test="live-log"
      >
        <nldd-table-row slot="header">
          <nldd-text-cell text="Meting"></nldd-text-cell>
          <nldd-text-cell text="Geopend"></nldd-text-cell>
          <nldd-text-cell text="Ingelogd"></nldd-text-cell>
          <nldd-text-cell text="Gesloten"></nldd-text-cell>
          <nldd-text-cell text="Duur"></nldd-text-cell>
          <nldd-text-cell text="Afloop"></nldd-text-cell>
        </nldd-table-row>
        <nldd-table-row
          v-for="connection in rows"
          :key="`${connection.startedAt}-${connection.heartbeat}-${connection.attempt}`"
          data-test="live-log-row"
        >
          <nldd-text-cell
            row-header
            :text="connection.attempt === 2 ? `${title(connection.heartbeat)}, tweede poging` : title(connection.heartbeat)"
          ></nldd-text-cell>
          <nldd-text-cell :text="formatTime(connection.openedAt)"></nldd-text-cell>
          <nldd-text-cell :text="formatTime(connection.readyAt)"></nldd-text-cell>
          <nldd-text-cell :text="formatTime(connection.closedAt)"></nldd-text-cell>
          <nldd-text-cell :text="formatDuration(connection)"></nldd-text-cell>
          <nldd-text-cell :text="outcome(connection)"></nldd-text-cell>
        </nldd-table-row>
        <nldd-inline-dialog slot="empty" text="Nog geen verbindingen gemeten"></nldd-inline-dialog>
      </nldd-table>

      <nldd-container layout="wrap" gap="8">
        <nldd-button
          appearance="secondary"
          size="md"
          :start-icon="copyIcon"
          :text="copyLabel"
          data-test="live-copy"
          @click="copyLog"
        ></nldd-button>
        <nldd-button
          appearance="neutral-transparent"
          size="md"
          start-icon="trash"
          text="Wis logboek"
          data-test="live-clear"
          @click="clear"
        ></nldd-button>
      </nldd-container>
      <span class="sr-only" role="status" aria-live="polite" data-test="live-copy-feedback">{{ copyFeedback }}</span>
    </nldd-container>
  </section>
</template>
