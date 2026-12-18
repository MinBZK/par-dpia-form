// Integration tests for POST /api/v1/chat.
//
// Runs the real Fastify app via app.inject() with real JWTs, and stubs global
// fetch so no test ever reaches VLAM — a live call would spend someone's budget
// and make the suite depend on an external service.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import Fastify from 'fastify'
import { buildApp } from '../../src/app.js'
import { config } from '../../src/config.js'
import { getJwks } from '../helpers/testContext.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, type SeededUser } from '../helpers/fixtures.js'
import { issueChatKey } from '../../src/utils/chatKeys.js'
import { chatRoutes, rankCorpus, rankCorpusHybrid } from '../../src/routes/chat.js'

// Built rather than written as a literal, and deliberately low-entropy: a
// realistic-looking fixture trips the gitleaks pre-commit hook.
const KEY = 'sleutel-'.repeat(4)
const CHAT_URL = '/api/v1/chat'

let app: FastifyInstance
let user: SeededUser
let token: string
const jwks = getJwks()

const realFetch = globalThis.fetch
const originalVlam = { ...config.chat.vlam }

function headers() {
  return { authorization: `Bearer ${token}` }
}

const body = { messages: [{ role: 'user', content: 'Wat is een AIIA?' }] }

/** Stub global fetch with canned outcomes. */
function stubFetch(...outcomes: (Response | Error)[]) {
  let outcomeIndex = 0
  const fn = vi.fn(async () => {
    const outcome = outcomes[Math.min(outcomeIndex, outcomes.length - 1)]
    outcomeIndex += 1
    if (outcome instanceof Error) throw outcome
    return outcome
  })
  globalThis.fetch = fn as unknown as typeof fetch
  return fn
}

function vlamResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

beforeAll(async () => {
  app = await buildApp({ logger: false })
  await app.ready()
})

afterAll(async () => {
  await app.close()
  globalThis.fetch = realFetch
})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  user = await createUser()
  token = await jwks.signToken({ sub: user.oidcSub, email: user.email })
  config.chat.vlam.baseUrl = 'https://vlam.example/v1'
  config.chat.vlam.modelId = 'test-model'
  config.chat.vlam.embeddingModelId = 'vlam-embedding-test'
  config.chat.vlam.apiKey = KEY
  config.chat.vlam.timeout = 30
})

afterEach(() => {
  globalThis.fetch = realFetch
  Object.assign(config.chat.vlam, originalVlam)
})

