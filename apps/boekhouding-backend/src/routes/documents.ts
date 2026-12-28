import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import * as Y from 'yjs'
import { LAYOUT_VERSION, MAX_INDEX_DIGITS, MAX_KEY_LENGTH } from '@overheid-assessment/sync'
import { config } from '../config.js'
import { inspectUpdate, MAX_TEXT_LENGTH } from '../documents/browserUpdate.js'
import { openDocument, pullDocument } from '../documents/documentExchange.js'
import {
  addRow,
  fillAnswer,
  storeUpdates,
  type FillRequest,
  type RowRequest,
  type WrittenDocument,
} from '../documents/documentUpdates.js'
import { DocumentRefusal, type RefusalReason } from '../documents/refusals.js'
import { requireAssessmentAccess } from '../middleware/assessmentAccess.js'
import { requireAuth } from '../middleware/auth.js'
import { assessmentParams, dutchSchemaErrorFormatter, uuid } from '../utils/routeSchemas.js'

// A tab pulls once for every save of somebody else, and saves 80 times per
// minute itself. This is what one person needs who has an assessment open in
// three tabs while ten others type in it, with some room to spare.
const SYNCS_PER_MINUTE = 3_000

const OPENS_PER_MINUTE = 60

// Of the same person in three tabs, with some room to spare. One limit for all
// requests that write.
const WRITES_PER_MINUTE = 300

// How long a browser waits after the start of a write before the next one.
const WRITE_INTERVAL_MS = 750

// Room for the largest single thing in an update, an image of 2 MB, in the
// base64 of the request.
const WRITE_BODY_LIMIT = 4 * 1024 * 1024

// In base64. Has room for the state vector of every document that the server
// keeps: one with more client ids than MAX_CLIENT_IDS is built anew.
const MAX_VECTOR_LENGTH = 4 * Math.ceil(256 * 1024 / 3)

const REFUSALS: Record<RefusalReason, { status: number; title: string; detail: string }> = {
  lineage: { status: 409, title: 'Conflict', detail: 'Het document is opnieuw opgebouwd. Open het opnieuw.' },
  reload: { status: 409, title: 'Conflict', detail: 'Deze pagina hoort bij een andere versie van de invulhulp. Laad de pagina opnieuw.' },
  'document-unavailable': { status: 409, title: 'Conflict', detail: 'Voor dit assessment is er geen document. Sla de antwoorden op de gewone manier op.' },
  ahead: { status: 409, title: 'Conflict', detail: 'Deze wijziging bouwt voort op werk dat nog niet is opgeslagen. Probeer het zo nog eens.' },
  forbidden: { status: 403, title: 'Geen toegang', detail: 'De rol bewerker is vereist' },
  'client-id': { status: 409, title: 'Conflict', detail: 'Deze browser schrijft onder het nummer van een ander. Open het document opnieuw.' },
  'update-refused': { status: 422, title: 'Niet verwerkbaar', detail: 'Het document kan deze wijziging niet opnemen. Er is niets van opgeslagen.' },
  'too-large': { status: 422, title: 'Niet verwerkbaar', detail: 'Het assessment wordt hiermee te groot, dus deze wijziging is niet opgeslagen. Dit komt meestal door afbeeldingen: verwijder er een of gebruik een kleiner bestand.' },
}

const REASON_DOC = 'Een weigering heeft in `reason` een vast woord voor de oorzaak.'
const WRITE_DOC = `Dit vraagt de rol bewerker of eigenaar. Ook wie die rol verliest terwijl het verzoek op zijn beurt wacht, krijgt een 403, met \`reason\` \`forbidden\`. De wijziging komt met het nieuwe \`cached_state\` en de versiegeschiedenis in één transactie, op naam van wie het verzoek doet en met de tijd van de server. Verandert er iets aan de inhoud, dan gaat de \`currentVersion\` van het assessment omhoog. \`client-id\`: de Yjs-client-id is van een ander, of van iemand die er niet meer is. \`ahead\`: de wijziging bouwt voort op werk dat nog niet is opgeslagen, van een ander of van de browser zelf, dus probeer het zo opnieuw. \`update-refused\` (422): het document neemt dit niet op. \`too-large\` (422): het assessment wordt er groter van dan een gewone opslag aankan. Een wijziging die het kleiner maakt, gaat altijd door. Voor alles wat schrijft geldt samen een eigen limiet van ${WRITES_PER_MINUTE} verzoeken per minuut per gebruiker.`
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

const writtenDocument = {
  ...placeOfDocument,
  update: { type: 'string', description: 'Wat de browser nog niet had: een update van Yjs, in base64.' },
  nextAfterMs: { type: 'integer', description: 'Na zoveel milliseconden mag de volgende wijziging komen, geteld vanaf het begin van deze.' },
  unavailable: { type: 'boolean', description: 'Alleen aanwezig als `true`: de wijziging is opgeslagen, en vanaf nu is er voor dit assessment geen document meer.' },
  dropped: { type: 'array', items: { type: 'string' }, description: 'Antwoorden die er door deze wijziging niet meer zijn, ook die van anderen. Hun rij is er niet meer, of er staat nu een rij op hun plek.' },
} as const

