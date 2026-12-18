import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { config } from '../config.js'
import { requireAuth, requireChatAuth } from '../middleware/auth.js'
import { chatKeysEnabled, issueChatKey } from '../utils/chatKeys.js'
import { dutchSchemaErrorFormatter } from '../utils/routeSchemas.js'
import aiiaCorpus from '../data/aiia-corpus.json' with { type: 'json' }   //getting the corpus; currently empty (need to make things compatible with VLAM)

interface CorpusEntry {
  id: string
  title: string
  text: string
  embedding: number[]
}

interface CorpusMatch {
  id: string
  title: string
  text: string
  similarity: number
}

interface CorpusEntryOptions {
  corpusEntries?: CorpusEntry[]
}

//these values are still subject to testing. need to check with the VLAM embedding model.
const corpusEntries: CorpusEntry[] = aiiaCorpus.entries
const BM25_K1 = 1.5
const BM25_B = 0.75
const RECIPROCAL_RANK_CONSTANT = 60
const MAX_CORPUS_MATCHES = 5

function tokenize(text: string): string[] {
  return text.toLocaleLowerCase('nl-NL').match(/[\p{L}\p{N}]+/gu) ?? []
}

//hier de echte ranking: cosine similarity en BM25
export function rankCorpus(embedding: number[], entries: CorpusEntry[], limit = MAX_CORPUS_MATCHES): CorpusMatch[] {
  const queryMagnitude = Math.sqrt(embedding.reduce((sum, value) => sum + value * value, 0))
  return entries
    .map((entry) => {
      const dotProduct = entry.embedding.reduce((sum, value, index) => sum + value * embedding[index], 0)
      const entryMagnitude = Math.sqrt(entry.embedding.reduce((sum, value) => sum + value * value, 0))
      return {
        id: entry.id,
        title: entry.title,
        text: entry.text,
        similarity: entryMagnitude === 0 ? 0 : dotProduct / (entryMagnitude * queryMagnitude),
      }
    })
    .sort((left, right) => right.similarity - left.similarity)
    .slice(0, limit)
}

function rankCorpusBm25(query: string, entries: CorpusEntry[]): { id: string; score: number }[] {
  const queryTerms = [...new Set(tokenize(query))]
  if (queryTerms.length === 0 || entries.length === 0) return []

  const documents = entries.map((entry) => tokenize(`${entry.title} ${entry.text}`))
  const averageDocumentLength = documents.reduce((sum, document) => sum + document.length, 0) / documents.length
  const documentFrequency = new Map<string, number>()
  for (const document of documents) {
    for (const term of new Set(document)) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1)
    }
  }

  return documents
    .map((document, index) => {
      const termFrequencies = new Map<string, number>()
      for (const term of document) {
        termFrequencies.set(term, (termFrequencies.get(term) ?? 0) + 1)
      }

      const score = queryTerms.reduce((total, term) => {
        const frequency = termFrequencies.get(term) ?? 0
        if (frequency === 0) return total
        const frequencyInDocuments = documentFrequency.get(term) ?? 0
        const inverseDocumentFrequency = Math.log(
          1 + (documents.length - frequencyInDocuments + 0.5) / (frequencyInDocuments + 0.5),
        )
        const lengthNormalization = document.length / averageDocumentLength
        const denominator = frequency + BM25_K1 * (1 - BM25_B + BM25_B * lengthNormalization)
        return total + inverseDocumentFrequency * (frequency * (BM25_K1 + 1)) / denominator
      }, 0)
      return { id: entries[index].id, score }
    })
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
}

export function rankCorpusHybrid(query: string, embedding: number[], entries: CorpusEntry[]): CorpusMatch[] {
  const vectorMatches = rankCorpus(embedding, entries, entries.length)
  const lexicalMatches = rankCorpusBm25(query, entries)
  const lexicalRanks = new Map(lexicalMatches.map(({ id }, index) => [id, index + 1]))

  //RRF to combine the rankings!
  return vectorMatches
    .map((match, index) => {
      const lexicalRank = lexicalRanks.get(match.id)
      return {
        match,
        reciprocalRankScore: 1 / (RECIPROCAL_RANK_CONSTANT + index + 1)
          + (lexicalRank === undefined ? 0 : 1 / (RECIPROCAL_RANK_CONSTANT + lexicalRank)),
      }
    })
    .sort((left, right) => right.reciprocalRankScore - left.reciprocalRankScore)
    .slice(0, MAX_CORPUS_MATCHES)
    .map(({ match }) => match)
}

