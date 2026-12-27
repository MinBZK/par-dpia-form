import { ref, shallowRef, type Ref, type ShallowRef } from 'vue'
import { getConfig } from '../config'
import type { Place } from './presence'

export type LiveState = 'off' | 'connecting' | 'connected' | 'disconnected' | 'refused'

export interface LiveSession {
  userId: string
  role: string | null
  // The largest update of the document that fits in a message, or null when
  // the server takes none over this connection.
  maxUpdateBytes: number | null
}

export type LiveSignal = { type: string } & Record<string, unknown>

// The part of @hocuspocus/provider this module uses. The default loader below
// only compiles while the real provider still fits it.
export interface LiveAwareness {
  getLocalState(): Record<string, unknown> | null
  setLocalState(state: Record<string, unknown> | null): void
}

export interface LiveProvider {
  awareness: LiveAwareness | null
  authenticate(): Promise<void>
  sendStateless(payload: string): void
  disconnect(): void
  destroy(): void
}

export interface LiveProviderOptions {
  url: string
  name: string
  token: () => Promise<string>
  delay: number
  onOpen: () => void
  onAuthenticated: () => void
  onAuthenticationFailed: (data: { reason: string }) => void
  onClose: () => void
  onStateless: (data: { payload: string }) => void
  onAwarenessChange: (data: { states: unknown[] }) => void
}

export type LiveProviderLoader = () => Promise<{
  HocuspocusProvider: new (options: LiveProviderOptions) => LiveProvider
}>

// Refused logins in a row before this tab gives up. The server closes the
// socket after the same number.
export const AUTH_ATTEMPTS = 3
export const AUTH_RETRY_DELAY_MS = 2000
// After a refusal that can pass by itself the tab starts over, slowly: a
// problem with checking tokens after a rollout, or a dead socket of this tab
// that still counts against the limit.
export const SLOW_RETRY_MIN_MS = 60_000
export const SLOW_RETRY_MAX_MS = 600_000
// How long a tab waits before it reconnects. A value per tab keeps every tab
// from coming back in the same second after a rollout. The provider gets the
// same value for its own attempts, and below its minimum of a second it never
// connects at all.
export const RECONNECT_DELAY_MIN_MS = 1000
export const RECONNECT_DELAY_MAX_MS = 5000
// A socket that opens and closes again without a login that held makes the
// next wait twice as long, up to this many times the tab's own value: 8 to
// 40 seconds, about where the provider stops for a socket that never opens.
// A multiple and not one ceiling, so the tabs stay as far apart as they were.
export const RECONNECT_GROWTH_MAX = 8
// A login that held this long puts the wait back at the tab's own value.
// Longer than the longest wait, so a server that takes a login and drops it
// within that time does not get every tab back at the short pace.
export const RECONNECT_SETTLED_MS = 60_000

const PLACE_KEYS = ['namespace', 'section', 'field'] as const

function samePlace(a: Record<string, unknown> | null, b: Place | null): boolean {
  if (a === null || b === null) return a === b
  return PLACE_KEYS.every((key) => a[key] === b[key])
}

export interface LiveConnection {
  state: Readonly<Ref<LiveState>>
  session: Readonly<Ref<LiveSession | null>>
  // The awareness states of every tab on this assessment, as they arrived.
  peerStates: Readonly<ShallowRef<readonly unknown[]>>
  connect(): Promise<void>
  // Starts over when the server refused with `forbidden`, and only then.
  retryAfterForbidden(): void
  setPosition(place: Place | null): void
  onSignal(type: string, listener: (signal: LiveSignal) => void): () => void
  // Does nothing without a connection: the provider would keep the message for
  // a later one.
  send(message: LiveSignal): void
  destroy(): void
}

