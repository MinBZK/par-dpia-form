// config.ts runs all logic at module-evaluation, so each case sets env vars and
// re-imports via vi.resetModules() + dynamic import() to re-trigger evaluation.
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { vi } from 'vitest'

// Snapshot/restore these so we don't pollute env for other test files (setup.ts).
const ENV_KEYS = [
  'OIDC_URL',
  'OIDC_INTERNAL_URL',
  'OIDC_REALM',
  'OIDC_PUBLIC_CLIENT_ID',
  'CORS_ORIGIN',
  'PUBLIC_HOST',
  'PORT',
  'HOST',
  'DATABASE_SERVER_FULL',
  'TRUST_PROXY',
  'DB_POOL_MAX',
  'DB_CONNECT_TIMEOUT',
  'DB_IDLE_TIMEOUT',
  'DB_STATEMENT_TIMEOUT',
  'DB_IDLE_IN_TX_TIMEOUT',
  'SHUTDOWN_DELAY',
  'RATE_LIMIT_MAX',
  'RATE_LIMIT_USER_MAX',
  'VERSION_IDLE_MINUTES',
  'VERSION_MAX_MINUTES',
  'OIDC_ALLOW_INSECURE_JWKS',
  'DOCUMENTS_ENABLED',
  'DOCUMENT_LEADS',
  'LIVE_ENABLED',
  'LIVE_AUTH_TIMEOUT',
  'LIVE_PING_INTERVAL',
  'LIVE_HEARTBEAT_INTERVAL',
  'LIVE_MAX_MESSAGE_BYTES',
  'LIVE_MAX_MESSAGES_PER_MINUTE',
  'LIVE_MAX_WRITES_PER_MINUTE',
  'LIVE_MAX_CONNECTIONS',
  'LIVE_MAX_CONNECTIONS_PER_USER',
  'LIVE_MAX_CONNECTIONS_PER_DOCUMENT',
  'LIVE_MAX_UNAUTHENTICATED_PER_IP',
  'LIVE_MAX_CONNECTS_PER_IP',
  'LIVE_MAX_LOGINS_PER_USER',
] as const

const originalEnv: Record<string, string | undefined> = {}
for (const key of ENV_KEYS) originalEnv[key] = process.env[key]

function clearConfigEnv() {
  for (const key of ENV_KEYS) delete process.env[key]
}

async function loadConfig() {
  vi.resetModules()
  const mod = await import('../../src/config.js')
  return mod.config
}

beforeEach(() => {
  clearConfigEnv()
})

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key]
    else process.env[key] = originalEnv[key]!
  }
})

describe('config — defaults when no env vars are set', () => {
  it('falls back to all built-in defaults', async () => {
    const config = await loadConfig()

    expect(config.port).toBe(3000)
    expect(config.host).toBe('0.0.0.0')
    expect(config.databaseUrl).toBe(
      'postgresql://parassessment:parassessment@localhost:5432/parassessment',
    )
    expect(config.cors.origin).toBe('http://localhost:5174')
    expect(config.cors.credentials).toBe(true)
    expect(config.publicUrl).toBe('http://localhost:5174')
    expect(config.keycloak.issuer).toBe('http://localhost:8080/realms/invulhulpen')
    expect(config.keycloak.jwksUri).toBe(
      'http://localhost:8080/realms/invulhulpen/protocol/openid-connect/certs',
    )
    expect(config.keycloak.audience).toBe('boekhouding-frontend')
  })
})

describe('config — env vars override defaults', () => {
  it('uses PORT, HOST, DATABASE_SERVER_FULL and OIDC_PUBLIC_CLIENT_ID when set', async () => {
    process.env.PORT = '8081'
    process.env.HOST = '127.0.0.1'
    process.env.DATABASE_SERVER_FULL = 'postgresql://u:p@db:5432/mydb'
    process.env.OIDC_PUBLIC_CLIENT_ID = 'my-client'

    const config = await loadConfig()

    expect(config.port).toBe(8081)
    expect(config.host).toBe('127.0.0.1')
    expect(config.databaseUrl).toBe('postgresql://u:p@db:5432/mydb')
    expect(config.keycloak.audience).toBe('my-client')
  })

  it('parses PORT with base 10 (leading zeros are decimal, not octal)', async () => {
    process.env.PORT = '0080'
    const config = await loadConfig()
    expect(config.port).toBe(80)
  })
})

