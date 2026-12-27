import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  AUTH_ATTEMPTS,
  AUTH_RETRY_DELAY_MS,
  RECONNECT_DELAY_MAX_MS,
  RECONNECT_DELAY_MIN_MS,
  RECONNECT_GROWTH_MAX,
  RECONNECT_SETTLED_MS,
  SLOW_RETRY_MAX_MS,
  SLOW_RETRY_MIN_MS,
  createLiveConnection,
  type LiveProvider,
  type LiveProviderOptions,
} from '../../src/live/connection'
import { FakeLiveProvider, fakeLiveProviderLoader } from '../helpers/fakeLiveProvider'

const { config, defaultProviders } = vi.hoisted(() => ({
  config: { liveEnabled: true },
  defaultProviders: [] as unknown[],
}))

vi.mock('../../src/config', () => ({ getConfig: () => config }))

// Only the test of the default loader gets here: every other test hands in
// its own. No test opens a socket.
vi.mock('@hocuspocus/provider', () => ({
  HocuspocusProvider: class {
    awareness = null
    authenticate = vi.fn()
    disconnect = vi.fn()
    destroy = vi.fn()
    constructor(public options: LiveProviderOptions) {
      defaultProviders.push(this)
    }
  },
}))

const ASSESSMENT_ID = '0B7E2C1A-5D3F-4E8A-9C6B-1F2A3B4C5D6E'

function setup(getToken: () => Promise<string> = async () => 'token-1') {
  const { load, providers } = fakeLiveProviderLoader()
  const connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken, loadProvider: load })
  return { connection, load, providers }
}

// The first socket is open: every login and every drop below starts there.
async function connected(getToken?: () => Promise<string>) {
  const context = setup(getToken)
  await context.connection.connect()
  context.providers[0].options.onOpen()
  return { ...context, provider: context.providers[0] }
}

