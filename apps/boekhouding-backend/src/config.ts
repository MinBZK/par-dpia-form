const oidcUrl = process.env.OIDC_URL || 'http://localhost:8080'
const oidcInternalUrl = process.env.OIDC_INTERNAL_URL || oidcUrl
const oidcRealm = process.env.OIDC_REALM || 'invulhulpen'

// CORS_ORIGIN supports a single origin, or a comma-separated list for development
// environments where the app is reached via multiple hostnames (localhost, myserver, etc.)
function parseCorsOrigin(): string | string[] {
  const raw = process.env.CORS_ORIGIN || process.env.PUBLIC_HOST || 'http://localhost:5174'
  if (raw.includes(',')) {
    return raw.split(',').map(o => o.trim()).filter(Boolean)
  }
  return raw
}

const corsOrigin = parseCorsOrigin()

// A hop count trusts whoever connects first, which cannot be verified, so
// Fastify 5.12.1 ignores it. `uniquelocal` trusts the peer only when its
// address is private - something a client from outside cannot arrange.
const DEFAULT_TRUST_PROXY = 'uniquelocal'

function parseTrustProxy(): string | boolean {
  const v = process.env.TRUST_PROXY
  if (!v) return DEFAULT_TRUST_PROXY
  if (v === '0' || v === 'false') return false
  return /^\d+$/.test(v) ? DEFAULT_TRUST_PROXY : v
}

// Parse a positive-integer env var, clamped to [1, max]. Falls back to the
// default when unset, non-numeric, or below 1 - so a misconfigured value can
// never produce an unsafe state (e.g. a pool of 0 or an absurdly large value).
function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
  if (!value) return fallback
  const n = parseInt(value, 10)
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(n, max)
}

// Same, but 0 is a valid value (used by the shutdown delay, where 0 means
// "close immediately" - useful locally, never in Kubernetes).
function parseNonNegativeInt(value: string | undefined, fallback: number, max: number): number {
  if (!value) return fallback
  const n = parseInt(value, 10)
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.min(n, max)
}

