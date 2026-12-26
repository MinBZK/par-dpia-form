import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { config } from '../config.js'
import { openDocument, pullDocument } from '../documents/documentExchange.js'
import { DocumentRefusal, type RefusalReason } from '../documents/refusals.js'
import { requireAssessmentAccess } from '../middleware/assessmentAccess.js'
import { requireAuth } from '../middleware/auth.js'
import { assessmentParams, dutchSchemaErrorFormatter } from '../utils/routeSchemas.js'

// A tab pulls once for every save of somebody else. This is what one person
// needs who has an assessment open in three tabs while ten others type in it,
// each of whom saves 80 times per minute, with some room to spare.
const SYNCS_PER_MINUTE = 3_000

const OPENS_PER_MINUTE = 60

// In base64. Has room for the state vector of every document that the server
// keeps: one with more client ids than MAX_CLIENT_IDS is built anew.
const MAX_VECTOR_LENGTH = 4 * Math.ceil(256 * 1024 / 3)

const REFUSALS: Record<RefusalReason, { status: number; title: string; detail: string }> = {
  lineage: { status: 409, title: 'Conflict', detail: 'Het document is opnieuw opgebouwd. Open het opnieuw.' },
  reload: { status: 409, title: 'Conflict', detail: 'Deze pagina hoort bij een andere versie van de invulhulp. Laad de pagina opnieuw.' },
  'document-unavailable': { status: 409, title: 'Conflict', detail: 'Voor dit assessment is er geen document. Sla de antwoorden op de gewone manier op.' },
  'client-id': { status: 409, title: 'Conflict', detail: 'Deze browser schrijft onder het nummer van een ander. Open het document opnieuw.' },
  'update-refused': { status: 422, title: 'Niet verwerkbaar', detail: 'Het document kan deze wijziging niet opnemen. Er is niets van opgeslagen.' },
}

const REASON_DOC = 'Een weigering heeft in `reason` een vast woord voor de oorzaak.'
const LINEAGE_DOC = '`lineage` zegt met welk begin van het document de browser verder werkt en heeft verder geen betekenis. Is het document intussen opnieuw opgebouwd, dan volgt een 409 met `reason` `lineage` en opent de browser het opnieuw.'

const BASE64 = '^[A-Za-z0-9+/]*={0,2}$'
const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')

const position = {
  lineage: { type: 'string', maxLength: 64, pattern: '^[^\\0]*$', description: 'Zoals de server hem het laatst gaf.' },
  layout: { type: 'integer', description: 'De `layout` die deze browser kent.' },
  seq: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Zoals de server hem het laatst gaf.' },
  vector: { type: 'string', maxLength: MAX_VECTOR_LENGTH, pattern: BASE64, description: 'Wat de browser van het document heeft: de state vector van Yjs, in base64.' },
} as const

const placeOfDocument = {
  lineage: { type: 'string' },
  seq: { type: 'integer', description: 'Telt de wijzigingen van het opgeslagen document binnen deze `lineage`.' },
  revision: { type: 'integer', description: 'De `currentVersion` van het assessment bij deze inhoud.' },
} as const

interface PositionBody { lineage: string; layout: number; seq: number; vector: string }

function readVector(vector: string): Uint8Array | null {
  const bytes = Buffer.from(vector, 'base64')
  try {
    Y.decodeStateVector(bytes)
    return bytes
  } catch {
    return null
  }
}

/** The document of an assessment for a browser that works in it. For a server where the document leads. */
export async function documentRoutes(app: FastifyInstance) {
  app.setSchemaErrorFormatter(dutchSchemaErrorFormatter)

  app.addHook('preHandler', requireAuth)

  app.setErrorHandler((error, request, reply) => {
    if (!(error instanceof DocumentRefusal)) throw error
    const { reason } = error
    const { status, title, detail } = REFUSALS[reason]
    return reply.status(status).type('application/problem+json').send({
      type: `https://httpproblems.com/http-status/${status}`,
      title,
      status,
      detail,
      instance: request.url,
      reason,
    })
  })

  app.get<{
    Params: { assessmentId: string }
  }>('/:assessmentId/document', {
    config: { rateLimit: { max: OPENS_PER_MINUTE, timeWindow: '1 minute' } },
    schema: {
      tags: ['documents'],
      description: `Het document waarin de antwoorden van een assessment staan, om er in de browser in verder te werken. Bestaat het nog niet, of loopt het achter op de opgeslagen antwoorden, dan wordt het eerst bijgewerkt. De antwoorden en de versies van het assessment veranderen daar niet van. ${REASON_DOC} \`document-unavailable\`: voor dit assessment is er geen document, alleen de gewone opslag. Voor deze aanroep geldt een eigen limiet van ${OPENS_PER_MINUTE} verzoeken per minuut per gebruiker.`,
      params: assessmentParams,
      response: {
        200: {
          type: 'object',
          properties: {
            ...placeOfDocument,
            layout: { type: 'integer', description: 'De indeling van het document. Kent de browser die niet, dan moet de pagina opnieuw geladen worden.' },
            state: { type: 'string', description: 'Het hele document: een update van Yjs, in base64.' },
          },
          required: ['lineage', 'seq', 'revision', 'layout', 'state'],
        },
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'viewer', request.url, reply)
    if (!result) return

    const opened = await openDocument(assessmentId, request.log)
    return { ...opened, state: base64(opened.state) }
  })

  app.post<{
    Params: { assessmentId: string }
    Body: PositionBody
  }>('/:assessmentId/document/_sync', {
    bodyLimit: MAX_VECTOR_LENGTH + 1024,
    config: {
      rateLimit: {
        max: (_request, key) => (key.startsWith('user:') ? SYNCS_PER_MINUTE : config.rateLimit.max),
        timeWindow: '1 minute',
      },
    },
    schema: {
      tags: ['documents'],
      description: `Geeft wat de browser van het document nog niet heeft, of een 204 als hij het laatste al heeft. ${LINEAGE_DOC} ${REASON_DOC} \`reload\`: de browser kent een andere \`layout\` dan de server, dus de pagina moet opnieuw geladen worden. Voor deze aanroep geldt een eigen limiet van ${SYNCS_PER_MINUTE} verzoeken per minuut per gebruiker.`,
      params: assessmentParams,
      body: {
        type: 'object',
        required: ['lineage', 'layout', 'seq', 'vector'],
        properties: position,
        additionalProperties: false,
      },
      response: {
        200: {
          type: 'object',
          properties: {
            ...placeOfDocument,
            update: { type: 'string', description: 'Wat de browser nog niet had: een update van Yjs, in base64.' },
          },
          required: ['lineage', 'seq', 'revision', 'update'],
        },
        204: { type: 'null', description: 'De browser heeft het laatste al.' },
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const { lineage, layout, seq } = request.body
    const result = await requireAssessmentAccess(assessmentId, request.user!.id, 'viewer', request.url, reply)
    if (!result) return

    const vector = readVector(request.body.vector)
    if (vector === null) {
      return reply.status(400).type('application/problem+json').send({
        type: 'https://httpproblems.com/http-status/400',
        title: 'Ongeldig verzoek',
        status: 400,
        detail: "Ongeldige verzoekgegevens: veld 'vector' is ongeldig",
        instance: request.url,
      })
    }

    const pulled = await pullDocument(assessmentId, { lineage, layout, seq, vector })
    if (pulled === null) return reply.status(204).send()
    return { ...pulled, update: base64(pulled.update) }
  })
}
