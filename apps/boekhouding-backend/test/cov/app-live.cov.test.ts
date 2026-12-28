// How buildApp hands config.live to the live module. The module itself is
// replaced here: its behaviour is covered in live-liveServer.cov.test.ts. Only
// attachLiveServer is replaced, so the timings are the ones that ship.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { buildApp, API_VERSION } from '../../src/app.js'
import { config } from '../../src/config.js'
import { attachLiveServer, liveDisabled, type LiveNotifier } from '../../src/live/liveServer.js'

vi.mock(import('../../src/live/liveServer.js'), async importOriginal => ({
  ...await importOriginal(),
  attachLiveServer: vi.fn(),
}))

const notifier: LiveNotifier = { memberChanged() {}, assessmentDeleted() {}, projectDeleted() {} }
const original = { ...config.live }

afterEach(() => {
  Object.assign(config.live, original)
  vi.mocked(attachLiveServer).mockReset()
})

describe('buildApp - live module', () => {
  it('leaves the module out while config.live.enabled is false, and gives the routes a notifier that does nothing', async () => {
    const app = await buildApp({ logger: false })
    expect(attachLiveServer).not.toHaveBeenCalled()
    expect(app.live).toBe(liveDisabled)
    await app.close()
  })

  it('attaches it when config.live.enabled is true, with the env values in milliseconds and the timings that ship', async () => {
    vi.mocked(attachLiveServer).mockReturnValue(notifier)
    Object.assign(config.live, {
      enabled: true,
      authTimeout: 7,
      pingInterval: 11,
      heartbeatInterval: 13,
      maxMessageBytes: 2048,
      maxMessagesPerMinute: 21,
      maxWritesPerMinute: 22,
      maxConnections: 12,
      maxConnectionsPerUser: 3,
      maxConnectionsPerDocument: 4,
      maxUnauthenticatedPerIp: 5,
      maxConnectsPerIp: 6,
      maxLoginsPerUser: 8,
    })

    const app = await buildApp({ logger: false })
    expect(attachLiveServer).toHaveBeenCalledExactlyOnceWith(app, {
      allowedOrigins: config.cors.origin,
      trustProxy: config.trustProxy,
      authTimeoutMs: 7000,
      pingIntervalMs: 11_000,
      heartbeatIntervalMs: 13_000,
      maxMessageBytes: 2048,
      maxMessagesPerMinute: 21,
      maxWritesPerMinute: 22,
      maxConnections: 12,
      maxConnectionsPerUser: 3,
      maxConnectionsPerDocument: 4,
      maxUnauthenticatedPerAddress: 5,
      maxConnectsPerAddressPerMinute: 6,
      maxLoginsPerUserPerMinute: 8,
      closeGraceMs: 2000,
      destroyTimeoutMs: 2000,
      idleTimeoutMs: 60_000,
      tokenRefreshLeadMs: 20_000,
      tokenRetryMinMs: 2000,
      accessCheckIntervalMs: 300_000,
      presenceWindowMs: 10_000,
      maxPresenceUpdates: 50,
      storeIntervalMs: 1000,
      giveUpMs: 4000,
      documentLeads: false,
      apiVersion: API_VERSION,
      isShuttingDown: expect.any(Function),
    })
    expect(app.live).toBe(notifier)

    const { isShuttingDown } = vi.mocked(attachLiveServer).mock.calls[0][1]
    expect(isShuttingDown()).toBe(false)
    app.beginShutdown()
    expect(isShuttingDown()).toBe(true)
    await app.close()
  })

  it('gives the module the trustProxy value Fastify itself got', async () => {
    vi.mocked(attachLiveServer).mockReturnValue(notifier)
    Object.assign(config.live, { enabled: true })

    const app = await buildApp({ logger: false, trustProxy: 'loopback' })
    expect(vi.mocked(attachLiveServer).mock.calls[0][1].trustProxy).toBe('loopback')
    await app.close()
  })

  it('lets an option override config.live, but not the API version or the shutdown state', async () => {
    vi.mocked(attachLiveServer).mockReturnValue(notifier)
    Object.assign(config.live, { enabled: true })

    const off = await buildApp({ logger: false, live: { enabled: false } })
    expect(attachLiveServer).not.toHaveBeenCalled()
    expect(off.live).toBe(liveDisabled)
    await off.close()

    const overrides = { authTimeoutMs: 50, closeGraceMs: 75, apiVersion: '9.9.9', isShuttingDown: () => true }
    const app = await buildApp({ logger: false, live: overrides })
    const options = vi.mocked(attachLiveServer).mock.calls[0][1]
    expect(options.authTimeoutMs).toBe(50)
    expect(options.closeGraceMs).toBe(75)
    expect(options.heartbeatIntervalMs).toBe(20_000)
    expect(options.apiVersion).toBe(API_VERSION)
    expect(options.isShuttingDown()).toBe(false)
    await app.close()
  })
})