beforeEach(() => {
  vi.useFakeTimers()
  // The shortest reconnect delay, for every test that does not pick its own.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  config.liveEnabled = true
  defaultProviders.length = 0
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('with the flag off', () => {
  it('loads no live code and opens nothing', async () => {
    config.liveEnabled = false
    const { connection, load, providers } = setup()

    await connection.connect()

    expect(load).not.toHaveBeenCalled()
    expect(providers).toHaveLength(0)
    expect(connection.state.value).toBe('off')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('takes a position and a subscription without doing anything', async () => {
    config.liveEnabled = false
    const { connection, load } = setup()
    await connection.connect()

    connection.setPosition({ namespace: 'dpia', section: '2', field: null })
    const stop = connection.onSignal('changed', () => {})
    stop()
    connection.destroy()

    expect(load).not.toHaveBeenCalled()
    expect(connection.state.value).toBe('off')
  })
})

describe('connecting', () => {
  it('is off until asked to connect', () => {
    const { connection, load } = setup()
    expect(connection.state.value).toBe('off')
    expect(load).not.toHaveBeenCalled()
  })

  it('connects to the live endpoint of the page itself, for the assessment in lower case', async () => {
    const { provider, connection } = await connected()

    expect(provider.options.url).toBe(`ws://${window.location.host}/api/v1/live`)
    expect(provider.options.name).toBe('0b7e2c1a-5d3f-4e8a-9c6b-1f2a3b4c5d6e')
    expect(connection.state.value).toBe('connecting')
  })

  it('uses wss on a page served over https', async () => {
    vi.spyOn(window, 'location', 'get').mockReturnValue(
      { protocol: 'https:', host: 'invulhulpen.example.nl' } as Location,
    )
    const { provider } = await connected()
    expect(provider.options.url).toBe('wss://invulhulpen.example.nl/api/v1/live')
  })

  it('keeps the token out of the address and hands it over on request', async () => {
    const getToken = vi.fn(async () => 'geheim-token')
    const { provider } = await connected(getToken)

    expect(provider.options.url).not.toContain('geheim-token')
    expect(provider.options.url).not.toContain('?')
    // Only asked for when the provider wants one.
    expect(getToken).not.toHaveBeenCalled()
    await expect(provider.options.token()).resolves.toBe('geheim-token')
  })

  it('hands over a current token every time it is asked, also long after connecting', async () => {
    let current = 'token-1'
    const { provider } = await connected(async () => current)

    await expect(provider.options.token()).resolves.toBe('token-1')
    current = 'token-2'
    vi.advanceTimersByTime(60 * 60 * 1000)
    await expect(provider.options.token()).resolves.toBe('token-2')
  })

  it('picks the first reconnect delay at random within a few seconds', async () => {
    const random = vi.spyOn(Math, 'random')
    random.mockReturnValue(0)
    expect((await connected()).provider.options.delay).toBe(RECONNECT_DELAY_MIN_MS)
    random.mockReturnValue(0.5)
    expect((await connected()).provider.options.delay).toBe((RECONNECT_DELAY_MIN_MS + RECONNECT_DELAY_MAX_MS) / 2)
    random.mockReturnValue(0.999999)
    expect((await connected()).provider.options.delay).toBe(RECONNECT_DELAY_MAX_MS)
  })

  // The retry library behind the provider throws on a delay below the
  // provider's minimum of a second, and the tab then never connects.
  it('never picks a reconnect delay the provider cannot work with', () => {
    expect(RECONNECT_DELAY_MIN_MS).toBeGreaterThanOrEqual(1000)
    expect(RECONNECT_DELAY_MAX_MS).toBeGreaterThanOrEqual(RECONNECT_DELAY_MIN_MS)
  })

  it('makes one provider, however often it is asked to connect', async () => {
    const { connection, load, providers } = setup()
    await Promise.all([connection.connect(), connection.connect()])
    await connection.connect()
    expect(load).toHaveBeenCalledTimes(1)
    expect(providers).toHaveLength(1)
  })

  it('counts as connected once the login is accepted', async () => {
    const { connection, provider } = await connected()
    provider.options.onAuthenticated()
    expect(connection.state.value).toBe('connected')
  })

  it('counts as disconnected when the live code cannot be loaded, and leaves it there', async () => {
    const load = vi.fn().mockRejectedValue(new Error('chunk gone'))
    const connection = createLiveConnection({
      assessmentId: ASSESSMENT_ID,
      getToken: async () => 'token-1',
      loadProvider: load,
    })

    await connection.connect()
    await connection.connect()

    expect(connection.state.value).toBe('disconnected')
    expect(load).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('loads the real provider by itself when nothing else is handed in', async () => {
    const connection = createLiveConnection({ assessmentId: ASSESSMENT_ID, getToken: async () => 'token-1' })

    await connection.connect()

    expect(defaultProviders).toHaveLength(1)
    expect((defaultProviders[0] as { options: LiveProviderOptions }).options.name)
      .toBe(ASSESSMENT_ID.toLowerCase())
    // A provider without awareness has nowhere to put a position.
    expect(() => connection.setPosition({ namespace: 'dpia', section: '1', field: null })).not.toThrow()
    connection.destroy()
  })
})

describe('losing the connection', () => {
  it('counts as disconnected until the login on the next socket is accepted', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticated()

    provider.drop()
    expect(connection.state.value).toBe('disconnected')
    vi.advanceTimersByTime(provider.options.delay)
    expect(connection.state.value).toBe('disconnected')

    providers[1].logIn()
    expect(connection.state.value).toBe('connected')
  })

  // A Yjs client id comes with the provider, and on the server the first tab
  // that uses an id keeps it.
  it('gives the next socket a provider of its own, after the reconnect delay', async () => {
    const { provider, providers } = await connected()
    provider.options.onAuthenticated()

    provider.drop()
    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(provider.options.delay - 1)
    expect(providers).toHaveLength(1)
    expect(provider.destroy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(providers).toHaveLength(2)
    expect(provider.destroy).toHaveBeenCalledTimes(1)
    expect(providers[1].options.delay).toBe(provider.options.delay)
    expect(providers[1].options.name).toBe(provider.options.name)
    expect(providers[1].options.url).toBe(provider.options.url)
  })

  it('does so for every socket that opened, also one that closed before its login', async () => {
    const { providers } = await connected()

    for (let socket = 0; socket < 5; socket++) {
      providers[socket].drop()
      vi.advanceTimersByTime(providers[socket].options.delay * RECONNECT_GROWTH_MAX)
      expect(providers).toHaveLength(socket + 2)
      providers[socket + 1].options.onOpen()
    }

    expect(providers.slice(0, 5).map((provider) => provider.destroy.mock.calls.length)).toEqual([1, 1, 1, 1, 1])
    expect(providers[5].destroy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  // The provider reports one close more than once.
  it('makes one new provider, however often the close is reported', async () => {
    const { provider, providers } = await connected()
    for (let i = 0; i < 25; i++) provider.options.onClose()

    expect(vi.getTimerCount()).toBe(1)
    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(providers).toHaveLength(2)
  })

  it('leaves a socket that never opened to the provider: no timer of its own, no second provider', async () => {
    const { connection, providers } = setup()
    await connection.connect()
    const provider = providers[0]
    for (let i = 0; i < 25; i++) provider.options.onClose()

    expect(connection.state.value).toBe('disconnected')
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(providers).toHaveLength(1)
    expect(provider.disconnect).not.toHaveBeenCalled()
    expect(provider.authenticate).not.toHaveBeenCalled()
  })
})

// A server that takes the socket and closes it at the login, as with the
// database down, would otherwise get a socket of every tab every few seconds.
describe('sockets that keep closing', () => {
  // The waits before each next socket, for `count` sockets that open and are
  // closed, from the last provider on.
  function waits(providers: FakeLiveProvider[], count: number, logIn = false): number[] {
    const measured: number[] = []
    for (let n = 0; n < count; n++) {
      const sockets = providers.length
      if (logIn) providers[sockets - 1].options.onAuthenticated()
      providers[sockets - 1].drop()
      const from = performance.now()
      vi.advanceTimersToNextTimer()
      measured.push(performance.now() - from)
      expect(providers).toHaveLength(sockets + 1)
      providers[sockets].options.onOpen()
    }
    return measured
  }

  it('waits twice as long after every socket that closed without a login, up to eight times its own value', async () => {
    const { providers } = await connected()
    expect(waits(providers, 7)).toEqual([1000, 2000, 4000, 8000, 8000, 8000, 8000])
    expect(RECONNECT_GROWTH_MAX).toBe(8)
  })

  it('does the same when every login is accepted and the socket goes within the minute', async () => {
    const { providers } = await connected()
    expect(waits(providers, 5, true)).toEqual([1000, 2000, 4000, 8000, 8000])
  })

  it('keeps the tabs as far apart as they were: each grows from the value it drew', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const middle = await connected()
    expect(waits(middle.providers, 5)).toEqual([3000, 6000, 12_000, 24_000, 24_000])

    vi.spyOn(Math, 'random').mockReturnValue(1)
    const slowest = await connected()
    expect(waits(slowest.providers, 5)).toEqual([5000, 10_000, 20_000, 40_000, 40_000])
  })

  it('hands every provider the value of the tab itself, whatever the wait has grown to', async () => {
    const { providers } = await connected()
    waits(providers, 5)
    expect(providers.map((provider) => provider.options.delay)).toEqual(Array(6).fill(RECONNECT_DELAY_MIN_MS))
  })

  it('is back at its own value after a login that held for a minute, and not a moment sooner', async () => {
    const { providers } = await connected()
    expect(waits(providers, 4)).toEqual([1000, 2000, 4000, 8000])

    providers[4].options.onAuthenticated()
    vi.advanceTimersByTime(RECONNECT_SETTLED_MS - 1)
    expect(waits(providers, 1)).toEqual([8000])

    providers[5].options.onAuthenticated()
    vi.advanceTimersByTime(RECONNECT_SETTLED_MS)
    providers[5].drop()
    vi.advanceTimersByTime(RECONNECT_DELAY_MIN_MS)
    expect(providers).toHaveLength(7)
  })

  it('grows from its own value again after that', async () => {
    const { providers } = await connected()
    waits(providers, 4)
    providers[4].options.onAuthenticated()
    vi.advanceTimersByTime(RECONNECT_SETTLED_MS)

    expect(waits(providers, 3)).toEqual([1000, 2000, 4000])
  })

  it('does not count a socket that was open for a minute without a login as one that held', async () => {
    const { providers } = await connected()
    waits(providers, 2)
    vi.advanceTimersByTime(RECONNECT_SETTLED_MS * 2)

    expect(waits(providers, 1)).toEqual([4000])
  })

  it('does not count a login the server took back as one that held', async () => {
    const { providers } = await connected()
    waits(providers, 2)
    providers[2].options.onAuthenticated()
    providers[2].options.onAuthenticationFailed({ reason: 'unauthenticated' })
    vi.advanceTimersByTime(RECONNECT_SETTLED_MS)

    expect(waits(providers, 1)).toEqual([4000])
  })

  it('counts the minute from the login, not from the moment the socket opened', async () => {
    const { providers } = await connected()
    waits(providers, 2)
    vi.advanceTimersByTime(RECONNECT_SETTLED_MS - 1000)
    providers[2].options.onAuthenticated()
    vi.advanceTimersByTime(1000)

    expect(waits(providers, 1)).toEqual([4000])
  })

  it('measures that minute as time that passed, whatever the clock of the system says', async () => {
    const { providers } = await connected()
    waits(providers, 2)
    providers[2].options.onAuthenticated()
    vi.setSystemTime(Date.now() + 3_600_000)

    expect(waits(providers, 1)).toEqual([4000])
  })
})

describe('a refused login', () => {
  it('tries again with a fresh token when the server says unauthenticated', async () => {
    const { connection, provider } = await connected()

    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    expect(provider.authenticate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)

    expect(provider.authenticate).toHaveBeenCalledTimes(1)
    expect(provider.disconnect).not.toHaveBeenCalled()
    expect(connection.state.value).toBe('connecting')
  })

  it('no longer counts as connected while a login that expired is tried again', async () => {
    const { connection, provider } = await connected()
    provider.options.onAuthenticated()
    expect(connection.state.value).toBe('connected')

    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    expect(connection.state.value).toBe('connecting')

    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    provider.options.onAuthenticated()
    expect(connection.state.value).toBe('connected')
  })

  it('stops for the time being after a few refusals in a row', async () => {
    const { connection, provider } = await connected()

    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt++) {
      provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }

    expect(provider.authenticate).toHaveBeenCalledTimes(AUTH_ATTEMPTS - 1)
    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    expect(connection.state.value).toBe('refused')
  })

  it('starts counting again after a login that was accepted', async () => {
    const { connection, provider } = await connected()

    for (let round = 0; round < 5; round++) {
      provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
      provider.options.onAuthenticated()
    }

    expect(provider.disconnect).not.toHaveBeenCalled()
    expect(connection.state.value).toBe('connected')
  })

  it('does not stack retries when refusals come in quick succession', async () => {
    const { provider } = await connected()

    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)

    expect(provider.authenticate).toHaveBeenCalledTimes(1)
  })

  it.each(['forbidden', 'too-many-connections'])('stops at once on %s', async (reason) => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticated()

    provider.options.onAuthenticationFailed({ reason })

    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    expect(provider.authenticate).not.toHaveBeenCalled()
    expect(connection.state.value).toBe('refused')
    // The socket closing after that does not read as a connection that may return.
    provider.options.onClose()
    expect(connection.state.value).toBe('refused')
    vi.advanceTimersByTime(provider.options.delay)
    expect(providers).toHaveLength(1)
  })

  it.each(['forbidden', 'permission-denied', '', 'Unauthorized', 'iets nieuws uit een latere versie'])(
    'treats the reason "%s" as no access, for good',
    async (reason) => {
      const { connection, provider, providers } = await connected()

      provider.options.onAuthenticationFailed({ reason })
      expect(provider.disconnect).toHaveBeenCalledTimes(1)
      expect(connection.state.value).toBe('refused')
      expect(vi.getTimerCount()).toBe(0)

      vi.advanceTimersByTime(24 * 60 * 60 * 1000)
      expect(providers).toHaveLength(1)
      expect(connection.state.value).toBe('refused')
    },
  )

  it('logs in once on the next socket when the socket drops while a retry was waiting', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })

    provider.drop()
    expect(connection.state.value).toBe('disconnected')
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)

    // A provider logs in by itself when its socket opens.
    expect(providers).toHaveLength(2)
    expect(provider.authenticate).not.toHaveBeenCalled()
    expect(providers[1].authenticate).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('treats an ended session as unauthenticated and stops after a few tries', async () => {
    const getToken = vi.fn().mockRejectedValue(new Error('Sessie verlopen'))
    const { connection, provider } = await connected(getToken)

    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt++) {
      await expect(provider.options.token()).rejects.toThrow('Sessie verlopen')
      // What the provider makes of a token it could not get.
      provider.options.onAuthenticationFailed({
        reason: 'Failed to get token during sendToken(): Error: Sessie verlopen',
      })
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }

    expect(provider.authenticate).toHaveBeenCalledTimes(AUTH_ATTEMPTS - 1)
    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    expect(connection.state.value).toBe('refused')
  })

  it('reads a server reason for what it is once the token works again', async () => {
    const getToken = vi.fn()
      .mockRejectedValueOnce(new Error('even geen netwerk'))
      .mockResolvedValue('token-2')
    const { connection, provider } = await connected(getToken)

    await expect(provider.options.token()).rejects.toThrow()
    provider.options.onAuthenticationFailed({ reason: 'Failed to get token during sendToken(): Error' })
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    expect(connection.state.value).toBe('connecting')

    await expect(provider.options.token()).resolves.toBe('token-2')
    provider.options.onAuthenticationFailed({ reason: 'forbidden' })
    expect(connection.state.value).toBe('refused')
  })
})

// The server asks a socket that is logged in for a newer token and does not
// answer the one it gets. The provider reports a token it could not get there
// the way it reports a refused login.
describe('a token that cannot be had on a socket that is logged in', () => {
  const NO_TOKEN = { reason: 'Failed to get token during sendToken(): Error: even geen netwerk' }

  async function loggedIn(getToken: () => Promise<string>) {
    const context = await connected(getToken)
    context.provider.options.onAuthenticated()
    return context
  }

  it('leaves the connection connected and hands the token over a moment later', async () => {
    const getToken = vi.fn().mockRejectedValueOnce(new Error('even geen netwerk')).mockResolvedValue('token-2')
    const { connection, provider } = await loggedIn(getToken)

    await expect(provider.options.token()).rejects.toThrow()
    provider.options.onAuthenticationFailed(NO_TOKEN)
    expect(connection.state.value).toBe('connected')
    expect(provider.authenticate).not.toHaveBeenCalled()

    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    expect(provider.authenticate).toHaveBeenCalledTimes(1)
    await expect(provider.options.token()).resolves.toBe('token-2')
    expect(connection.state.value).toBe('connected')
    expect(provider.disconnect).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts counting again once a token was handed over', async () => {
    const getToken = vi.fn()
    const { connection, provider } = await loggedIn(getToken)

    for (let round = 0; round < 5; round++) {
      for (let failure = 1; failure < AUTH_ATTEMPTS; failure++) {
        getToken.mockRejectedValueOnce(new Error('even geen netwerk'))
        await expect(provider.options.token()).rejects.toThrow()
        provider.options.onAuthenticationFailed(NO_TOKEN)
        vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
      }
      getToken.mockResolvedValueOnce('token-2')
      await provider.options.token()
    }

    expect(connection.state.value).toBe('connected')
    expect(provider.disconnect).not.toHaveBeenCalled()
  })

  it('gives the socket up after a few in a row, and starts over later', async () => {
    const getToken = vi.fn().mockRejectedValue(new Error('Sessie verlopen'))
    const { connection, provider, providers } = await loggedIn(getToken)

    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt++) {
      expect(connection.state.value).toBe('connected')
      await expect(provider.options.token()).rejects.toThrow()
      provider.options.onAuthenticationFailed(NO_TOKEN)
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }

    expect(connection.state.value).toBe('refused')
    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS)
    expect(providers).toHaveLength(2)
  })

  it('counts as logging in again when the server itself refuses', async () => {
    const { connection, provider } = await loggedIn(async () => 'token-1')

    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    expect(connection.state.value).toBe('connecting')

    // From here a token that cannot be had is a login that did not happen.
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    provider.options.onAuthenticated()
    expect(connection.state.value).toBe('connected')
  })

  it('keeps counting the refusals of a socket that is not logged in, whatever tokens it hands over', async () => {
    const { connection, provider } = await connected(async () => 'token-1')

    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt++) {
      await provider.options.token()
      provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }

    expect(connection.state.value).toBe('refused')
  })

  it('does not take a token that could not be had before the login for one after it', async () => {
    const getToken = vi.fn().mockRejectedValueOnce(new Error('even geen netwerk')).mockResolvedValue('token-2')
    const { connection, provider } = await connected(getToken)

    await expect(provider.options.token()).rejects.toThrow()
    provider.options.onAuthenticationFailed(NO_TOKEN)
    expect(connection.state.value).toBe('connecting')
  })

  it('is over with the socket: on the next one a token that cannot be had is a login that did not happen', async () => {
    const getToken = vi.fn().mockResolvedValue('token-1')
    const { connection, provider, providers } = await loggedIn(getToken)
    provider.drop()
    vi.advanceTimersByTime(provider.options.delay)
    providers[1].options.onOpen()

    getToken.mockRejectedValueOnce(new Error('even geen netwerk'))
    await expect(providers[1].options.token()).rejects.toThrow()
    providers[1].options.onAuthenticationFailed(NO_TOKEN)
    expect(connection.state.value).toBe('connecting')
  })

  it('does not take the minute it waits after giving the socket up for a login that held', async () => {
    const getToken = vi.fn().mockResolvedValue('token-1')
    const { provider, providers } = await loggedIn(getToken)
    provider.drop()
    vi.advanceTimersByTime(RECONNECT_DELAY_MIN_MS)
    providers[1].options.onOpen()
    providers[1].options.onAuthenticated()

    getToken.mockRejectedValue(new Error('Sessie verlopen'))
    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt++) {
      await expect(providers[1].options.token()).rejects.toThrow()
      providers[1].options.onAuthenticationFailed(NO_TOKEN)
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS)
    expect(providers).toHaveLength(3)

    // The second socket in a row that closed: twice the tab's own wait.
    providers[2].options.onOpen()
    providers[2].drop()
    vi.advanceTimersByTime(RECONNECT_DELAY_MIN_MS * 2 - 1)
    expect(providers).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(providers).toHaveLength(4)
  })
})