const VERSION_MINUTES_CAP = 24 * 60
const versionIdleMinutes = parsePositiveInt(process.env.VERSION_IDLE_MINUTES, 15, VERSION_MINUTES_CAP)

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  host: process.env.HOST || '0.0.0.0',
  exposeApiDocs: process.env.EXPOSE_API_DOCS === 'true',
  // Whether a save also writes the document of the assessment, see
  // src/documents/documentService.ts. Only the literal "true" turns it on.
  documentsEnabled: process.env.DOCUMENTS_ENABLED === 'true',
  // Whether the stored state of a save comes from that document. Does nothing
  // without DOCUMENTS_ENABLED. Only the literal "true" turns it on.
  documentLeads: process.env.DOCUMENT_LEADS === 'true',
  trustProxy: parseTrustProxy(),
  databaseUrl: process.env.DATABASE_SERVER_FULL || 'postgresql://parassessment:parassessment@localhost:5432/parassessment',
  // Postgres connection pool. The RIG shared Postgres caps each project DB user
  // at 20 connections total (see README), and a rolling deploy briefly runs two
  // pods (old + surge), so the budget is:
  //   pods × DB_POOL_MAX  ≤  20.
  // Default 9 → 2 pods × 9 = 18, a tight margin under 20. Raise the pool or the
  // replica count only within that budget, or put a connection pooler
  // (PgBouncer) in front.
  // statementTimeout/idleInTransactionTimeout are in SECONDS (like the timeouts
  // above) and converted to ms at the postgres-js boundary. They make a query
  // fail fast instead of holding a pooled connection indefinitely - without a
  // statement timeout, one stuck query under pool exhaustion blocks the pool
  // with no backpressure (availability risk under the 20-connection cap).
  db: {
    max: parsePositiveInt(process.env.DB_POOL_MAX, 9, 20),
    connectTimeout: parsePositiveInt(process.env.DB_CONNECT_TIMEOUT, 10, 300),
    idleTimeout: parsePositiveInt(process.env.DB_IDLE_TIMEOUT, 30, 86400),
    statementTimeout: parsePositiveInt(process.env.DB_STATEMENT_TIMEOUT, 15, 300),
    idleInTransactionTimeout: parsePositiveInt(process.env.DB_IDLE_IN_TX_TIMEOUT, 15, 300),
  },
  // Request limits per minute. A request whose bearer token verifies is bucketed
  // per user (userMax); everything else - health probes, docs, expired or invalid
  // tokens - falls back to a per-IP bucket (max), so colleagues behind one office
  // NAT no longer share one budget. Logins never reach this service (the frontend
  // talks to Keycloak directly), so the IP bucket only sees health probes and
  // requests carrying a bad or expired token - hence the tight 100. One symptom to
  // recognise: during a Keycloak outage a whole office behind one NAT can drain
  // that bucket with expired tokens and get 429s where 401s belong.
  // userMax is set well above any legitimate usage pattern because a 429 currently
  // fails silently in the polling and autosave paths.
  rateLimit: {
    max: parsePositiveInt(process.env.RATE_LIMIT_MAX, 100, 100000),
    userMax: parsePositiveInt(process.env.RATE_LIMIT_USER_MAX, 1000, 100000),
  },
  // Seconds to keep serving after SIGTERM before closing the server, so a
  // Kubernetes rolling deploy has time to withdraw this pod from the service
  // endpoints while the readiness probe already reports 503. Must stay well
  // under terminationGracePeriodSeconds (30s by default).
  shutdownDelay: parseNonNegativeInt(process.env.SHUTDOWN_DELAY, 5, 60),
  // A version collects the saves of one work session. It closes after
  // idleMinutes without a save, and maxMinutes after it was opened when work
  // goes on. A maximum below the idle limit would close a version that is
  // still being typed in, so it is raised to the idle limit.
  versionSession: {
    idleMinutes: versionIdleMinutes,
    maxMinutes: Math.max(versionIdleMinutes, parsePositiveInt(process.env.VERSION_MAX_MINUTES, 60, VERSION_MINUTES_CAP)),
  },
  // Websocket endpoint /api/v1/live, off unless LIVE_ENABLED is exactly 'true'.
  // An upgrade request never passes the rate limiter above, so the limits
  // here are the only ones a connection meets. All of them are per pod.
  // authTimeout, pingInterval and heartbeatInterval are in SECONDS.
  // - pingInterval: websocket pings. A client that leaves one unanswered is
  //   cut off at the next, and Hocuspocus drops a connection it has not heard
  //   from for 60 seconds, so two pings have to fit in that.
  // - heartbeatInterval: the `heartbeat` signal to every open document. The
  //   Hocuspocus provider reconnects by itself after 30 seconds without a
  //   message, and a websocket ping does not count as one in a browser.
  // - maxMessageBytes: a login carries an access token, and what someone types
  //   goes in messages up to 48 kB at this size. More goes by request.
  // - maxMessagesPerMinute and maxWritesPerMinute are per connection. A write
  //   has something that was typed: ten per second while someone types.
  // - maxConnections counts every open socket, logged in or not.
  // - maxConnectsPerIp is per minute and counts upgrades. People of one
  //   organisation share an address, so it has to fit a whole office that
  //   reconnects after a rollout.
  // - maxLoginsPerUser is per minute. A login costs two queries on the pool
  //   REST uses too, and this is what bounds them.
  live: {
    enabled: process.env.LIVE_ENABLED === 'true',
    authTimeout: parsePositiveInt(process.env.LIVE_AUTH_TIMEOUT, 10, 60),
    pingInterval: parsePositiveInt(process.env.LIVE_PING_INTERVAL, 25, 30),
    heartbeatInterval: parsePositiveInt(process.env.LIVE_HEARTBEAT_INTERVAL, 20, 25),
    maxMessageBytes: parsePositiveInt(process.env.LIVE_MAX_MESSAGE_BYTES, 64 * 1024, 1024 * 1024),
    maxMessagesPerMinute: parsePositiveInt(process.env.LIVE_MAX_MESSAGES_PER_MINUTE, 600, 100000),
    maxWritesPerMinute: parsePositiveInt(process.env.LIVE_MAX_WRITES_PER_MINUTE, 1800, 100000),
    maxConnections: parsePositiveInt(process.env.LIVE_MAX_CONNECTIONS, 500, 10000),
    maxConnectionsPerUser: parsePositiveInt(process.env.LIVE_MAX_CONNECTIONS_PER_USER, 10, 1000),
    maxConnectionsPerDocument: parsePositiveInt(process.env.LIVE_MAX_CONNECTIONS_PER_DOCUMENT, 50, 10000),
    maxUnauthenticatedPerIp: parsePositiveInt(process.env.LIVE_MAX_UNAUTHENTICATED_PER_IP, 50, 10000),
    maxConnectsPerIp: parsePositiveInt(process.env.LIVE_MAX_CONNECTS_PER_IP, 600, 100000),
    maxLoginsPerUser: parsePositiveInt(process.env.LIVE_MAX_LOGINS_PER_USER, 60, 10000),
  },
  cors: {
    origin: corsOrigin,
    credentials: true,
  },
  // First entry wins when several origins are configured: OpenAPI metadata
  // needs a single URL.
  publicUrl: Array.isArray(corsOrigin) ? corsOrigin[0] : corsOrigin,
  keycloak: {
    issuer: `${oidcUrl}/realms/${oidcRealm}`,
    jwksUri: `${oidcInternalUrl}/realms/${oidcRealm}/protocol/openid-connect/certs`,
    audience: process.env.OIDC_PUBLIC_CLIENT_ID || 'boekhouding-frontend',
  },
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

/**
 * JWKS keys are the root of trust for every token: over plain HTTP, anyone who
 * can intercept or spoof that host can mint tokens for any user. Plain HTTP
 * stays allowed for loopback and via OIDC_ALLOW_INSECURE_JWKS.
 */
export function assertSecureJwksUri(
  jwksUri: string = config.keycloak.jwksUri,
  allowInsecure: boolean = process.env.OIDC_ALLOW_INSECURE_JWKS === 'true',
): void {
  const url = new URL(jwksUri)
  if (url.protocol === 'https:') return
  if (allowInsecure) return
  if (LOOPBACK_HOSTS.has(url.hostname)) return
  throw new Error(
    `Refusing to start: JWKS URI ${jwksUri} is not https. Point OIDC_INTERNAL_URL at an https URL, ` +
      'or set OIDC_ALLOW_INSECURE_JWKS=true when Keycloak is reached over a trusted private network.',
  )
}