/**
 * Chat against VLAM — the experiment surface for adding AI help to the AIIA.
 *
 * The VLAM key comes from the deployment (config.chat.vlam.apiKey) and never
 * leaves the server. The client picks the model per request (or leaves it to
 * VLAM_MODEL_ID) and can ask which models there are. Who may spend the key is
 * decided in front of the app, by the ZAD SSO gate, and by the login every
 * other route requires as well. Besides that login, these routes take a chat
 * key (POST /keys), which is how the command line gets in.
 *
 * Two things this route deliberately does not do:
 *  - It never logs the key, nor echoes it in an error.
 *  - It stores nothing. A conversation lives in the client; this is a proxy,
 *    not a transcript.
 */

// A conversation the client replays on every turn, bounded so one request
// cannot turn into an unbounded bill. The body limit (64 kB, see app.ts) is the
// outer bound; these keep the shape sensible well below it.
const MAX_MESSAGES = 50
const MAX_CONTENT = 8000

// A model id travels into the upstream request body, so it is held to the
// characters model names actually use.
const MODEL_PATTERN = '^[A-Za-z0-9._:/-]{1,128}$'

interface ChatBody {
  model?: string
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[]
}

function problem(reply: FastifyReply, request: FastifyRequest, status: number, title: string, detail: string) {
  return reply.status(status).type('application/problem+json').send({
    type: `https://httpproblems.com/http-status/${status}`,
    title,
    status,
    detail,
    instance: request.url,
  })
}