describe('POST /api/v1/chat', () => {
  it('requires authentication', async () => {
    const res = await app.inject({ method: 'POST', url: CHAT_URL, payload: body })
    expect(res.statusCode).toBe(401)
  })

  it('reports 503 when the environment has no VLAM configured', async () => {
    config.chat.vlam.apiKey = ''
    config.chat.vlam.baseUrl = ''
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.statusCode).toBe(503)
  })

  it('reports 503 when the VLAM key is missing', async () => {
    config.chat.vlam.apiKey = ''
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.statusCode).toBe(503)
    expect(res.json().title).toBe('Chat niet geconfigureerd')
  })

  it('asks for a model when neither the request nor the environment names one', async () => {
    config.chat.vlam.modelId = ''
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.statusCode).toBe(400)
    expect(res.json().title).toBe('Geen model gekozen')
  })

  it('uses the model the client asks for', async () => {
    const fetchMock = stubFetch(vlamResponse({ choices: [{ message: { content: 'ok' } }] }))
    const res = await app.inject({
      method: 'POST',
      url: CHAT_URL,
      headers: headers(),
      payload: { ...body, model: 'mistral-small' },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().model).toBe('mistral-small')
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(JSON.parse(init.body as string).model).toBe('mistral-small')
  })

  it('refuses a model id with characters model names do not use', async () => {
    const res = await app.inject({
      method: 'POST',
      url: CHAT_URL,
      headers: headers(),
      payload: { ...body, model: 'model"; drop' },
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejects a body that is not a conversation', async () => {
    const res = await app.inject({
      method: 'POST',
      url: CHAT_URL,
      headers: headers(),
      payload: { messages: [{ role: 'wizard', content: 'hallo' }] },
    })
    expect(res.statusCode).toBe(400)
  })

  it('returns the assistant message on success', async () => {
    const fetchMock = stubFetch(
      vlamResponse({ model: 'mistral-medium', choices: [{ message: { content: 'Een AIIA is...' } }] }),
    )

    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ reply: 'Een AIIA is...', model: 'mistral-medium' })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://vlam.example/v1/chat/completions')
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`)
    expect(JSON.parse(init.body as string).model).toBe('test-model')
  })

  it('falls back to the configured model when VLAM names none', async () => {
    stubFetch(vlamResponse({ choices: [{ message: { content: 'ok' } }] }))
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.json().model).toBe('test-model')
  })

  it('maps an upstream error status to 502', async () => {
    stubFetch(vlamResponse({ error: 'nope' }, 500))
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.statusCode).toBe(502)
    expect(res.json().detail).toContain('500')
  })

  it.each([
    ['an empty choices list', { choices: [] }],
    ['no choices at all', { model: 'x' }],
    ['a choice without a message', { choices: [{}] }],
    ['a message without content', { choices: [{ message: {} }] }],
  ])('maps %s to 502', async (_label, payload) => {
    stubFetch(vlamResponse(payload))
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.statusCode).toBe(502)
  })

  it('maps a timeout to 504', async () => {
    const timeout = new Error('timed out')
    timeout.name = 'TimeoutError'
    stubFetch(timeout)
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.statusCode).toBe(504)
  })

  it('maps an unreachable gateway to 502', async () => {
    stubFetch(new TypeError('fetch failed'))
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.statusCode).toBe(502)
  })

  it('never sends the key to the client, in any outcome', async () => {
    stubFetch(vlamResponse({ choices: [{ message: { content: 'ok' } }] }))
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(res.body).not.toContain(KEY)
  })
})

describe('POST /api/v1/chat/suggestions', () => {
  const SUGGESTIONS_URL = `${CHAT_URL}/suggestions`
  const answer = 'Een antwoord dat lang genoeg is om de ingestelde minimumlengte te halen.'
  const task = { task: 'Wat is het doel van het systeem?', description: 'Beschrijf het beoogde doel.' }

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'POST', url: SUGGESTIONS_URL, payload: { answer, task } })
    expect(res.statusCode).toBe(401)
  })

  it('requires an answer of at least 40 characters', async () => {
    const res = await app.inject({
      method: 'POST',
      url: SUGGESTIONS_URL,
      headers: headers(),
      payload: { answer: 'x'.repeat(39), task },
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejects whitespace-only answers after trimming', async () => {
    const res = await app.inject({
      method: 'POST',
      url: SUGGESTIONS_URL,
      headers: headers(),
      payload: { answer: ' '.repeat(40), task },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().title).toBe('Antwoord te kort')
  })

  it('requires a configured embedding model', async () => {
    config.chat.vlam.embeddingModelId = ''
    const res = await app.inject({
      method: 'POST',
      url: SUGGESTIONS_URL,
      headers: headers(),
      payload: { answer, task },
    })
    expect(res.statusCode).toBe(503)
    expect(res.json().title).toBe('Geen embeddingmodel gekozen')
  })

  it('embeds the answer and returns no answer when the corpus has no matches', async () => {
    const fetchMock = stubFetch(vlamResponse({ data: [{ embedding: [0.8, 0.6] }] }))
    const res = await app.inject({
      method: 'POST',
      url: SUGGESTIONS_URL,
      headers: headers(),
      payload: { answer, task },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ answer: null, matches: [] })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://vlam.example/v1/embeddings')
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`)
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'vlam-embedding-test',
      input: answer,
    })
  })

  it.each([
    ['missing vector data', {}],
    ['an empty vector', { data: [{ embedding: [] }] }],
    ['a nonnumeric vector', { data: [{ embedding: [1, null] }] }],
  ])('rejects %s from the embedding provider', async (_label, payload) => {
    stubFetch(vlamResponse(payload))
    const res = await app.inject({
      method: 'POST',
      url: SUGGESTIONS_URL,
      headers: headers(),
      payload: { answer, task },
    })
    expect(res.statusCode).toBe(502)
    expect(res.json().detail).toContain('geldige vector')
  })

  it('rejects an all-zero embedding from the provider', async () => {
    stubFetch(vlamResponse({ data: [{ embedding: [0, 0] }] }))
    const res = await app.inject({
      method: 'POST',
      url: SUGGESTIONS_URL,
      headers: headers(),
      payload: { answer, task },
    })
    expect(res.statusCode).toBe(502)
    expect(res.json().detail).toContain('lege vector')
  })
})

