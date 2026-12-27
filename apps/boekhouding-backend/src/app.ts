import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify'
import compress from '@fastify/compress'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import swagger from '@fastify/swagger'
import swaggerUi from '@fastify/swagger-ui'
import { config } from './config.js'
import { verifyBearer } from './middleware/auth.js'
import {
  attachLiveServer,
  isWebsocketUpgrade,
  liveDisabled,
  LIVE_TIMINGS,
  type LiveNotifier,
  type LiveServerOptions,
} from './live/liveServer.js'
import { projectRoutes } from './routes/projects.js'
import { memberRoutes } from './routes/members.js'
import { assessmentRoutes } from './routes/assessments.js'
import { commentRoutes } from './routes/comments.js'
import { documentRoutes } from './routes/documents.js'
import { syncRoutes } from './routes/sync.js'
import { securityTxt } from './utils/securityTxt.js'

export const API_VERSION = '1.0.0'

declare module 'fastify' {
  interface FastifyInstance {
    /** Flip the readiness probe to 503 ahead of a graceful shutdown. */
    beginShutdown: () => void
    /** Where the routes report an access change. Does nothing while the live endpoint is off. */
    live: LiveNotifier
  }
}

export interface BuildAppOptions {
  logger?: FastifyServerOptions['logger']
  /** Expose Swagger UI + /api/openapi.json. Defaults to config.exposeApiDocs. */
  exposeApiDocs?: boolean
  /** Write the document of an assessment on every save. Defaults to config.documentsEnabled. */
  documentsEnabled?: boolean
  /** Store what that document holds. Needs documentsEnabled. Defaults to config.documentLeads. */
  documentLeads?: boolean
  /** Fastify trustProxy value (proxy CIDR or named range). Defaults to config.trustProxy. */
  trustProxy?: string | boolean
  /**
   * Live websocket endpoint. Defaults to config.live. Timings are in ms here,
   * so tests can keep them far below the one-second floor of the env vars.
   */
  live?: { enabled?: boolean } & Partial<Omit<LiveServerOptions, 'documentLeads' | 'apiVersion' | 'isShuttingDown'>>
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const exposeApiDocs = options.exposeApiDocs ?? config.exposeApiDocs
  const { enabled: liveEnabled = config.live.enabled, ...liveOverrides } = options.live ?? {}
  const documentsEnabled = options.documentsEnabled ?? config.documentsEnabled
  const documentLeads = documentsEnabled && (options.documentLeads ?? config.documentLeads)
  const trustProxy = options.trustProxy ?? config.trustProxy
  const app = Fastify({
    logger: options.logger ?? true,
    // Small by default so a new route cannot inherit a 25 MB parse budget by
    // accident. The routes that carry an assessment state raise it
    // themselves (STATE_BODY_LIMIT); everything else sends a handful of fields.
    bodyLimit: 64 * 1024,
    // Trust the proxy hop so req.ip is the real client (rate limiting); see config.ts.
    trustProxy,
    // Only with the live endpoint: without an 'upgrade' listener this option
    // would have Node destroy the socket of every websocket request.
    ...(liveEnabled && { http: { shouldUpgradeCallback: isWebsocketUpgrade } }),
  })

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  })

  await app.register(cors, config.cors)
  // Responses only. The plugin's request-decompression hook is on by default and
  // would let a few kB of gzip inflate to the full route bodyLimit, turning the
  // expensive save/export routes into a cheap amplification target.
  await app.register(compress, { global: true, globalDecompression: false })
  // The key decides the bucket and the budget: a request whose token verifies gets
  // its own per-user bucket, anything else shares a per-IP one. Verifying here (on
  // onRequest, before requireAuth exists) is what makes that safe: the payload is
  // memoised, so requireAuth does not verify a second time.
  await app.register(rateLimit, {
    timeWindow: '1 minute',
    keyGenerator: async (request) => {
      const verified = await verifyBearer(request)
      return verified.ok ? `user:${verified.payload.sub}` : `ip:${request.ip}`
    },
    max: (_request, key) => (key.startsWith('user:') ? config.rateLimit.userMax : config.rateLimit.max),
  })

  if (exposeApiDocs) await app.register(swagger, {
    openapi: {
      info: {
        title: 'Invulhulpen API',
        description: 'REST API voor het beheren van assessments en projecten waarin assessments gegroepeerd kunnen worden.',
        version: API_VERSION,
        contact: {
          name: 'Invulhulpen - MinBZK',
          url: config.publicUrl,
          email: 'digigilde@rijksoverheid.nl',
        },
      },
      servers: [{ url: '/' }],
      tags: [
        { name: 'assessments', description: 'Assessments beheren' },
        { name: 'projects', description: 'Projecten en leden beheren' },
        { name: 'sync', description: 'Collaboration sync signals voor polling clients' },
        ...(documentLeads ? [{ name: 'documents', description: 'Met meer mensen in dezelfde antwoorden werken' }] : []),
      ],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
        },
        responses: {
          TooManyRequests: {
            description: 'Rate limit overschreden. Geauthenticeerde verzoeken tellen per ingelogde gebruiker, overige per IP-adres.',
            content: {
              'application/problem+json': {
                schema: {
                  type: 'object',
                  properties: {
                    type: { type: 'string', example: 'https://httpproblems.com/http-status/429' },
                    title: { type: 'string', example: 'Te veel verzoeken' },
                    status: { type: 'integer', example: 429 },
                    detail: {
                      type: 'string',
                      example: 'Maximaal aantal verzoeken overschreden. Probeer het later opnieuw.',
                    },
                    instance: { type: 'string', example: '/api/v1/projects' },
                  },
                },
              },
            },
            headers: {
              'Retry-After': {
                description: 'Seconden tot de rate limit reset',
                schema: { type: 'integer' },
              },
              'X-RateLimit-Limit': {
                description: 'Maximum aantal requests per tijdvenster',
                schema: { type: 'integer', example: 1000 },
              },
              'X-RateLimit-Remaining': {
                description: 'Resterend aantal requests in huidig tijdvenster',
                schema: { type: 'integer' },
              },
            },
          },
        },
      },
      security: [{ bearerAuth: [] }],
    },
  })

  if (exposeApiDocs) await app.register(swaggerUi, {
    routePrefix: '/api/docs',
    logo: { content: Buffer.from(''), type: 'image/svg+xml' },
    theme: {
      title: 'Invulhulpen API',
      css: [
        {
          filename: 'custom.css',
          content: '.topbar, .servers-title, .servers { display: none !important; }',
        },
      ],
    },
    uiConfig: {
      docExpansion: 'list',
      deepLinking: true,
      displayRequestDuration: true,
      persistAuthorization: true,
      tryItOutEnabled: true,
      syntaxHighlight: { theme: 'monokai' },
    },
  })

  app.addHook('onSend', async (_request, reply) => {
    reply.header('API-Version', API_VERSION)
    reply.header('Cache-Control', 'no-store')
  })

  app.setErrorHandler(async (error: { statusCode?: number; message?: string }, request, reply) => {
    const status = error.statusCode ?? 500

    if (status === 429) {
      return reply.status(429).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/429',
        title: 'Te veel verzoeken',
        status: 429,
        detail: 'Maximaal aantal verzoeken overschreden. Probeer het later opnieuw.',
        instance: request.url,
      })
    }

    // Fastify's own message is English and says nothing about the cause. The
    // only unbounded thing a client can send is images, so name them.
    if (status === 413) {
      return reply.status(413).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/413',
        title: 'Verzoek te groot',
        status: 413,
        detail: 'Het verzoek is te groot om te verwerken. Dit komt meestal door afbeeldingen: verwijder er een of gebruik een kleiner bestand.',
        instance: request.url,
      })
    }

    app.log.error(error)
    return reply.status(status).type('application/problem+json').send({
      type: `https://httpproblems.com/http-status/${status}`,
      title: status >= 500 ? 'Interne serverfout' : 'Verzoek mislukt',
      status,
      detail: status >= 500 ? 'Er is een onverwachte fout opgetreden.' : (error.message || 'Onbekende fout'),
      instance: request.url,
    })
  })

  // Readiness: reports 503 once beginShutdown() has been called, so Kubernetes
  // stops routing new traffic here before the server actually closes.
  let shuttingDown = false
  app.decorate('beginShutdown', () => {
    shuttingDown = true
  })

  // Before the routes: they report access changes to app.live.
  app.decorate('live', !liveEnabled ? liveDisabled : attachLiveServer(app, {
    allowedOrigins: config.cors.origin,
    trustProxy,
    authTimeoutMs: config.live.authTimeout * 1000,
    pingIntervalMs: config.live.pingInterval * 1000,
    heartbeatIntervalMs: config.live.heartbeatInterval * 1000,
    maxMessageBytes: config.live.maxMessageBytes,
    maxMessagesPerMinute: config.live.maxMessagesPerMinute,
    maxWritesPerMinute: config.live.maxWritesPerMinute,
    maxConnections: config.live.maxConnections,
    maxConnectionsPerUser: config.live.maxConnectionsPerUser,
    maxConnectionsPerDocument: config.live.maxConnectionsPerDocument,
    maxUnauthenticatedPerAddress: config.live.maxUnauthenticatedPerIp,
    maxConnectsPerAddressPerMinute: config.live.maxConnectsPerIp,
    maxLoginsPerUserPerMinute: config.live.maxLoginsPerUser,
    ...LIVE_TIMINGS,
    ...liveOverrides,
    documentLeads,
    apiVersion: API_VERSION,
    isShuttingDown: () => shuttingDown,
  }))

  await app.register(projectRoutes, { prefix: '/api/v1/projects', documentLeads })
  await app.register(memberRoutes, { prefix: '/api/v1/projects' })
  await app.register(assessmentRoutes, { prefix: '/api/v1/assessments', documentsEnabled, documentLeads })
  await app.register(commentRoutes, { prefix: '/api/v1/assessments' })
  await app.register(syncRoutes, { prefix: '/api/v1/assessments' })
  if (documentLeads) await app.register(documentRoutes, { prefix: '/api/v1/assessments' })

  app.get('/api/health', { schema: { hide: true } }, async (_request, reply) => {
    if (shuttingDown) reply.status(503)
    return {
      status: shuttingDown ? 'shutting_down' : 'ok',
      apiVersion: API_VERSION,
      version: process.env.APP_VERSION || 'dev',
      commit: (process.env.APP_COMMIT || 'dev').slice(0, 7),
    }
  })

  // Rendered once at import time from the shared template (see securityTxt.ts).
  app.get('/.well-known/security.txt', { schema: { hide: true } }, async (_request, reply) => {
    return reply.type('text/plain; charset=utf-8').send(securityTxt)
  })

  if (exposeApiDocs) {
    app.get('/api/openapi.json', { schema: { hide: true } }, async (_request, reply) => {
      return reply.send(app.swagger())
    })
  }

  return app
}
