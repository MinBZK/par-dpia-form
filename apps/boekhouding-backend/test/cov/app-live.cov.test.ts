// How buildApp hands config.live to the live endpoint. The endpoint itself is
// replaced here: its behaviour is covered in live-liveServer.cov.test.ts.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { buildApp, API_VERSION } from '../../src/app.js'
import { config } from '../../src/config.js'
import { attachLiveServer } from '../../src/live/liveServer.js'

vi.mock('../../src/live/liveServer.js', () => ({
  attachLiveServer: vi.fn(),
  isWebsocketUpgrade: vi.fn(),
  LIVE_CLOSE_GRACE_MS: 2000,
  LIVE_MAX_LIFETIME_MS: 7_200_000,
}))

const original = { ...config.live }

afterEach(() => {
  Object.assign(config.live, original)
  vi.mocked(attachLiveServer).mockClear()
})

describe('buildApp - live endpoint', () => {
  it('leaves the endpoint out while config.live.enabled is false', async () => {
    const app = await buildApp({ logger: false })
    await app.close()
    expect(attachLiveServer).not.toHaveBeenCalled()
  })

  it('attaches it when config.live.enabled is true, with the env values in milliseconds', async () => {
    Object.assign(config.live, {
      enabled: true,
      authTimeout: 7,
      heartbeatInterval: 45,
      maxMessageBytes: 2048,
      maxConnections: 12,
    })

    const app = await buildApp({ logger: false })
    expect(attachLiveServer).toHaveBeenCalledExactlyOnceWith(app, {
      allowedOrigins: config.cors.origin,
      authTimeoutMs: 7000,
      heartbeatIntervalMs: 45_000,
      maxMessageBytes: 2048,
      maxConnections: 12,
      maxLifetimeMs: 7_200_000,
      closeGraceMs: 2000,
      apiVersion: API_VERSION,
      isShuttingDown: expect.any(Function),
    })

    const { isShuttingDown } = vi.mocked(attachLiveServer).mock.calls[0][1]
    expect(isShuttingDown()).toBe(false)
    app.beginShutdown()
    expect(isShuttingDown()).toBe(true)
    await app.close()
  })

  it('lets an option override config.live, but not the API version or the shutdown state', async () => {
    Object.assign(config.live, { enabled: true })

    const off = await buildApp({ logger: false, live: { enabled: false } })
    await off.close()
    expect(attachLiveServer).not.toHaveBeenCalled()

    const overrides = { authTimeoutMs: 50, apiVersion: '9.9.9', isShuttingDown: () => true }
    const app = await buildApp({ logger: false, live: overrides })
    const options = vi.mocked(attachLiveServer).mock.calls[0][1]
    expect(options.authTimeoutMs).toBe(50)
    expect(options.heartbeatIntervalMs).toBe(25_000)
    expect(options.apiVersion).toBe(API_VERSION)
    expect(options.isShuttingDown()).toBe(false)
    await app.close()
  })
})
