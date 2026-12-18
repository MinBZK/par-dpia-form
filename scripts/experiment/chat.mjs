#!/usr/bin/env node
// Talk to the real model from the command line: this script runs on your own
// machine and calls the chat route of the experiment environment, which
// forwards to VLAM. VLAM itself only accepts traffic from ZAD, so there is no
// local shortcut. See docs/experiment/README.md.
//
//   node scripts/experiment/chat.mjs modellen
//   node scripts/experiment/chat.mjs vraag "Wat bedoelt vraag 1.1.2?"
//   node scripts/experiment/chat.mjs gesprek
//   node scripts/experiment/chat.mjs toets 1.1.1
//   node scripts/experiment/chat.mjs herformuleer 1.1.1
//   node scripts/experiment/chat.mjs rag 1.1.1
//
// It asks for a chat key, which you make in the web app (see login.mjs); the
// AIIA questions come from sources/aiia.yaml (see aiia.mjs).
import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { ChatError, getKey } from './login.mjs'
import { buildReformulationMessages, buildReviewMessages, findTask, loadAiia } from './aiia.mjs'

export { ChatError, getKey } from './login.mjs'

export const API_URL = 'https://experiment-ai-3rt.rig.prd1.gn2.quattro.rijksapps.nl'

const DEFAULT_SYSTEM = 'Je helpt bij het invullen van het AIIA.'
// Mirror the server's bounds (apps/boekhouding-backend/src/routes/chat.ts).
const MAX_MESSAGES = 50
const MAX_CONTENT = 8000

const PRIVACY_NOTE = 'Je tekst gaat naar het taalmodel. AI kan fouten maken: controleer altijd zelf of het antwoord klopt.'

const USAGE = `Gebruik:
  node scripts/experiment/chat.mjs modellen
  node scripts/experiment/chat.mjs vraag "<je vraag>"
  node scripts/experiment/chat.mjs gesprek
  node scripts/experiment/chat.mjs toets <vraagnummer>
  node scripts/experiment/chat.mjs herformuleer <vraagnummer>
  node scripts/experiment/chat.mjs rag <vraagnummer>

Opties:
  --model <id>               een id uit 'modellen'; zonder: het standaardmodel van de omgeving
  --systeem "<instructie>"   eigen systeembericht; standaard: "${DEFAULT_SYSTEM}"
                             (bij toets/herformuleer: de instructie uit aiia.mjs)
  --antwoord "<tekst>"       bij toets/herformuleer/rag: het antwoord om te verwerken
  --bestand <pad>            bij toets/herformuleer/rag: lees het antwoord uit een bestand
  --bron <pad>               bij toets/herformuleer/rag: een ander AIIA-bestand dan sources/aiia.yaml

Het script vraagt om een chat-sleutel; die maak je in de webapp op /chat-sleutel.
AIIA_API_URL kiest een ander API-adres; standaard ${API_URL}.`

// What the user should do about each status the chat route can return.
const STATUS_HINTS = {
  400: 'Ongeldig verzoek, of geen model gekozen. Geef --model mee (zie "modellen").',
  401: 'Chat-sleutel verlopen of ongeldig. Maak een nieuwe in de webapp op /chat-sleutel.',
  502: 'VLAM gaf een fout. Kies een ander model met --model.',
  503: 'Chat is niet geconfigureerd in deze omgeving.',
  504: 'VLAM antwoordde niet op tijd. Probeer het opnieuw of stel een kortere vraag.',
}

async function callApi(apiUrl, key, path, fetchImpl, init = {}) {
  let response
  try {
    response = await fetchImpl(`${apiUrl}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${key}`, ...(init.body && { 'content-type': 'application/json' }) },
    })
  } catch {
    throw new ChatError(`API niet bereikbaar op ${apiUrl}.`)
  }
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    const detail = body.detail ? ` ${body.detail}` : ''
    const hint = STATUS_HINTS[response.status] ? `\n${STATUS_HINTS[response.status]}` : ''
    throw new ChatError(`Fout ${response.status}.${detail}${hint}`)
  }
  return body
}

export const listModels = (apiUrl, key, fetchImpl) =>
  callApi(apiUrl, key, '/api/v1/chat/models', fetchImpl)

export const sendChat = (apiUrl, key, messages, model, fetchImpl) =>
  callApi(apiUrl, key, '/api/v1/chat', fetchImpl, {
    method: 'POST',
    body: JSON.stringify({ messages, ...(model && { model }) }),
  })