// A provider whose socket is closed still reports the token it could not get.
describe('a token that fails after its socket is gone', () => {
  const NO_TOKEN = { reason: 'Failed to get token during sendToken(): Error: even geen netwerk' }

  async function failLate(provider: FakeLiveProvider) {
    await expect(provider.options.token()).rejects.toThrow()
    provider.options.onAuthenticationFailed(NO_TOKEN)
  }

  it('opens the next socket all the same after a socket that was logged in dropped', async () => {
    const getToken = vi.fn().mockResolvedValue('token-1')
    const { connection, provider, providers } = await connected(getToken)
    provider.options.onAuthenticated()
    provider.drop()

    getToken.mockRejectedValueOnce(new Error('even geen netwerk'))
    await failLate(provider)

    expect(connection.state.value).toBe('disconnected')
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(provider.options.delay - 1)
    expect(providers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(providers).toHaveLength(2)
    expect(provider.authenticate).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does so too when the socket dropped before its login', async () => {
    const getToken = vi.fn().mockRejectedValueOnce(new Error('even geen netwerk')).mockResolvedValue('token-2')
    const { connection, provider, providers } = await connected(getToken)
    provider.drop()

    await failLate(provider)

    expect(connection.state.value).toBe('disconnected')
    vi.advanceTimersByTime(provider.options.delay)
    expect(providers).toHaveLength(2)
    expect(provider.authenticate).not.toHaveBeenCalled()
  })

  it('does not use up the logins of the next socket', async () => {
    const getToken = vi.fn().mockResolvedValue('token-1')
    const { connection, provider, providers } = await connected(getToken)
    provider.drop()
    for (let failure = 0; failure < AUTH_ATTEMPTS; failure++) {
      getToken.mockRejectedValueOnce(new Error('even geen netwerk'))
      await failLate(provider)
    }
    vi.advanceTimersByTime(provider.options.delay)
    providers[1].options.onOpen()

    // The provider gets a token for the login on its new socket.
    await providers[1].options.token()
    for (let attempt = 1; attempt < AUTH_ATTEMPTS; attempt++) {
      providers[1].options.onAuthenticationFailed({ reason: 'unauthenticated' })
      expect(connection.state.value).toBe('connecting')
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }
    expect(providers[1].authenticate).toHaveBeenCalledTimes(AUTH_ATTEMPTS - 1)
  })

  it('leaves the slow retry alone after a socket this tab gave up itself', async () => {
    const getToken = vi.fn().mockResolvedValue('token-1')
    const { connection, provider, providers } = await connected(getToken)
    provider.options.onAuthenticated()
    provider.options.onAuthenticationFailed({ reason: 'too-many-connections' })

    getToken.mockRejectedValueOnce(new Error('even geen netwerk'))
    await failLate(provider)

    expect(connection.state.value).toBe('refused')
    expect(provider.disconnect).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS - 1)
    expect(providers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(providers).toHaveLength(2)
    expect(provider.authenticate).not.toHaveBeenCalled()
  })

  it('stays refused, with no timer, after a refusal that does not pass by itself', async () => {
    const getToken = vi.fn().mockResolvedValue('token-1')
    const { connection, provider } = await connected(getToken)
    provider.options.onAuthenticated()
    provider.options.onAuthenticationFailed({ reason: 'forbidden' })

    getToken.mockRejectedValueOnce(new Error('even geen netwerk'))
    await failLate(provider)

    expect(connection.state.value).toBe('refused')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('starting over after a refusal that can pass by itself', () => {
  function refuseARound(provider: FakeLiveProvider, reason = 'unauthenticated'): void {
    provider.options.onOpen()
    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt++) {
      provider.options.onAuthenticationFailed({ reason })
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }
  }

  it('opens a new socket, with a provider of its own, a minute after the logins were used up', async () => {
    const { connection, provider, providers } = await connected()
    refuseARound(provider)
    expect(connection.state.value).toBe('refused')

    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS - AUTH_RETRY_DELAY_MS - 1)
    expect(providers).toHaveLength(1)
    vi.advanceTimersByTime(1)

    expect(providers).toHaveLength(2)
    expect(provider.destroy).toHaveBeenCalledTimes(1)
    expect(connection.state.value).toBe('connecting')
    providers[1].logIn()
    expect(connection.state.value).toBe('connected')
  })

  it('gets a full round of logins again', async () => {
    const { connection, provider, providers } = await connected()
    refuseARound(provider)
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS)
    const next = providers[1]
    next.options.onOpen()

    next.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    expect(connection.state.value).toBe('connecting')
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    next.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)

    expect(next.authenticate).toHaveBeenCalledTimes(AUTH_ATTEMPTS - 1)
    expect(next.disconnect).not.toHaveBeenCalled()
    next.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    expect(next.disconnect).toHaveBeenCalledTimes(1)
    expect(connection.state.value).toBe('refused')
  })

  it('waits twice as long after every round, up to ten minutes', async () => {
    const { providers } = await connected()
    const waited: number[] = []

    for (let round = 0; round < 6; round++) {
      refuseARound(providers[round])
      // The last refusal of the round came one retry delay ago.
      let ms = AUTH_RETRY_DELAY_MS
      while (providers.length === round + 1 && ms < 2 * SLOW_RETRY_MAX_MS) {
        vi.advanceTimersByTime(1000)
        ms += 1000
      }
      waited.push(ms)
    }

    expect(waited).toEqual([60_000, 120_000, 240_000, 480_000, 600_000, 600_000])
    expect(SLOW_RETRY_MIN_MS).toBe(60_000)
    expect(SLOW_RETRY_MAX_MS).toBe(600_000)
  })

  it('starts at a minute again after a login that was accepted', async () => {
    const { providers } = await connected()
    refuseARound(providers[0])
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS)
    refuseARound(providers[1])
    vi.advanceTimersByTime(2 * SLOW_RETRY_MIN_MS)
    providers[2].logIn()

    refuseARound(providers[2])
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS - AUTH_RETRY_DELAY_MS - 1)
    expect(providers).toHaveLength(3)
    vi.advanceTimersByTime(1)

    expect(providers).toHaveLength(4)
  })

  it('comes back the same way when the server had too many connections', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticated()

    provider.options.onAuthenticationFailed({ reason: 'too-many-connections' })
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS - 1)
    expect(providers).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(providers).toHaveLength(2)

    providers[1].options.onOpen()
    providers[1].options.onAuthenticationFailed({ reason: 'too-many-connections' })
    expect(connection.state.value).toBe('refused')
    vi.advanceTimersByTime(2 * SLOW_RETRY_MIN_MS - 1)
    expect(providers).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(providers).toHaveLength(3)
  })

  it('leaves the socket of that new provider to the provider while it has not opened', async () => {
    const { connection, provider, providers } = await connected()
    refuseARound(provider)
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS)

    for (let i = 0; i < 5; i++) providers[1].options.onClose()

    expect(connection.state.value).toBe('disconnected')
    expect(vi.getTimerCount()).toBe(0)
    expect(providers[1].disconnect).not.toHaveBeenCalled()
  })

  it('keeps waiting when the socket closes after the refusal', async () => {
    const { connection, provider, providers } = await connected()
    refuseARound(provider)

    provider.drop()
    expect(connection.state.value).toBe('refused')
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS - AUTH_RETRY_DELAY_MS - 1)
    expect(providers).toHaveLength(1)
    vi.advanceTimersByTime(1)

    expect(providers).toHaveLength(2)
  })

  it('keeps one timer, and none once the editor closes', async () => {
    const { connection, provider, providers } = await connected()
    refuseARound(provider)
    expect(vi.getTimerCount()).toBe(1)

    connection.destroy()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(SLOW_RETRY_MAX_MS)
    expect(providers).toHaveLength(1)
  })
})