describe('config — OIDC URL derivation', () => {
  it('uses OIDC_URL for both issuer and jwks when OIDC_INTERNAL_URL is unset', async () => {
    process.env.OIDC_URL = 'https://login.example.com'
    process.env.OIDC_REALM = 'my-realm'

    const config = await loadConfig()

    expect(config.keycloak.issuer).toBe('https://login.example.com/realms/my-realm')
    expect(config.keycloak.jwksUri).toBe(
      'https://login.example.com/realms/my-realm/protocol/openid-connect/certs',
    )
  })

  it('uses OIDC_INTERNAL_URL for jwks while issuer keeps the public OIDC_URL', async () => {
    process.env.OIDC_URL = 'https://public.example.com'
    process.env.OIDC_INTERNAL_URL = 'http://keycloak.internal:8080'
    process.env.OIDC_REALM = 'realm-x'

    const config = await loadConfig()

    expect(config.keycloak.issuer).toBe('https://public.example.com/realms/realm-x')
    expect(config.keycloak.jwksUri).toBe(
      'http://keycloak.internal:8080/realms/realm-x/protocol/openid-connect/certs',
    )
  })
})

describe.each([
  ['DOCUMENTS_ENABLED', 'documentsEnabled'],
  ['DOCUMENT_LEADS', 'documentLeads'],
] as const)('config - %s', (name, flag) => {
  it('is off by default and on for the literal value true only', async () => {
    expect((await loadConfig())[flag]).toBe(false)
    for (const value of ['1', 'TRUE', 'yes', 'false', '', ' true']) {
      process.env[name] = value
      expect((await loadConfig())[flag], value).toBe(false)
    }
    process.env[name] = 'true'
    expect((await loadConfig())[flag]).toBe(true)
  })
})

describe('config — parseCorsOrigin', () => {
  it('returns a single string when CORS_ORIGIN has no comma', async () => {
    process.env.CORS_ORIGIN = 'https://app.example.com'
    const config = await loadConfig()
    expect(config.cors.origin).toBe('https://app.example.com')
  })

  it('returns a trimmed array when CORS_ORIGIN is comma-separated', async () => {
    process.env.CORS_ORIGIN = 'https://a.example.com, https://b.example.com ,https://c.example.com'
    const config = await loadConfig()
    expect(config.cors.origin).toEqual([
      'https://a.example.com',
      'https://b.example.com',
      'https://c.example.com',
    ])
    expect(config.publicUrl).toBe('https://a.example.com')
  })

  it('drops empty segments via filter(Boolean) (trailing comma / blanks)', async () => {
    process.env.CORS_ORIGIN = 'https://a.example.com,, ,https://b.example.com,'
    const config = await loadConfig()
    expect(config.cors.origin).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ])
  })

  it('falls back to PUBLIC_HOST when CORS_ORIGIN is unset', async () => {
    process.env.PUBLIC_HOST = 'https://host.example.com'
    const config = await loadConfig()
    expect(config.cors.origin).toBe('https://host.example.com')
  })

  it('uses PUBLIC_HOST as a comma-separated list when CORS_ORIGIN is unset', async () => {
    process.env.PUBLIC_HOST = 'https://one.example.com,https://two.example.com'
    const config = await loadConfig()
    expect(config.cors.origin).toEqual([
      'https://one.example.com',
      'https://two.example.com',
    ])
  })

  it('prefers CORS_ORIGIN over PUBLIC_HOST when both are set', async () => {
    process.env.CORS_ORIGIN = 'https://cors.example.com'
    process.env.PUBLIC_HOST = 'https://ignored.example.com'
    const config = await loadConfig()
    expect(config.cors.origin).toBe('https://cors.example.com')
  })
})

describe('config — parseTrustProxy', () => {
  it('defaults to the private address ranges when TRUST_PROXY is unset', async () => {
    const config = await loadConfig()
    expect(config.trustProxy).toBe('uniquelocal')
  })

  it('falls back to the default for a leftover hop count', async () => {
    process.env.TRUST_PROXY = '2'
    const config = await loadConfig()
    expect(config.trustProxy).toBe('uniquelocal')
  })

  it('turns proxy trust off for 0', async () => {
    process.env.TRUST_PROXY = '0'
    const config = await loadConfig()
    expect(config.trustProxy).toBe(false)
  })

  it('turns proxy trust off for false', async () => {
    process.env.TRUST_PROXY = 'false'
    const config = await loadConfig()
    expect(config.trustProxy).toBe(false)
  })

  it('passes a non-numeric TRUST_PROXY through as a CIDR/IP string', async () => {
    process.env.TRUST_PROXY = '10.0.0.0/8'
    const config = await loadConfig()
    expect(config.trustProxy).toBe('10.0.0.0/8')
  })
})