describe('rankCorpus', () => {
  it('ranks by cosine similarity, limits results to five, and handles zero vectors', () => {
    const entries = [
      { id: 'zero', title: 'Zero', text: 'Geen vector', embedding: [0, 0] },
      { id: 'low', title: 'Laag', text: 'Lage score', embedding: [0, 1] },
      { id: 'high', title: 'Hoog', text: 'Hoge score', embedding: [1, 0] },
      { id: 'middle', title: 'Midden', text: 'Middenscore', embedding: [1, 1] },
      { id: 'low-2', title: 'Laag 2', text: 'Lage score 2', embedding: [0, 2] },
      { id: 'middle-2', title: 'Midden 2', text: 'Middenscore 2', embedding: [2, 2] },
    ]

    const matches = rankCorpus([1, 0], entries)

    expect(matches).toHaveLength(5)
    expect(matches[0].id).toBe('high')
    expect(matches.find((match) => match.id === 'zero')?.similarity).toBe(0)
    expect(matches.some((match) => match.id === 'low')).toBe(true)
    expect(matches.some((match) => match.id === 'low-2')).toBe(false)
  })
})

describe('rankCorpusHybrid', () => {
  it('combines lexical BM25 relevance with vector ranking', () => {
    const entries = [
      { id: 'lexical', title: 'Medewerker verlof', text: 'Aanvraag voor verlof van medewerkers.', embedding: [0.8, 0.6] },
      { id: 'vector', title: 'Onverwante tekst', text: 'Een andere inhoud.', embedding: [1, 0] },
    ]

    expect(rankCorpus([1, 0], entries)[0].id).toBe('vector')
    expect(rankCorpusHybrid('medewerker verlof', [1, 0], entries)[0].id).toBe('lexical')
  })

  it('falls back to vector ranking when BM25 finds no matching terms', () => {
    const entries = [
      { id: 'lower', title: 'Ander onderwerp', text: 'Tekst zonder zoektermen.', embedding: [0.8, 0.6] },
      { id: 'higher', title: 'Nog iets', text: 'Ook zonder zoektermen.', embedding: [1, 0] },
    ]

    expect(rankCorpusHybrid('unieke zoekwoorden', [1, 0], entries).map(({ id }) => id))
      .toEqual(['higher', 'lower'])
  })

  it('returns no matches for an empty query or corpus', () => {
    const entries = [{ id: 'one', title: 'Bron', text: 'Een passage.', embedding: [1, 0] }]

    expect(rankCorpusHybrid('', [1, 0], entries)).toEqual([])
    expect(rankCorpusHybrid('zoekterm', [1, 0], [])).toEqual([])
  })
})