describe('starting over after forbidden, when asked to', () => {
  it('opens a new socket at once, with a provider of its own', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticated()
    provider.options.onAuthenticationFailed({ reason: 'forbidden' })
    expect(connection.state.value).toBe('refused')

    connection.retryAfterForbidden()

    expect(providers).toHaveLength(2)
    expect(provider.destroy).toHaveBeenCalledTimes(1)
    expect(connection.state.value).toBe('connecting')
    providers[1].logIn()
    expect(connection.state.value).toBe('connected')
  })

  it('does so once per refusal, and again after the next one', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticationFailed({ reason: 'forbidden' })

    connection.retryAfterForbidden()
    connection.retryAfterForbidden()
    expect(providers).toHaveLength(2)

    providers[1].options.onOpen()
    providers[1].options.onAuthenticationFailed({ reason: 'forbidden' })
    expect(connection.state.value).toBe('refused')
    connection.retryAfterForbidden()
    expect(providers).toHaveLength(3)
  })

  it('gets a full round of logins on that socket', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    provider.options.onAuthenticationFailed({ reason: 'forbidden' })
    connection.retryAfterForbidden()
    const next = providers[1]
    next.options.onOpen()

    for (let attempt = 1; attempt < AUTH_ATTEMPTS; attempt++) {
      next.options.onAuthenticationFailed({ reason: 'unauthenticated' })
      expect(connection.state.value).toBe('connecting')
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }

    expect(next.authenticate).toHaveBeenCalledTimes(AUTH_ATTEMPTS - 1)
    expect(next.disconnect).not.toHaveBeenCalled()
  })

  it.each([
    ['too-many-connections', 1],
    ['unauthenticated', AUTH_ATTEMPTS],
    ['iets nieuws uit een latere versie', 1],
  ])('leaves a connection refused as "%s" alone', async (reason, times) => {
    const { connection, provider, providers } = await connected()
    for (let attempt = 1; attempt <= times; attempt++) {
      provider.options.onAuthenticationFailed({ reason })
      if (attempt < times) vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }
    expect(connection.state.value).toBe('refused')
    const timers = vi.getTimerCount()

    connection.retryAfterForbidden()

    expect(providers).toHaveLength(1)
    expect(connection.state.value).toBe('refused')
    expect(vi.getTimerCount()).toBe(timers)
  })

  it('leaves alone a login that failed for want of a token, whatever the provider calls it', async () => {
    const getToken = vi.fn().mockRejectedValue(new Error('forbidden'))
    const { connection, provider, providers } = await connected(getToken)
    for (let attempt = 1; attempt <= AUTH_ATTEMPTS; attempt++) {
      await expect(provider.options.token()).rejects.toThrow()
      provider.options.onAuthenticationFailed({ reason: 'forbidden' })
      vi.advanceTimersByTime(AUTH_RETRY_DELAY_MS)
    }
    expect(connection.state.value).toBe('refused')

    connection.retryAfterForbidden()

    expect(providers).toHaveLength(1)
  })

  it('does nothing while the connection is up, coming up or not asked for', async () => {
    const { connection, providers } = setup()
    connection.retryAfterForbidden()
    expect(providers).toHaveLength(0)

    await connection.connect()
    connection.retryAfterForbidden()
    providers[0].logIn()
    connection.retryAfterForbidden()
    providers[0].drop()
    connection.retryAfterForbidden()

    expect(providers).toHaveLength(1)
    expect(connection.state.value).toBe('disconnected')
  })

  it('does nothing once the slow retry after a later refusal is what the tab waits for', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticationFailed({ reason: 'forbidden' })
    connection.retryAfterForbidden()
    providers[1].options.onOpen()
    providers[1].options.onAuthenticationFailed({ reason: 'too-many-connections' })

    connection.retryAfterForbidden()

    expect(providers).toHaveLength(2)
    vi.advanceTimersByTime(SLOW_RETRY_MIN_MS)
    expect(providers).toHaveLength(3)
  })

  it('does nothing after the editor closed', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticationFailed({ reason: 'forbidden' })
    connection.destroy()

    connection.retryAfterForbidden()

    expect(providers).toHaveLength(1)
    expect(connection.state.value).toBe('off')
  })
})