const POSITION_FIELDS = ['lineage', 'layout', 'seq', 'vector']

interface PositionRequest {
  Params: { assessmentId: string }
  Body: { lineage: string; layout: number; seq: number; vector: string }
}

function readVector(vector: string): Uint8Array | null {
  const bytes = Buffer.from(vector, 'base64')
  try {
    Y.decodeStateVector(bytes)
    return bytes
  } catch {
    return null
  }
}

/**
 * What the browser has of the document, once it may do this. Null when the
 * answer is sent already.
 */
async function readPosition(
  request: FastifyRequest<PositionRequest>,
  reply: FastifyReply,
  role: 'viewer' | 'editor',
): Promise<Uint8Array | null> {
  const result = await requireAssessmentAccess(request.params.assessmentId, request.user!.id, role, request.url, reply)
  if (!result) return null

  const vector = readVector(request.body.vector)
  if (vector === null) {
    reply.status(400).type('application/problem+json').send({
      type: 'https://httpproblems.com/http-status/400',
      title: 'Ongeldig verzoek',
      status: 400,
      detail: "Ongeldige verzoekgegevens: veld 'vector' is ongeldig",
      instance: request.url,
    })
    return null
  }
  if (request.body.layout !== LAYOUT_VERSION) throw new DocumentRefusal('reload')
  return vector
}

/**
 * A write of a browser over HTTP, up to its answer. It can build on what came
 * in over the live connections, so what waits there is stored first. Tells the
 * live side about the write.
 */
async function answerWrite<Result>(
  request: FastifyRequest<PositionRequest>,
  reply: FastifyReply,
  store: (vector: Uint8Array) => Promise<WrittenDocument<Result>>,
  fieldsOf: (result: Result) => object,
) {
  const vector = await readPosition(request, reply, 'editor')
  if (vector === null) return

  await request.server.live.storeWaiting(request.params.assessmentId)
  const { lineage, seq, revision, doc, hasMoved, isUnavailable, result } = await store(vector)
  // Before a refusal: what a server without documents saved can be stored with it.
  if (hasMoved) request.server.live.assessmentChanged(request.params.assessmentId, revision, seq)
  const fields = fieldsOf(result)
  return {
    lineage,
    seq,
    revision,
    update: base64(Y.encodeStateAsUpdate(doc, vector)),
    nextAfterMs: WRITE_INTERVAL_MS,
    ...(isUnavailable && { unavailable: true }),
    ...fields,
  }
}