describe('GET /api/v1/chat/models', () => {
  const MODELS_URL = `${CHAT_URL}/models`

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'GET', url: MODELS_URL })
    expect(res.statusCode).toBe(401)
  })

  it('lists the model ids VLAM offers, with the environment default', async () => {
    const fetchMock = stubFetch(vlamResponse({
      data: [{ id: 'mistral-medium' }, { id: 'mistral-small' }, { id: 7 }, {}],
    }))
    const res = await app.inject({ method: 'GET', url: MODELS_URL, headers: headers() })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ models: ['mistral-medium', 'mistral-small'], defaultModel: 'test-model' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://vlam.example/v1/models')
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`)
    expect(init.body).toBeUndefined()
  })

  it('returns an empty list and no default when VLAM lists nothing and none is set', async () => {
    config.chat.vlam.modelId = ''
    stubFetch(vlamResponse({}))
    const res = await app.inject({ method: 'GET', url: MODELS_URL, headers: headers() })
    expect(res.json()).toEqual({ models: [], defaultModel: null })
  })

  it('reports 503 when the environment has no VLAM configured', async () => {
    config.chat.vlam.apiKey = ''
    const res = await app.inject({ method: 'GET', url: MODELS_URL, headers: headers() })
    expect(res.statusCode).toBe(503)
  })

  it('maps an upstream error status to 502', async () => {
    stubFetch(vlamResponse({ error: 'nope' }, 401))
    const res = await app.inject({ method: 'GET', url: MODELS_URL, headers: headers() })
    expect(res.statusCode).toBe(502)
    expect(res.body).not.toContain(KEY)
  })
})

describe('RAG answer generation', () => {
  const originalKeys = { ...config.chat.keys }
  let chatKey: string

  beforeEach(async () => {
    config.chat.keys.secret = KEY
    chatKey = (await issueChatKey('rag-test-user')).key
  })

  afterEach(() => {
    Object.assign(config.chat.keys, originalKeys)
  })

  it('generates an answer from the retrieved corpus passages', async () => {
    const fetchMock = stubFetch(
      vlamResponse({ data: [{ embedding: [1, 0] }] }),
      vlamResponse({ model: 'test-model', choices: [{ message: { content: 'Een onderbouwd antwoord.' } }] }),
    )
    const corpusEntries = [{
      id: 'bron-1',
      title: 'Relevante bron',
      text: 'Het systeem ondersteunt de verwerking van aanvragen.',
      embedding: [1, 0],
    }]
    const ragApp = Fastify({ logger: false })
    try {
      await ragApp.register(chatRoutes, { corpusEntries })
      await ragApp.ready()
      const res = await ragApp.inject({
        method: 'POST',
        url: '/suggestions',
        headers: { authorization: `Bearer ${chatKey}` },
        payload: {
          answer: 'Een lang genoeg antwoord om de suggesties te kunnen testen.',
          task: { task: 'Wat doet het systeem?', description: 'Beschrijf de functie.' },
        },
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({
        answer: 'Een onderbouwd antwoord.',
        matches: [{
          id: 'bron-1',
          title: 'Relevante bron',
          text: 'Het systeem ondersteunt de verwerking van aanvragen.',
          similarity: 1,
        }],
      })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      const [embeddingUrl, embeddingInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
      expect(embeddingUrl).toBe('https://vlam.example/v1/embeddings')
      expect((embeddingInit.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`)
      const [chatUrl, chatInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
      expect(chatUrl).toBe('https://vlam.example/v1/chat/completions')
      expect((chatInit.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`)
      const chatBody = JSON.parse(chatInit.body as string)
      expect(chatBody.messages[1].content).toContain('Wat doet het systeem?')
      expect(chatBody.messages[1].content).toContain('Een lang genoeg antwoord')
      expect(chatBody.messages[1].content).toContain('Het systeem ondersteunt de verwerking van aanvragen.')
    } finally {
      await ragApp.close()
    }
  })

  it('reports an invalid model answer when retrieved passages cannot be synthesized', async () => {
    stubFetch(
      vlamResponse({ data: [{ embedding: [1, 0] }] }),
      vlamResponse({ choices: [{ message: { content: '  ' } }] }),
    )
    const ragApp = Fastify({ logger: false })
    try {
      await ragApp.register(chatRoutes, {
        corpusEntries: [{ id: 'bron-1', title: 'Bron', text: 'Ondersteunende bron.', embedding: [1, 0] }],
      })
      await ragApp.ready()
      const res = await ragApp.inject({
        method: 'POST',
        url: '/suggestions',
        headers: { authorization: `Bearer ${chatKey}` },
        payload: {
          answer: 'Een lang genoeg antwoord om de foutafhandeling te kunnen testen.',
          task: { task: 'Wat is het doel?' },
        },
      })
      expect(res.statusCode).toBe(502)
      expect(res.json().title).toBe('Onverwacht antwoord van VLAM')
    } finally {
      await ragApp.close()
    }
  })

  it('reports an unconfigured VLAM service when the corpus has matches', async () => {
    config.chat.vlam.apiKey = ''
    stubFetch(vlamResponse({ data: [{ embedding: [1, 0] }] }))
    const ragApp = Fastify({ logger: false })
    try {
      await ragApp.register(chatRoutes, {
        corpusEntries: [{ id: 'bron-1', title: 'Bron', text: 'Ondersteunende bron.', embedding: [1, 0] }],
      })
      await ragApp.ready()
      const res = await ragApp.inject({
        method: 'POST',
        url: '/suggestions',
        headers: { authorization: `Bearer ${chatKey}` },
        payload: {
          answer: 'Een lang genoeg antwoord om de ontbrekende provider te testen.',
          task: { task: 'Wat is het doel?' },
        },
      })
      expect(res.statusCode).toBe(503)
      expect(res.json().title).toBe('Chat niet geconfigureerd')
    } finally {
      await ragApp.close()
    }
  })
})

// Every route a chat key may use, or that needs no login at all.
const OPEN_TO_CHAT_KEYS = new Set([
  'POST /api/v1/chat',
  'POST /api/v1/chat/',
  'GET /api/v1/chat/models',
  'POST /api/v1/chat/suggestions',
  'GET /api/health',
  'GET /.well-known/security.txt',
])

/** The routes of the app, read from Fastify's route tree: "├── /path (GET, POST)". */
function listRoutes(instance: FastifyInstance) {
  const stack: string[] = []
  const routes: { method: string; url: string }[] = []
  for (const line of instance.printRoutes({ commonPrefix: false }).split('\n')) {
    const match = /^([│ ]*)[├└]── (\S+) \(([^)]+)\)/.exec(line)
    if (!match) continue
    stack.length = match[1].length / 4
    stack.push(match[2])
    for (const method of match[3].split(', ')) {
      if (method !== 'HEAD' && method !== 'OPTIONS') routes.push({ method, url: stack.join('') })
    }
  }
  return routes
}

describe('chat keys (command line)', () => {
  const SECRET = 'geheim-'.repeat(6)
  const originalKeys = { ...config.chat.keys }
  const keyHeader = (key: string) => ({ authorization: `Bearer ${key}` })
  const vlamOk = () => stubFetch(vlamResponse({ model: 'test-model', choices: [{ message: { content: 'ok' } }] }))

  beforeEach(() => {
    config.chat.keys.secret = SECRET
    config.chat.keys.ttlHours = 8
  })

  afterEach(() => {
    Object.assign(config.chat.keys, originalKeys)
  })

  async function newKey() {
    const res = await app.inject({ method: 'POST', url: '/api/v1/chat/keys', headers: headers() })
    expect(res.statusCode).toBe(201)
    return res.json() as { key: string; expiresAt: string }
  }

  it('hands a logged-in user a key that expires after the configured hours', async () => {
    const before = Date.now()
    const { key, expiresAt } = await newKey()
    const after = Date.now()
    expect(key.split('.')).toHaveLength(3)
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(before + 8 * 3_600_000)
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(after + 8 * 3_600_000)
  })

  it('opens the chat and the model list with a key', async () => {
    const { key } = await newKey()
    vlamOk()
    const chat = await app.inject({ method: 'POST', url: CHAT_URL, headers: keyHeader(key), payload: body })
    expect(chat.statusCode).toBe(200)
    stubFetch(vlamResponse({ data: [{ id: 'm' }] }))
    const models = await app.inject({ method: 'GET', url: '/api/v1/chat/models', headers: keyHeader(key) })
    expect(models.statusCode).toBe(200)
    stubFetch(vlamResponse({ data: [{ embedding: [1, 0] }] }))
    const suggestions = await app.inject({
      method: 'POST',
      url: `${CHAT_URL}/suggestions`,
      headers: keyHeader(key),
      payload: {
        answer: 'Een antwoord lang genoeg voor de route om een embedding op te halen.',
        task: { task: 'Wat doet het systeem?' },
      },
    })
    expect(suggestions.statusCode).toBe(200)
  })

  it('keeps a key away from every other route, including making a new key', async () => {
    const { key } = await newKey()
    const routes = listRoutes(app).filter(({ method, url }) => !OPEN_TO_CHAT_KEYS.has(`${method} ${url}`))
    // A parser that found nothing would make this test pass on nothing.
    expect(routes.length).toBeGreaterThan(20)
    expect(routes).toContainEqual({ method: 'POST', url: '/api/v1/chat/keys' })
    for (const { method, url } of routes) {
      const res = await app.inject({
        method: method as 'GET',
        // Ids are uuids, a version is a number: valid params, so the request
        // gets past validation to the auth hook.
        url: url.replace(/:([A-Za-z]+)/g, (_, name) => (name === 'version' ? '1' : '00000000-0000-4000-8000-000000000000')),
        headers: keyHeader(key),
      })
      // Body validation runs before the auth hook, so a route with a body
      // schema answers 400 first; anything else must be the auth refusal.
      // A route without auth would reach its handler: 2xx, 404 or 500.
      const refused = res.statusCode === 401
      expect({ route: `${method} ${url}`, ok: refused || res.statusCode === 400 }).toEqual({
        route: `${method} ${url}`,
        ok: true,
      })
      if (method === 'GET') expect(refused, `${method} ${url}`).toBe(true)
    }
  })

  it('refuses an expired key', async () => {
    const { key } = await issueChatKey(user.id, Date.now() - 9 * 3_600_000)
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: keyHeader(key), payload: body })
    expect(res.statusCode).toBe(401)
  })

  it('voids every key when the secret is replaced', async () => {
    const { key } = await newKey()
    config.chat.keys.secret = 'ander-geheim-'.repeat(4)
    const res = await app.inject({ method: 'POST', url: CHAT_URL, headers: keyHeader(key), payload: body })
    expect(res.statusCode).toBe(401)
  })

  it('refuses keys and making them while the secret is missing or too short', async () => {
    const { key } = await newKey()
    for (const secret of ['', 'te-kort']) {
      config.chat.keys.secret = secret
      const made = await app.inject({ method: 'POST', url: '/api/v1/chat/keys', headers: headers() })
      expect(made.statusCode).toBe(503)
      expect(made.json().title).toBe('Chat-sleutels staan uit')
      const used = await app.inject({ method: 'POST', url: CHAT_URL, headers: keyHeader(key), payload: body })
      expect(used.statusCode).toBe(401)
    }
  })

  it('still takes a login on the chat, and refuses a header that is not a bearer', async () => {
    vlamOk()
    const login = await app.inject({ method: 'POST', url: CHAT_URL, headers: headers(), payload: body })
    expect(login.statusCode).toBe(200)
    const basic = await app.inject({ method: 'POST', url: CHAT_URL, headers: { authorization: 'Basic abc' }, payload: body })
    expect(basic.statusCode).toBe(401)
  })
})
