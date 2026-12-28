import { vi } from 'vitest'
import type { LiveProvider, LiveProviderLoader, LiveProviderOptions } from '../../src/live/connection'

type State = Record<string, unknown>

// Stands in for @hocuspocus/provider: no socket, and the test plays the server
// by calling the options the connection handed over.
export class FakeLiveProvider implements LiveProvider {
  // A new awareness starts out with an empty state of its own.
  localState: State | null = {}
  published: Array<State | null> = []
  awareness: NonNullable<LiveProvider['awareness']> = {
    getLocalState: () => this.localState,
    setLocalState: (state) => {
      this.localState = state
      this.published.push(state)
    },
  }
  authenticate = vi.fn(async () => {})
  sendStateless = vi.fn<(payload: string) => void>()
  disconnect = vi.fn()
  destroy = vi.fn()

  constructor(public options: LiveProviderOptions) {}

  // The socket opens and the server accepts the login.
  logIn(): void {
    this.options.onOpen()
    this.options.onAuthenticated()
  }

  receiveSignal(signal: unknown): void {
    this.options.onStateless({ payload: typeof signal === 'string' ? signal : JSON.stringify(signal) })
  }

  // Where the other tabs are now, each state under its `clientId`.
  receiveStates(states: State[]): void {
    this.options.onAwarenessChange({ states })
  }

  // The socket drops: the provider throws away the states of the others, then
  // tells the connection.
  drop(): void {
    this.options.onAwarenessChange({ states: [] })
    this.options.onClose()
  }
}

export function fakeLiveProviderLoader() {
  const providers: FakeLiveProvider[] = []
  const load = vi.fn<LiveProviderLoader>(async () => ({
    HocuspocusProvider: class extends FakeLiveProvider {
      constructor(options: LiveProviderOptions) {
        super(options)
        providers.push(this)
      }
    },
  }))
  return { load, providers }
}