describe('config - db pool (parsePositiveInt with clamping)', () => {
  it('uses safe defaults when the pool env vars are unset', async () => {
    const config = await loadConfig()
    expect(config.db).toEqual({
      max: 9,
      connectTimeout: 10,
      idleTimeout: 30,
      statementTimeout: 15,
      idleInTransactionTimeout: 15,
    })
  })

  it('accepts a valid override within range', async () => {
    process.env.DB_POOL_MAX = '12'
    process.env.DB_CONNECT_TIMEOUT = '5'
    process.env.DB_IDLE_TIMEOUT = '120'
    const config = await loadConfig()
    expect(config.db).toEqual({
      max: 12,
      connectTimeout: 5,
      idleTimeout: 120,
      statementTimeout: 15,
      idleInTransactionTimeout: 15,
    })
  })

  it('falls back to the default for a non-numeric value', async () => {
    process.env.DB_POOL_MAX = 'abc'
    const config = await loadConfig()
    expect(config.db.max).toBe(9)
  })

  it('falls back to the default for a value below 1 (e.g. 0)', async () => {
    process.env.DB_POOL_MAX = '0'
    const config = await loadConfig()
    expect(config.db.max).toBe(9)
  })

  it('clamps a value above the per-user cap (pool capped at 20)', async () => {
    process.env.DB_POOL_MAX = '500'
    const config = await loadConfig()
    expect(config.db.max).toBe(20)
  })
})

describe('config - db statement/idle-in-transaction timeouts (M2 fast-fail)', () => {
  it('defaults statementTimeout and idleInTransactionTimeout to 15 seconds', async () => {
    const config = await loadConfig()
    expect(config.db.statementTimeout).toBe(15)
    expect(config.db.idleInTransactionTimeout).toBe(15)
  })

  it('honours DB_STATEMENT_TIMEOUT and DB_IDLE_IN_TX_TIMEOUT overrides', async () => {
    process.env.DB_STATEMENT_TIMEOUT = '30'
    process.env.DB_IDLE_IN_TX_TIMEOUT = '20'
    const config = await loadConfig()
    expect(config.db.statementTimeout).toBe(30)
    expect(config.db.idleInTransactionTimeout).toBe(20)
  })

  it('clamps an excessive statement timeout to 300 seconds', async () => {
    process.env.DB_STATEMENT_TIMEOUT = '99999'
    const config = await loadConfig()
    expect(config.db.statementTimeout).toBe(300)
  })

  it('falls back to the default for a non-numeric idle-in-transaction value', async () => {
    process.env.DB_IDLE_IN_TX_TIMEOUT = 'abc'
    const config = await loadConfig()
    expect(config.db.idleInTransactionTimeout).toBe(15)
  })
})

describe('config - shutdownDelay (parseNonNegativeInt)', () => {
  it('defaults the shutdown delay to 5 seconds when SHUTDOWN_DELAY is unset', async () => {
    const config = await loadConfig()
    expect(config.shutdownDelay).toBe(5)
  })

  it('returns the parsed value when set', async () => {
    process.env.SHUTDOWN_DELAY = '12'
    const config = await loadConfig()
    expect(config.shutdownDelay).toBe(12)
  })

  it('accepts 0 (close immediately - for local use, never in Kubernetes)', async () => {
    process.env.SHUTDOWN_DELAY = '0'
    const config = await loadConfig()
    expect(config.shutdownDelay).toBe(0)
  })

  it('falls back to the default for a non-numeric value', async () => {
    process.env.SHUTDOWN_DELAY = 'abc'
    const config = await loadConfig()
    expect(config.shutdownDelay).toBe(5)
  })

  it('falls back to the default for a negative value', async () => {
    process.env.SHUTDOWN_DELAY = '-3'
    const config = await loadConfig()
    expect(config.shutdownDelay).toBe(5)
  })

  it('clamps an excessive value to 60 (must stay under the grace period)', async () => {
    process.env.SHUTDOWN_DELAY = '600'
    const config = await loadConfig()
    expect(config.shutdownDelay).toBe(60)
  })
})