describe('signals from the server', () => {
  it('learns its own user id and role from the session signal', async () => {
    const { connection, provider } = await connected()
    expect(connection.session.value).toBeNull()

    provider.receiveSignal({ type: 'session', userId: 'user-7', role: 'editor' })
    expect(connection.session.value).toEqual({ userId: 'user-7', role: 'editor', maxUpdateBytes: null })

    provider.receiveSignal({ type: 'session', userId: 'user-7', role: 'viewer', nieuw: true })
    expect(connection.session.value).toEqual({ userId: 'user-7', role: 'viewer', maxUpdateBytes: null })
  })

  it('keeps what it knew when a session signal carries no usable id', async () => {
    const { connection, provider } = await connected()
    provider.receiveSignal({ type: 'session', userId: 'user-7', role: 'editor' })

    provider.receiveSignal({ type: 'session' })
    provider.receiveSignal({ type: 'session', userId: '' })
    provider.receiveSignal({ type: 'session', userId: 12 })
    expect(connection.session.value).toEqual({ userId: 'user-7', role: 'editor', maxUpdateBytes: null })

    provider.receiveSignal({ type: 'session', userId: 'user-7', role: 3 })
    expect(connection.session.value).toEqual({ userId: 'user-7', role: null, maxUpdateBytes: null })
  })

  it('learns whether the server takes updates over this connection, and how large', async () => {
    const { connection, provider } = await connected()
    const sessionWith = (road: unknown) => {
      provider.receiveSignal({ type: 'session', userId: 'user-7', role: 'editor', road })
      return connection.session.value?.maxUpdateBytes
    }

    expect(sessionWith({ maxBytes: 1000 })).toBe(1000)
    expect(sessionWith({ maxBytes: '1000' })).toBeNull()
    expect(sessionWith({})).toBeNull()
    expect(sessionWith(null)).toBeNull()
  })

  it('sends a signal while it is logged in, and drops it otherwise', async () => {
    const { connection, provider } = await connected()
    connection.send({ type: 'write', n: 1 })
    expect(provider.sendStateless).not.toHaveBeenCalled()

    provider.options.onAuthenticated()
    connection.send({ type: 'write', n: 2 })
    expect(provider.sendStateless).toHaveBeenCalledExactlyOnceWith('{"type":"write","n":2}')

    provider.drop()
    connection.send({ type: 'write', n: 3 })
    expect(provider.sendStateless).toHaveBeenCalledTimes(1)
  })

  it('hands a signal to whoever subscribed to its type, until they unsubscribe', async () => {
    const { connection, provider } = await connected()
    const changed = vi.fn()
    const other = vi.fn()
    const stop = connection.onSignal('changed', changed)
    connection.onSignal('changed', other)

    provider.receiveSignal({ type: 'changed', revision: 12 })
    expect(changed).toHaveBeenCalledExactlyOnceWith({ type: 'changed', revision: 12 })
    expect(other).toHaveBeenCalledTimes(1)

    stop()
    provider.receiveSignal({ type: 'changed' })
    expect(changed).toHaveBeenCalledTimes(1)
    expect(other).toHaveBeenCalledTimes(2)
  })

  it('ignores the heartbeat, an unknown type and anything that is no signal, without a sound', async () => {
    const { connection, provider } = await connected()
    const changed = vi.fn()
    connection.onSignal('changed', changed)
    const consoleSpies = (['log', 'info', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level))
    provider.options.onAuthenticated()

    for (const signal of [
      { type: 'heartbeat' },
      { type: 'iets-uit-een-latere-versie', data: [1, 2] },
      { type: 7 },
      { geen: 'type' },
      'geen json {',
      '"tekst"',
      'null',
      '[1,2]',
      '',
    ]) {
      expect(() => provider.receiveSignal(signal)).not.toThrow()
    }

    expect(changed).not.toHaveBeenCalled()
    expect(connection.session.value).toBeNull()
    expect(connection.state.value).toBe('connected')
    expect(provider.disconnect).not.toHaveBeenCalled()
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled()
  })
})