/** The document of an assessment for a browser that works in it. For a server where the document leads. */
export async function documentRoutes(app: FastifyInstance) {
  app.setSchemaErrorFormatter(dutchSchemaErrorFormatter)

  app.addHook('preHandler', requireAuth)

  const countWrite = app.createRateLimit({ max: WRITES_PER_MINUTE, timeWindow: '1 minute' })
  async function limitWrites(request: FastifyRequest, reply: FastifyReply) {
    const counted = await countWrite(request)
    if (counted.isAllowed || !counted.isExceeded) return
    reply.headers({
      'retry-after': counted.ttlInSeconds,
      'x-ratelimit-limit': counted.max,
      'x-ratelimit-remaining': 0,
      'x-ratelimit-reset': counted.ttlInSeconds,
    })
    throw Object.assign(new Error('Write limit exceeded'), { statusCode: 429 })
  }

  app.setErrorHandler((error, request, reply) => {
    if (!(error instanceof DocumentRefusal)) throw error
    const { reason, check } = error
    const { status, title, detail } = REFUSALS[reason]
    // The checks under the lock have logged theirs, and leave it out here.
    if (check !== undefined) {
      request.log.warn({ ...(request.params as { assessmentId: string }), reason, check }, 'Document: update refused')
    }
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

    const opened = await openDocument(assessmentId, request.log, (revision, seq) => {
      app.live.assessmentChanged(assessmentId, revision, seq)
    })
    return { ...opened, state: base64(opened.state) }
  })

  app.post<PositionRequest & { Body: { update?: string } }>('/:assessmentId/document/_sync', {
    bodyLimit: WRITE_BODY_LIMIT,
    config: {
      rateLimit: {
        max: (_request, key) => (key.startsWith('user:') ? SYNCS_PER_MINUTE : config.rateLimit.max),
        timeWindow: '1 minute',
      },
    },
    schema: {
      tags: ['documents'],
      description: `Zonder \`update\`: geeft wat de browser van het document nog niet heeft, of een 204 als hij het laatste al heeft. Met \`update\`: slaat eerst op wat de browser erin schreef. ${WRITE_DOC} ${LINEAGE_DOC} ${REASON_DOC} \`reload\`: de browser kent een andere \`layout\` dan de server, dus de pagina moet opnieuw geladen worden. Voor deze aanroep geldt een eigen limiet van ${SYNCS_PER_MINUTE} verzoeken per minuut per gebruiker.`,
      params: assessmentParams,
      body: {
        type: 'object',
        required: POSITION_FIELDS,
        properties: {
          ...position,
          update: { type: 'string', pattern: BASE64, description: 'Wat de browser in het document schreef: een update van Yjs, in base64, met wijzigingen onder één client-id.' },
        },
        additionalProperties: false,
      },
      response: {
        200: {
          type: 'object',
          properties: {
            ...writtenDocument,
          },
          required: ['lineage', 'seq', 'revision', 'update'],
        },
        204: { type: 'null', description: 'De browser heeft het laatste al.' },
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const { lineage, seq, update } = request.body
    if (update !== undefined) {
      await limitWrites(request, reply)
      return answerWrite(request, reply, vector => storeUpdates(assessmentId, lineage, [
        { userId: request.user!.id, update: inspectUpdate(Buffer.from(update, 'base64')), vector },
      ], request.log), ([taken]) => {
        if (!taken.stored) throw new DocumentRefusal(taken.reason)
        return { dropped: taken.dropped }
      })
    }

    const vector = await readPosition(request, reply, 'viewer')
    if (vector === null) return
    const pulled = await pullDocument(assessmentId, { lineage, seq, vector })
    if (pulled === null) return reply.status(204).send()
    return { ...pulled, update: base64(pulled.update) }
  })

  app.post<PositionRequest & { Body: RowRequest }>('/:assessmentId/document/rows', {
    bodyLimit: WRITE_BODY_LIMIT,
    preHandler: limitWrites,
    schema: {
      tags: ['documents'],
      description: `Voegt een rij toe aan een groep, en geeft het nummer dat ze van de server krijgt. Dat nummer heeft geen andere rij in het assessment, en ook niet een die er in dit document niet meer is. De eerste rij van de groep, die het formulier vanzelf toont, blijft staan. ${WRITE_DOC} ${LINEAGE_DOC} ${REASON_DOC}`,
      params: assessmentParams,
      body: {
        type: 'object',
        required: [...POSITION_FIELDS, 'requestId', 'group'],
        properties: {
          ...position,
          requestId: { ...uuid, description: 'Zelf gekozen. Een herhaling met hetzelfde id geeft dezelfde rij en voegt niets toe.' },
          group: { type: 'string', maxLength: MAX_KEY_LENGTH, description: 'De groep waar de rij bij hoort, zoals `2.1`. Niet een groep die de rijen van een andere volgt: daar komt de rij vanzelf bij.' },
          parent: { type: 'integer', minimum: 0, maximum: 10 ** MAX_INDEX_DIGITS - 1, description: 'Het nummer van de rij waar deze rij in komt. Alleen voor een groep binnen een andere groep, en daar verplicht.' },
        },
        additionalProperties: false,
      },
      response: {
        200: {
          type: 'object',
          properties: {
            ...writtenDocument,
            index: { type: 'integer', description: 'Het nummer van de rij. Ontbreekt als de rij er niet is: de rij waar ze in moest komen is weg, of bij een herhaling de rij zelf.' },
          },
          required: ['lineage', 'seq', 'revision', 'update'],
        },
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const { lineage, requestId, group, parent } = request.body
    return answerWrite(request, reply,
      () => addRow(assessmentId, lineage, { userId: request.user!.id, requestId, group, parent }, request.log),
      row => row)
  })

  app.post<PositionRequest & { Body: FillRequest }>('/:assessmentId/document/_fill', {
    bodyLimit: WRITE_BODY_LIMIT,
    preHandler: limitWrites,
    schema: {
      tags: ['documents'],
      description: `Vult een vraag in die nog nooit een antwoord had. Een antwoord dat iemand leegmaakte telt als antwoord en blijft leeg. ${WRITE_DOC} ${LINEAGE_DOC} ${REASON_DOC}`,
      params: assessmentParams,
      body: {
        type: 'object',
        required: [...POSITION_FIELDS, 'address', 'value'],
        properties: {
          ...position,
          address: { type: 'string', maxLength: 2 * MAX_KEY_LENGTH + MAX_INDEX_DIGITS + 3, description: 'De plek van het antwoord in het document, zoals `4` of `2.1[3]/2.1.1`.' },
          value: { type: 'string', minLength: 1, maxLength: MAX_TEXT_LENGTH },
        },
        additionalProperties: false,
      },
      response: {
        200: {
          type: 'object',
          properties: {
            ...writtenDocument,
            filled: { type: 'boolean', description: 'Of dit nu het antwoord is. `false` als er al een ander antwoord was, of als de rij er niet meer is.' },
          },
          required: ['lineage', 'seq', 'revision', 'update', 'filled'],
        },
      },
    },
  }, async (request, reply) => {
    const { assessmentId } = request.params
    const { lineage, address, value } = request.body
    return answerWrite(request, reply,
      () => fillAnswer(assessmentId, lineage, { userId: request.user!.id, address, value }, request.log),
      answer => answer)
  })
}