describe('config - live', () => {
  const DEFAULTS = {
    enabled: false,
    authTimeout: 10,
    pingInterval: 25,
    heartbeatInterval: 20,
    maxMessageBytes: 65536,
    maxMessagesPerMinute: 600,
    maxWritesPerMinute: 1800,
    maxConnections: 500,
    maxConnectionsPerUser: 10,
    maxConnectionsPerDocument: 50,
    maxUnauthenticatedPerIp: 50,
    maxConnectsPerIp: 600,
    maxLoginsPerUser: 60,
  }

  // Every setting with its variable and the most it may be.
  const SETTINGS = [
    ['authTimeout', 'LIVE_AUTH_TIMEOUT', 60],
    ['pingInterval', 'LIVE_PING_INTERVAL', 30],
    ['heartbeatInterval', 'LIVE_HEARTBEAT_INTERVAL', 25],
    ['maxMessageBytes', 'LIVE_MAX_MESSAGE_BYTES', 1024 * 1024],
    ['maxMessagesPerMinute', 'LIVE_MAX_MESSAGES_PER_MINUTE', 100000],
    ['maxWritesPerMinute', 'LIVE_MAX_WRITES_PER_MINUTE', 100000],
    ['maxConnections', 'LIVE_MAX_CONNECTIONS', 10000],
    ['maxConnectionsPerUser', 'LIVE_MAX_CONNECTIONS_PER_USER', 1000],
    ['maxConnectionsPerDocument', 'LIVE_MAX_CONNECTIONS_PER_DOCUMENT', 10000],
    ['maxUnauthenticatedPerIp', 'LIVE_MAX_UNAUTHENTICATED_PER_IP', 10000],
    ['maxConnectsPerIp', 'LIVE_MAX_CONNECTS_PER_IP', 100000],
    ['maxLoginsPerUser', 'LIVE_MAX_LOGINS_PER_USER', 10000],
  ] as const

  it('is off by default, with these timings and limits', async () => {
    expect((await loadConfig()).live).toEqual(DEFAULTS)
  })

  it('turns on only for the literal value true', async () => {
    process.env.LIVE_ENABLED = 'true'
    expect((await loadConfig()).live.enabled).toBe(true)

    for (const value of ['1', 'TRUE', 'yes', 'false', '']) {
      process.env.LIVE_ENABLED = value
      expect((await loadConfig()).live.enabled).toBe(false)
    }
  })

  it.each(SETTINGS)('reads %s from %s', async (setting, variable) => {
    process.env[variable] = '7'
    expect((await loadConfig()).live).toEqual({ ...DEFAULTS, [setting]: 7 })
  })

  it.each(SETTINGS)('falls back to the default of %s for zero, negative and non-numeric values', async (setting, variable) => {
    for (const value of ['0', '-30', 'groot', '']) {
      process.env[variable] = value
      expect((await loadConfig()).live[setting]).toBe(DEFAULTS[setting])
    }
  })

  it.each(SETTINGS)('keeps %s at or under its maximum', async (setting, variable, maximum) => {
    process.env[variable] = String(maximum)
    expect((await loadConfig()).live[setting]).toBe(maximum)
    process.env[variable] = String(maximum + 1)
    expect((await loadConfig()).live[setting]).toBe(maximum)
    process.env[variable] = '999999999'
    expect((await loadConfig()).live[setting]).toBe(maximum)
  })

  it('keeps the heartbeat under the 30 seconds after which the provider reconnects', async () => {
    process.env.LIVE_HEARTBEAT_INTERVAL = '999999'
    expect((await loadConfig()).live.heartbeatInterval).toBeLessThan(30)
  })

  it('lets two pings fit in the 60 seconds after which Hocuspocus drops a silent connection', async () => {
    process.env.LIVE_PING_INTERVAL = '999999'
    expect((await loadConfig()).live.pingInterval * 2).toBeLessThanOrEqual(60)
  })
})