export async function chatRoutes(app: FastifyInstance, options: CorpusEntryOptions = {}) {
  app.setSchemaErrorFormatter(dutchSchemaErrorFormatter)
  const entries = options.corpusEntries ?? corpusEntries

  // Chat spends the environment's VLAM budget and reaches an external service,
  // so it is never anonymous.
  app.addHook('preHandler', requireChatAuth)

  /**
   * Call VLAM and return its JSON, or send the problem response and return
   * null. Shared by the chat and the model list so both fail the same way.
   */
  async function callVlam(
    request: FastifyRequest,
    reply: FastifyReply,
    path: string,
    init: { method: 'GET' } | { method: 'POST'; body: unknown },
  ): Promise<unknown | null> {
    const { baseUrl, apiKey, timeout } = config.chat.vlam
    if (!baseUrl || !apiKey) {
      problem(
        reply,
        request,
        503,
        'Chat niet geconfigureerd',
        'Deze omgeving mist een VLAM-adres (de dienst VLAM-API of VLAM_BASE_URL) of VLAM_API_KEY.',
      )
      return null
    }

    let response: Response
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: init.method,
        headers: {
          ...(init.method === 'POST' && { 'content-type': 'application/json' }),
          authorization: `Bearer ${apiKey}`,
        },
        ...(init.method === 'POST' && { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(timeout * 1000),
      })
    } catch (error) {
      // A timeout is the caller's problem to retry; anything else means VLAM was
      // not reachable at all. Neither is logged with the request body, which
      // carries the conversation.
      const timedOut = (error as Error).name === 'TimeoutError'
      app.log.warn({ err: (error as Error).name }, 'VLAM request failed')
      if (timedOut) {
        problem(reply, request, 504, 'VLAM antwoordde niet op tijd', `VLAM gaf binnen ${timeout} seconden geen antwoord.`)
      } else {
        problem(reply, request, 502, 'VLAM niet bereikbaar', 'Er kon geen verbinding met VLAM worden gemaakt.')
      }
      return null
    }

    if (!response.ok) {
      // Upstream bodies can carry the prompt back, so only the status travels on.
      app.log.warn({ status: response.status }, 'VLAM returned an error status')
      problem(reply, request, 502, 'VLAM gaf een fout', `VLAM antwoordde met status ${response.status}.`)
      return null
    }

    return response.json()
  }

  app.get('/models', {
    schema: {
      tags: ['chat'],
      description: 'De modellen die VLAM met de sleutel van deze omgeving aanbiedt.',
      response: {
        200: {
          type: 'object',
          properties: {
            models: { type: 'array', items: { type: 'string' } },
            defaultModel: { type: ['string', 'null'] },
          },
          required: ['models', 'defaultModel'],
        },
      },
    },
  }, async (request, reply) => {
    const payload = (await callVlam(request, reply, '/models', { method: 'GET' })) as
      | { data?: { id?: unknown }[] }
      | null
    if (payload === null) return reply
    const models = (payload.data ?? [])
      .map((entry) => entry.id)
      .filter((id): id is string => typeof id === 'string')
    return { models, defaultModel: config.chat.vlam.modelId || null }
  })

  app.post<{ Body: ChatBody }>('/', {
    schema: {
      tags: ['chat'],
      description:
        'Stuurt een gesprek door naar VLAM en geeft het antwoord terug. Zonder model geldt VLAM_MODEL_ID. De server bewaart geen gesprek.',
      body: {
        type: 'object',
        required: ['messages'],
        additionalProperties: false,
        properties: {
          model: { type: 'string', pattern: MODEL_PATTERN },
          messages: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_MESSAGES,
            items: {
              type: 'object',
              required: ['role', 'content'],
              additionalProperties: false,
              properties: {
                role: { type: 'string', enum: ['system', 'user', 'assistant'] },
                content: { type: 'string', minLength: 1, maxLength: MAX_CONTENT },
              },
            },
          },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            reply: { type: 'string' },
            model: { type: 'string' },
          },
          required: ['reply', 'model'],
        },
      },
    },
  }, async (request, reply) => {
    const model = request.body.model ?? config.chat.vlam.modelId
    if (!model) {
      return problem(
        reply,
        request,
        400,
        'Geen model gekozen',
        'Geef een model mee, of stel VLAM_MODEL_ID in als standaard voor deze omgeving.',
      )
    }

    const payload = (await callVlam(request, reply, '/chat/completions', {
      method: 'POST',
      body: { model, messages: request.body.messages },
    })) as { model?: string; choices?: { message?: { content?: string } }[] } | null
    if (payload === null) return reply

    const content = payload.choices?.[0]?.message?.content
    if (typeof content !== 'string') {
      return problem(reply, request, 502, 'Onverwacht antwoord van VLAM', 'Het antwoord van VLAM bevatte geen bericht.')
    }

    return { reply: content, model: payload.model ?? model }
  })

  app.post<{
    Body: {
      answer: string
      task: { task: string; description?: string }
    }
  }>('/suggestions', {
    schema: {
      tags: ['chat'],
      description: 'Zoekt verwante AIIA-bronpassages en laat VLAM daaruit een antwoordvoorstel maken.',
      body: {
        type: 'object',
        required: ['answer', 'task'],
        additionalProperties: false,
        properties: {
          answer: { type: 'string', minLength: 40, maxLength: MAX_CONTENT },
          task: {
            type: 'object',
            required: ['task'],
            additionalProperties: false,
            properties: {
              task: { type: 'string', minLength: 1, maxLength: 2000 },
              description: { type: 'string', maxLength: 4000 },
            },
          },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            answer: { type: ['string', 'null'] },
            matches: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  title: { type: 'string' },
                  text: { type: 'string' },
                  similarity: { type: 'number' },
                },
                required: ['id', 'title', 'text', 'similarity'],
              },
            },
          },
          required: ['answer', 'matches'],
        },
      },
    },
  }, async (request, reply) => {
    const answer = request.body.answer.trim()
    if (Array.from(answer).length < 40) {
      return problem(reply, request, 400, 'Antwoord te kort', 'Vul minimaal 40 tekens in om suggesties op te halen.')
    }

    const { embeddingModelId } = config.chat.vlam
    if (!embeddingModelId) {
      return problem(
        reply,
        request,
        503,
        'Geen embeddingmodel gekozen',
        'Stel VLAM_EMBEDDING_MODEL_ID in om suggesties op te halen.',
      )
    }

    // MODEL CALL — VLAM embedding model.
    const payload = (await callVlam(request, reply, '/embeddings', {
      method: 'POST',
      body: { model: embeddingModelId, input: answer },
    })) as { data?: { embedding?: unknown }[] } | null
    if (payload === null) return reply

    const embedding = payload.data?.[0]?.embedding
    if (
      !Array.isArray(embedding)
      || embedding.length === 0
      || !embedding.every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      return problem(reply, request, 502, 'Onverwacht embeddingantwoord', 'De embeddingdienst gaf geen geldige vector terug.')
    }

    if (embedding.every((value) => value === 0)) {
      return problem(reply, request, 502, 'Onverwacht embeddingantwoord', 'De embeddingdienst gaf een lege vector terug.')
    }
    const matches = rankCorpusHybrid(answer, embedding, entries)
    if (matches.length === 0) return { answer: null, matches }

    const model = config.chat.vlam.modelId
    if (!model) {
      return problem(reply, request, 503, 'Geen chatmodel gekozen', 'Stel VLAM_MODEL_ID in om een antwoordvoorstel te genereren.')
    }

    // MODEL CALL — VLAM synthesizes a candidate answer from the user's draft
    // and retrieved corpus passages.
    // Bouw een compact bronnenblok voor in de prompt. Dit is een eenvoudige
    // set-up voor de call; latere RAG voegt gestructureerde chunks + verificatie toe.
    const sourcesBlock = matches.map(({ title, text }) => `- ${title}: ${text}`).join('\n')
    const generated = (await callVlam(request, reply, '/chat/completions', {
      method: 'POST',
      body: {
        model,
        messages: [
          // System: overheidstoon, kort en praktisch; baseer je alleen op de passages hieronder.
          {
            role: 'system',
            content:
              'Je helpt professionals binnen de Nederlandse overheid om antwoorden in het AI Impact Assessment (AIIA) aan te vullen en te verdiepen.\n'
              + '- Schrijf kort, concreet en in neutraal, professioneel Nederlands.\n'
              + '- Maak het bestaande antwoord completer door ontbrekende aspecten te benoemen en kort toe te lichten.\n'
              + '- Introduceer waar zinvol nieuwe perspectieven (bijv. grondrechten/ethiek, governance & verantwoording, proportionaliteit, datakwaliteit & herkomst, modelkeuzes & uitlegbaarheid, implementatie & monitoring).\n'
              + '- Baseer je uitsluitend op de meegeleverde passages; verzin geen feiten en kopieer geen tekst letterlijk.\n'
              + '- Respecteer de context van de vraag en laat de kern van het bestaande antwoord intact.\n'
              + 'Geef één korte alinea (3–6 zinnen) met een praktische aanvulling.',
          },
          {
            role: 'user',
            content:
              `Context (AIIA) voor een aanvulling:\n`
              + `Vraag: ${request.body.task.task}\n`
              + (request.body.task.description ? `Toelichting: ${request.body.task.description}\n` : '')
              + `Bestaand antwoord:\n${answer}\n\n`
              + `Passages uit bronnen:\n${sourcesBlock}`,
          },
        ],
      },
    })) as { choices?: { message?: { content?: string } }[] } | null
    if (generated === null) return reply

    const suggestedAnswer = generated.choices?.[0]?.message?.content
    if (typeof suggestedAnswer !== 'string' || !suggestedAnswer.trim()) {
      return problem(reply, request, 502, 'Onverwacht antwoord van VLAM', 'Het antwoordvoorstel bevatte geen tekst.')
    }
    return { answer: suggestedAnswer.trim(), matches }
  })
}

/**
 * Hands a logged-in user a chat key for the command line. Kept out of
 * chatRoutes because a key must come from a real login, never from another key.
 */
export async function chatKeyRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAuth)

  app.post('/keys', {
    schema: {
      tags: ['chat'],
      description:
        'Maakt een chat-sleutel voor de commandline: alleen geldig voor de chat-routes en beperkt houdbaar. 503 als chat-sleutels uit staan.',
      response: {
        201: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            expiresAt: { type: 'string', format: 'date-time' },
          },
          required: ['key', 'expiresAt'],
        },
      },
    },
  }, async (request, reply) => {
    if (!chatKeysEnabled()) {
      return problem(
        reply,
        request,
        503,
        'Chat-sleutels staan uit',
        'Deze omgeving heeft geen CHAT_KEY_SECRET van minstens 32 tekens.',
      )
    }
    return reply.status(201).send(await issueChatKey(request.user!.id))
  })
}