export function createLiveConnection(options: {
  assessmentId: string
  getToken: () => Promise<string>
  loadProvider?: LiveProviderLoader
}): LiveConnection {
  // Dynamic, so the provider and Yjs stay out of the bundle of a tab that
  // never connects.
  const loadProvider = options.loadProvider ?? (() => import('@hocuspocus/provider'))

  const state = ref<LiveState>('off')
  const session = ref<LiveSession | null>(null)
  const peerStates = shallowRef<readonly unknown[]>([])
  const listeners = new Map<string, Set<(signal: LiveSignal) => void>>()

  let Provider: Awaited<ReturnType<LiveProviderLoader>>['HocuspocusProvider']
  let provider: LiveProvider | null = null
  // The tab's own wait before a new socket, and the wait of this moment.
  let baseDelay = 0
  let reconnectDelay = 0
  // Whether the socket of this provider has been open, and since when it is
  // logged in. On performance.now(): it measures time that has passed.
  let opened = false
  let loggedInSince: number | null = null
  let position: Place | null = null
  let started = false
  let destroyed = false
  let tokenFailed = false
  // This module closed the socket of the provider. A token that was on its
  // way can still fail after that, and the provider reports it all the same.
  let abandoned = false
  let refusals = 0
  let forbidden = false
  let slowRetryDelay = SLOW_RETRY_MIN_MS
  // The next login on this socket, the next socket, or once refused the next
  // round of logins.
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  // The provider reports a token it could not get as a refused login, with a
  // reason of its own making. The flag tells that apart from a server reason.
  async function token(): Promise<string> {
    try {
      const value = await options.getToken()
      tokenFailed = false
      // The server does not answer a token on a socket that is logged in, so
      // handing one over is all there is to wait for.
      if (loggedInSince !== null) refusals = 0
      return value
    } catch (error) {
      tokenFailed = true
      throw error
    }
  }

  function onAuthenticationFailed({ reason }: { reason: string }): void {
    // The timer is the next socket by now, and not this provider's to clear.
    if (abandoned) return
    clearTimeout(retryTimer)
    const unauthenticated = tokenFailed || reason === 'unauthenticated'
    // A token this tab could not get was never sent. The server refused
    // nothing, and a socket that was logged in still is.
    if (!tokenFailed) loggedInSince = null
    refusals += 1
    if (unauthenticated && refusals < AUTH_ATTEMPTS) {
      if (loggedInSince === null) state.value = 'connecting'
      retryTimer = setTimeout(() => void provider!.authenticate(), AUTH_RETRY_DELAY_MS)
      return
    }
    // Left alone the provider would keep reconnecting for as long as it is
    // allowed to.
    state.value = 'refused'
    abandoned = true
    provider!.disconnect()
    forbidden = !unauthenticated && reason === 'forbidden'
    // Any other reason, an unknown one included, does not pass by itself.
    if (!unauthenticated && reason !== 'too-many-connections') return
    retryTimer = setTimeout(startOver, slowRetryDelay)
    slowRetryDelay = Math.min(slowRetryDelay * 2, SLOW_RETRY_MAX_MS)
  }

  function startOver(): void {
    forbidden = false
    refusals = 0
    state.value = 'connecting'
    open()
  }

  function retryAfterForbidden(): void {
    if (forbidden) startOver()
  }

  function onStateless({ payload }: { payload: string }): void {
    let signal: unknown
    try {
      signal = JSON.parse(payload)
    } catch {
      return
    }
    if (typeof signal !== 'object' || signal === null) return
    const { type, userId, role, road } = signal as Record<string, unknown>
    if (typeof type !== 'string') return
    if (type === 'session' && typeof userId === 'string' && userId !== '') {
      const maxBytes = (road as { maxBytes?: unknown } | null | undefined)?.maxBytes
      session.value = {
        userId,
        role: typeof role === 'string' ? role : null,
        maxUpdateBytes: typeof maxBytes === 'number' ? maxBytes : null,
      }
    }
    listeners.get(type)?.forEach((listener) => listener(signal as LiveSignal))
  }

  function publish(): void {
    const awareness = provider?.awareness
    if (!awareness || samePlace(awareness.getLocalState(), position)) return
    awareness.setLocalState(position)
  }

  // A Yjs client id is public, and on the server the first tab to use one
  // keeps it. A provider comes with a new id, so every provider gets one
  // socket and the next socket a provider of its own.
  function reconnect(): void {
    opened = false
    // A login that was waiting to be retried belongs to the socket that goes.
    clearTimeout(retryTimer)
    state.value = 'disconnected'
    abandoned = true
    provider!.disconnect()
    if (loggedInSince !== null && performance.now() - loggedInSince >= RECONNECT_SETTLED_MS) {
      reconnectDelay = baseDelay
    }
    retryTimer = setTimeout(open, reconnectDelay)
    reconnectDelay = Math.min(reconnectDelay * 2, baseDelay * RECONNECT_GROWTH_MAX)
  }

  function open(): void {
    provider?.destroy()
    abandoned = false
    opened = false
    loggedInSince = null
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    provider = new Provider({
      url: `${scheme}//${window.location.host}/api/v1/live`,
      name: options.assessmentId.toLowerCase(),
      token,
      delay: baseDelay,
      onOpen: () => {
        opened = true
      },
      onAuthenticated: () => {
        loggedInSince = performance.now()
        refusals = 0
        slowRetryDelay = SLOW_RETRY_MIN_MS
        state.value = 'connected'
      },
      onAuthenticationFailed,
      onClose: () => {
        // Refused, the timer is the slow retry, and closing the socket is
        // this module's own doing.
        if (state.value === 'refused') return
        // A socket that never opened showed nobody its id, and the provider
        // keeps trying by itself.
        if (opened) reconnect()
        else state.value = 'disconnected'
      },
      onStateless,
      onAwarenessChange: ({ states }) => {
        const awareness = provider!.awareness
        // Only the server writes a user into a state. Under this tab's own id
        // it is the state of another tab, which has the id on the server.
        if (awareness?.getLocalState()?.user !== undefined) {
          awareness.setLocalState(position)
          reconnect()
          return
        }
        peerStates.value = states
      },
    })
    // A new awareness starts out with an empty state of its own, which would
    // list this tab as present before it has a position to give.
    publish()
  }

  async function connect(): Promise<void> {
    if (started || destroyed || !getConfig().liveEnabled) return
    started = true
    state.value = 'connecting'

    try {
      ;({ HocuspocusProvider: Provider } = await loadProvider())
    } catch {
      state.value = destroyed ? 'off' : 'disconnected'
      return
    }
    // Unmounted while the code was on its way.
    if (destroyed) return

    baseDelay = Math.round(
      RECONNECT_DELAY_MIN_MS + Math.random() * (RECONNECT_DELAY_MAX_MS - RECONNECT_DELAY_MIN_MS),
    )
    reconnectDelay = baseDelay
    open()
  }

  function setPosition(place: Place | null): void {
    position = place
    publish()
  }

  function onSignal(type: string, listener: (signal: LiveSignal) => void): () => void {
    const ofType = listeners.get(type) ?? new Set()
    listeners.set(type, ofType)
    ofType.add(listener)
    return () => ofType.delete(listener)
  }

  function send(message: LiveSignal): void {
    if (state.value === 'connected') provider!.sendStateless(JSON.stringify(message))
  }

  function destroy(): void {
    destroyed = true
    forbidden = false
    clearTimeout(retryTimer)
    provider?.destroy()
    provider = null
    listeners.clear()
    peerStates.value = []
    state.value = 'off'
  }

  return { state, session, peerStates, connect, retryAfterForbidden, setPosition, onSignal, send, destroy }
}