async function converse(apiUrl, key, options, io, fetchImpl) {
  // Iterating the interface (rather than question()) keeps lines that arrive
  // while a reply is pending, e.g. when input is piped in.
  const rl = createInterface({ input: io.stdin, terminal: false })
  const history = [{ role: 'system', content: options.systeem ?? DEFAULT_SYSTEM }]
  io.log(`Gesprek gestart. ${PRIVACY_NOTE}\nTyp je vraag; een lege regel of "stop" beëindigt het gesprek.`)
  io.stdout.write('\njij> ')
  try {
    for await (const line of rl) {
      if (!line.trim() || line.trim() === 'stop') break
      if (history.length + 2 > MAX_MESSAGES) {
        io.log(`Maximum van ${MAX_MESSAGES} berichten bereikt; start een nieuw gesprek.`)
        break
      }
      history.push({ role: 'user', content: line })
      const { reply, model } = await sendChat(apiUrl, key, history, options.model, fetchImpl)
      history.push({ role: 'assistant', content: reply })
      io.log(`\n${model}> ${reply}`)
      io.stdout.write('\njij> ')
    }
  } finally {
    rl.close()
  }
}

// The answer to review: from --antwoord, from --bestand, or typed in, ending
// with an empty line.
async function readAnswer(options, io) {
  if (options.antwoord) return options.antwoord
  if (options.bestand) {
    return readFile(options.bestand, 'utf8').catch(() => {
      throw new ChatError(`Bestand ${options.bestand} is niet te lezen.`)
    })
  }
  io.log('Typ of plak je antwoord en sluit af met een lege regel:')
  const rl = createInterface({ input: io.stdin, terminal: false })
  const lines = []
  try {
    for await (const line of rl) {
      if (!line.trim()) break
      lines.push(line)
    }
  } finally {
    rl.close()
  }
  return lines.join('\n')
}

async function review(apiUrl, key, id, options, io, fetchImpl) {
  const found = findTask(await loadAiia(options.bron), id)
  const answer = await readAnswer(options, io)
  if (!answer.trim()) throw new ChatError('Geen antwoord opgegeven; er is niets verstuurd.')
  const messages = buildReviewMessages(found, answer, options.systeem)
  if (messages[1].content.length > MAX_CONTENT) {
    throw new ChatError(`Vraag en antwoord zijn samen te lang (meer dan ${MAX_CONTENT} tekens); maak het antwoord korter.`)
  }
  io.log(`${PRIVACY_NOTE}\nAntwoord op vraag ${id} wordt beoordeeld...`)
  const { reply, model } = await sendChat(apiUrl, key, messages, options.model, fetchImpl)
  io.log(`\n${model}> ${reply}`)
}

async function reformulate(apiUrl, key, id, options, io, fetchImpl) {
  const found = findTask(await loadAiia(options.bron), id)
  const answer = await readAnswer(options, io)
  if (!answer.trim()) throw new ChatError('Geen antwoord opgegeven; er is niets verstuurd.')
  const messages = buildReformulationMessages(found, answer, options.systeem)
  if (messages[1].content.length > MAX_CONTENT) {
    throw new ChatError(`Vraag en antwoord zijn samen te lang (meer dan ${MAX_CONTENT} tekens); maak het antwoord korter.`)
  }
  io.log(`${PRIVACY_NOTE}\nAntwoord op vraag ${id} wordt herformuleerd...`)
  const { reply, model } = await sendChat(apiUrl, key, messages, options.model, fetchImpl)
  io.log(`\n${model}> ${reply}`)
}