describe('config - rateLimit', () => {
  it('defaults the per-IP max to 100 and the per-user max to 1000', async () => {
    const config = await loadConfig()
    expect(config.rateLimit.max).toBe(100)
    expect(config.rateLimit.userMax).toBe(1000)
  })

  it('honours a RATE_LIMIT_MAX override', async () => {
    process.env.RATE_LIMIT_MAX = '500'
    const config = await loadConfig()
    expect(config.rateLimit.max).toBe(500)
  })

  it('honours a RATE_LIMIT_USER_MAX override', async () => {
    process.env.RATE_LIMIT_USER_MAX = '750'
    const config = await loadConfig()
    expect(config.rateLimit.userMax).toBe(750)
  })
})

describe('config - versionSession', () => {
  it('closes a version after 15 minutes of silence and at most 60 minutes by default', async () => {
    const config = await loadConfig()
    expect(config.versionSession).toEqual({ idleMinutes: 15, maxMinutes: 60 })
  })

  it('honours VERSION_IDLE_MINUTES and VERSION_MAX_MINUTES', async () => {
    process.env.VERSION_IDLE_MINUTES = '5'
    process.env.VERSION_MAX_MINUTES = '30'
    const config = await loadConfig()
    expect(config.versionSession).toEqual({ idleMinutes: 5, maxMinutes: 30 })
  })

  it('falls back to the defaults for values that are not a number of at least 1', async () => {
    process.env.VERSION_IDLE_MINUTES = '0'
    process.env.VERSION_MAX_MINUTES = 'lang'
    const config = await loadConfig()
    expect(config.versionSession).toEqual({ idleMinutes: 15, maxMinutes: 60 })
  })

  it('never lets the maximum fall below the idle limit', async () => {
    process.env.VERSION_IDLE_MINUTES = '20'
    process.env.VERSION_MAX_MINUTES = '10'
    expect((await loadConfig()).versionSession).toEqual({ idleMinutes: 20, maxMinutes: 20 })

    delete process.env.VERSION_MAX_MINUTES
    process.env.VERSION_IDLE_MINUTES = '90'
    expect((await loadConfig()).versionSession).toEqual({ idleMinutes: 90, maxMinutes: 90 })
  })

  it('clamps both to one day', async () => {
    process.env.VERSION_IDLE_MINUTES = '5000'
    process.env.VERSION_MAX_MINUTES = '9000'
    const config = await loadConfig()
    expect(config.versionSession).toEqual({ idleMinutes: 1440, maxMinutes: 1440 })
  })
})

describe('assertSecureJwksUri', () => {
  async function loadAssert() {
    vi.resetModules()
    const mod = await import('../../src/config.js')
    return mod.assertSecureJwksUri
  }

  it('accepts an https JWKS URI', async () => {
    const assertSecureJwksUri = await loadAssert()
    expect(() => assertSecureJwksUri('https://keycloak.example.nl/realms/x/protocol/openid-connect/certs', false)).not.toThrow()
  })

  it('accepts plain HTTP on loopback (the test JWKS server)', async () => {
    const assertSecureJwksUri = await loadAssert()
    expect(() => assertSecureJwksUri('http://127.0.0.1:8080/certs', false)).not.toThrow()
    expect(() => assertSecureJwksUri('http://localhost:8080/certs', false)).not.toThrow()
  })

  it('accepts plain HTTP behind the explicit opt-in (container dev stack)', async () => {
    const assertSecureJwksUri = await loadAssert()
    expect(() => assertSecureJwksUri('http://keycloak:8080/certs', true)).not.toThrow()
  })

  it('refuses plain HTTP to a remote host', async () => {
    const assertSecureJwksUri = await loadAssert()
    expect(() => assertSecureJwksUri('http://keycloak.example.nl/certs', false)).toThrow(/not https/)
  })

  it('reads the opt-in from OIDC_ALLOW_INSECURE_JWKS by default', async () => {
    process.env.OIDC_ALLOW_INSECURE_JWKS = 'true'
    const assertSecureJwksUri = await loadAssert()
    expect(() => assertSecureJwksUri('http://keycloak:8080/certs')).not.toThrow()
    delete process.env.OIDC_ALLOW_INSECURE_JWKS
  })

  it('defaults to the configured JWKS URI', async () => {
    process.env.OIDC_INTERNAL_URL = 'https://keycloak.example.nl'
    const assertSecureJwksUri = await loadAssert()
    expect(() => assertSecureJwksUri()).not.toThrow()
  })
})