describe('presence', () => {
  it('does not list this tab as present before it has a position', async () => {
    const { provider } = await connected()
    expect(provider.localState).toBeNull()
  })

  it('publishes the position, and never a user', async () => {
    const { connection, provider } = await connected()

    connection.setPosition({ namespace: 'dpia', section: '2', field: '2.1.3[0]' })

    expect(provider.localState).toEqual({ namespace: 'dpia', section: '2', field: '2.1.3[0]' })
    expect(provider.localState).not.toHaveProperty('user')
  })

  it('publishes a position that was set before the connection existed', async () => {
    const { connection, providers } = setup()
    connection.setPosition({ namespace: 'iama', section: '1.0', field: null })

    await connection.connect()

    expect(providers[0].localState).toEqual({ namespace: 'iama', section: '1.0', field: null })
  })

  it('sends nothing when the position is the one already out', async () => {
    const { connection, provider } = await connected()
    connection.setPosition({ namespace: 'dpia', section: '2', field: null })
    const sent = provider.published.length

    connection.setPosition({ namespace: 'dpia', section: '2', field: null })
    expect(provider.published).toHaveLength(sent)

    connection.setPosition({ namespace: 'dpia', section: '2', field: '2.1' })
    connection.setPosition({ namespace: 'dpia', section: '3', field: '2.1' })
    connection.setPosition({ namespace: 'prescan', section: '3', field: '2.1' })
    expect(provider.published).toHaveLength(sent + 3)
  })

  it('takes its state away on request and puts it back', async () => {
    const { connection, provider } = await connected()
    const place = { namespace: 'dpia', section: '2', field: null }
    connection.setPosition(place)

    connection.setPosition(null)
    expect(provider.localState).toBeNull()
    const sent = provider.published.length
    connection.setPosition(null)
    expect(provider.published).toHaveLength(sent)

    connection.setPosition(place)
    expect(provider.localState).toEqual(place)
  })

  it('puts the state back when the provider dropped it by itself', async () => {
    const { connection, provider } = await connected()
    const place = { namespace: 'dpia', section: '2', field: null }
    connection.setPosition(place)

    // What the provider does on pagehide.
    provider.localState = null
    connection.setPosition(place)

    expect(provider.localState).toEqual(place)
  })

  it('gives its place to the provider of the next socket, and lists nobody in between', async () => {
    const { connection, provider, providers } = await connected()
    const place = { namespace: 'dpia', section: '2', field: null }
    const noor = { clientId: 7, user: { id: 'u-noor', name: 'Noor' }, section: '2' }
    provider.options.onAuthenticated()
    connection.setPosition(place)
    provider.receiveStates([noor])
    expect(connection.peerStates.value).toEqual([noor])

    provider.drop()
    expect(connection.peerStates.value).toEqual([])
    vi.advanceTimersByTime(provider.options.delay)

    expect(providers[1].localState).toEqual(place)
    providers[1].logIn()
    providers[1].receiveStates([noor])
    expect(connection.peerStates.value).toEqual([noor])
  })

  it('gives the next provider the place of that moment, not the one it had at the drop', async () => {
    const { connection, provider, providers } = await connected()
    connection.setPosition({ namespace: 'dpia', section: '2', field: null })

    provider.drop()
    connection.setPosition({ namespace: 'dpia', section: '3', field: '3.1' })
    vi.advanceTimersByTime(provider.options.delay)

    expect(providers[1].localState).toEqual({ namespace: 'dpia', section: '3', field: '3.1' })
  })

  // On the server the first tab that uses a client id keeps it, and what the
  // other tab sends under it afterwards is dropped without a word.
  describe('when a state of another tab arrives under its own client id', () => {
    const noor = { clientId: 7, user: { id: 'u-noor', name: 'Noor' }, section: '3' }

    // What y-protocols does with a state for its own id that carries a higher
    // clock: it takes the place of the state this tab gave.
    function takeOver(provider: FakeLiveProvider, state: Record<string, unknown>): void {
      provider.localState = state
      provider.receiveStates([noor, { clientId: 1, ...state }])
    }

    it.each([
      ['at another place', { namespace: 'dpia', section: '9', field: null }],
      ['at the same place', { namespace: 'dpia', section: '2', field: '2.1' }],
    ])('keeps what it shows and what it says, %s', async (_, where) => {
      const { connection, provider } = await connected()
      const place = { namespace: 'dpia', section: '2', field: '2.1' }
      provider.options.onAuthenticated()
      connection.setPosition(place)
      provider.receiveStates([noor])
      const sent = provider.published.length

      takeOver(provider, { user: { id: 'u-ali', name: 'Ali' }, ...where })

      expect(provider.localState).toEqual(place)
      expect(provider.published).toHaveLength(sent + 1)
      expect(connection.peerStates.value).toEqual([noor])
    })

    it('takes that state away again while it has no place to give', async () => {
      const { connection, provider } = await connected()
      provider.options.onAuthenticated()
      provider.receiveStates([noor])

      takeOver(provider, { user: { id: 'u-ali', name: 'Ali' }, namespace: 'dpia', section: '9', field: null })

      expect(provider.localState).toBeNull()
      expect(connection.peerStates.value).toEqual([noor])
    })

    it('leaves that socket and comes back on a new one, with a provider of its own', async () => {
      const { connection, provider, providers } = await connected()
      const place = { namespace: 'dpia', section: '2', field: '2.1' }
      provider.options.onAuthenticated()
      connection.setPosition(place)

      takeOver(provider, { user: { id: 'u-ali', name: 'Ali' }, namespace: 'dpia', section: '9', field: null })
      expect(provider.disconnect).toHaveBeenCalledTimes(1)
      expect(connection.state.value).toBe('disconnected')
      // The socket closes because of that, and the others go with it.
      provider.drop()
      expect(vi.getTimerCount()).toBe(1)
      vi.advanceTimersByTime(provider.options.delay - 1)
      expect(providers).toHaveLength(1)
      vi.advanceTimersByTime(1)

      expect(providers).toHaveLength(2)
      expect(provider.destroy).toHaveBeenCalledTimes(1)
      expect(providers[1].localState).toEqual(place)
      providers[1].logIn()
      expect(connection.state.value).toBe('connected')
    })
  })

  it('connects, drops and comes back without a sound when the provider has no awareness', async () => {
    const { connection, provider, providers } = await connected()
    ;(provider as LiveProvider).awareness = null
    connection.setPosition({ namespace: 'dpia', section: '2', field: null })

    provider.options.onAuthenticated()
    provider.receiveStates([{ clientId: 7 }])
    expect(connection.peerStates.value).toEqual([{ clientId: 7 }])
    provider.drop()
    vi.advanceTimersByTime(provider.options.delay)
    ;(providers[1] as LiveProvider).awareness = null
    providers[1].logIn()

    expect(connection.state.value).toBe('connected')
  })

  it('passes on the states of every tab as they arrive', async () => {
    const { connection, provider } = await connected()
    const states = [{ clientId: 1, user: { id: 'u-1', name: 'Noor' } }, { clientId: 2 }]

    provider.receiveStates(states)

    expect(connection.peerStates.value).toEqual(states)
  })
})