async function rag(apiUrl, key, id, options, io, fetchImpl) {
  const found = findTask(await loadAiia(options.bron), id)
  const answer = await readAnswer(options, io)
  const trimmedAnswer = answer.trim()
  if (!trimmedAnswer) throw new ChatError('Geen antwoord opgegeven; er is niets verstuurd.')
  if (Array.from(trimmedAnswer).length < 40) {
    throw new ChatError('Antwoord te kort; vul minimaal 40 tekens in om RAG-suggesties op te halen.')
  }
  if (trimmedAnswer.length > MAX_CONTENT) {
    throw new ChatError(`Antwoord is te lang (meer dan ${MAX_CONTENT} tekens); maak het korter.`)
  }

  io.log(`${PRIVACY_NOTE}\nVerwante bronnen en een antwoordvoorstel worden opgehaald...`)
  const result = await callApi(apiUrl, key, '/api/v1/chat/suggestions', fetchImpl, {
    method: 'POST',
    body: JSON.stringify({
      answer: trimmedAnswer,
      task: {
        task: found.task.task,
        ...(found.task.description && { description: found.task.description }),
      },
    }),
  })
  if (result.answer !== null && typeof result.answer !== 'string') {
    throw new ChatError('De RAG-route gaf geen geldig antwoordvoorstel terug.')
  }
  if (!Array.isArray(result.matches)) {
    throw new ChatError('De RAG-route gaf geen geldige bronnenlijst terug.')
  }
  if (!result.matches.every((match) =>
    match
    && typeof match.id === 'string'
    && typeof match.title === 'string'
    && typeof match.text === 'string'
    && typeof match.similarity === 'number'
    && Number.isFinite(match.similarity))) {
    throw new ChatError('De RAG-route gaf een ongeldige bron terug.')
  }
  if (result.answer) io.log(`\nRAG-antwoordvoorstel:\n${result.answer}`)
  else io.log('\nGeen antwoordvoorstel gevonden.')
  if (result.matches.length) {
    io.log('\nGebruikte bronnen:')
    for (const match of result.matches) {
      io.log(`${match.title} [${match.id}] (${match.similarity.toFixed(3)})\n${match.text}`)
    }
  }
}

export async function runCli(argv, { env = process.env, fetchImpl = fetch, io, readKey } = {}) {
  io ??= { stdin: process.stdin, stdout: process.stdout, log: console.log }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      model: { type: 'string' },
      systeem: { type: 'string' },
      antwoord: { type: 'string' },
      bestand: { type: 'string' },
      bron: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const [command, ...rest] = positionals
  if (values.help || !command) {
    io.log(USAGE)
    return
  }
  if (!['modellen', 'vraag', 'gesprek', 'toets', 'herformuleer', 'rag'].includes(command)) {
    throw new ChatError(`Onbekend commando "${command}".\n\n${USAGE}`)
  }
  const argument = rest.join(' ').trim()
  if (command === 'vraag' && !argument) {
    throw new ChatError('Geef een vraag mee, bijvoorbeeld: vraag "Wat bedoelt vraag 1.1.2?"')
  }
  if (command === 'toets' && !argument) {
    throw new ChatError('Geef een vraagnummer mee, bijvoorbeeld: toets 1.1.1')
  }
  if (command === 'herformuleer' && !argument) {
    throw new ChatError('Geef een vraagnummer mee, bijvoorbeeld: herformuleer 1.1.1')
  }
  if (command === 'rag' && !argument) {
    throw new ChatError('Geef een vraagnummer mee, bijvoorbeeld: rag 1.1.1')
  }
  // Check the question before asking for the key, so a typo costs no paste.
  if (command === 'toets' || command === 'herformuleer' || command === 'rag') {
    findTask(await loadAiia(values.bron), argument)
  }

  const apiUrl = (env.AIIA_API_URL || API_URL).replace(/\/+$/, '')
  const key = await getKey(env, apiUrl, readKey)

  if (command === 'modellen') {
    const { models, defaultModel } = await listModels(apiUrl, key, fetchImpl)
    for (const id of models) io.log(id === defaultModel ? `${id}  (standaard)` : id)
    if (!defaultModel) io.log('\nGeen standaardmodel ingesteld: geef --model mee bij vraag, gesprek en toets.')
    return
  }
  if (command === 'vraag') {
    const messages = [
      { role: 'system', content: values.systeem ?? DEFAULT_SYSTEM },
      { role: 'user', content: argument },
    ]
    const { reply, model } = await sendChat(apiUrl, key, messages, values.model, fetchImpl)
    io.log(`${model}> ${reply}`)
    return
  }
  if (command === 'toets') return review(apiUrl, key, argument, values, io, fetchImpl)
  if (command === 'herformuleer') return reformulate(apiUrl, key, argument, values, io, fetchImpl)
  if (command === 'rag') return rag(apiUrl, key, argument, values, io, fetchImpl)
  return converse(apiUrl, key, values, io, fetchImpl)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  runCli(process.argv.slice(2)).catch((error) => {
    const known = error instanceof ChatError || error.code?.startsWith('ERR_PARSE_ARGS')
    console.error(known ? error.message : error)
    process.exitCode = 1
  })
}