describe('leaving the assessment', () => {
  it('destroys the provider and leaves nothing running', async () => {
    const { connection, provider } = await connected()
    provider.options.onAuthenticated()
    provider.receiveStates([{ clientId: 1, user: { id: 'u-1', name: 'Noor' } }])
    provider.options.onAuthenticationFailed({ reason: 'unauthenticated' })
    expect(vi.getTimerCount()).toBe(1)

    connection.destroy()

    expect(provider.destroy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(connection.state.value).toBe('off')
    expect(connection.peerStates.value).toEqual([])
    vi.advanceTimersByTime(60_000)
    expect(provider.authenticate).not.toHaveBeenCalled()
  })

  it('opens no new socket when the editor closes while it waits to reconnect', async () => {
    const { connection, provider, providers } = await connected()
    provider.options.onAuthenticated()
    provider.drop()
    expect(vi.getTimerCount()).toBe(1)

    connection.destroy()

    expect(vi.getTimerCount()).toBe(0)
    expect(provider.destroy).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(providers).toHaveLength(1)
  })

  it('drops every subscription', async () => {
    const { connection, provider } = await connected()
    const changed = vi.fn()
    connection.onSignal('changed', changed)

    connection.destroy()
    provider.receiveSignal({ type: 'changed' })

    expect(changed).not.toHaveBeenCalled()
  })

  it('makes no provider when the editor is gone before the live code arrived', async () => {
    let arrive!: () => void
    const providers: FakeLiveProvider[] = []
    const load = vi.fn(() => new Promise<{ HocuspocusProvider: typeof FakeLiveProvider }>((resolve) => {
      arrive = () => resolve({
        HocuspocusProvider: class extends FakeLiveProvider {
          constructor(options: LiveProviderOptions) {
            super(options)
            providers.push(this)
          }
        },
      })
    }))
    const connection = createLiveConnection({
      assessmentId: ASSESSMENT_ID,
      getToken: async () => 'token-1',
      loadProvider: load,
    })

    const connecting = connection.connect()
    connection.destroy()
    arrive()
    await connecting

    expect(providers).toHaveLength(0)
    expect(connection.state.value).toBe('off')
  })

  it('stays off when the live code fails to load after the editor is gone', async () => {
    let fail!: () => void
    const load = vi.fn(() => new Promise<never>((_, reject) => {
      fail = () => reject(new Error('chunk gone'))
    }))
    const connection = createLiveConnection({
      assessmentId: ASSESSMENT_ID,
      getToken: async () => 'token-1',
      loadProvider: load,
    })

    const connecting = connection.connect()
    connection.destroy()
    fail()
    await connecting

    expect(connection.state.value).toBe('off')
  })

  it('does not connect again afterwards', async () => {
    const { connection, load } = setup()
    connection.destroy()
    await connection.connect()
    expect(load).not.toHaveBeenCalled()
    expect(connection.state.value).toBe('off')
  })
})
