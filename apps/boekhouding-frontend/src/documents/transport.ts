import type {
  ExchangeAnswer,
  ExchangeRequest,
  OpenedDocument,
  Refusal,
  Reply,
  StopReason,
  Transport,
} from '@overheid-assessment/sync'
import { documentApi, retryAfterSeconds, SessionExpiredError } from '../api'
import { fromBase64, toBase64 } from './base64'

/** Without an answer for this long the client counts the request as lost. */
export const REQUEST_LIMIT_MS = 10_000

/** What the client knows of the stored document: what a request next to the exchange has to name. */
export type Position = Omit<ExchangeRequest, 'update'>

export interface RowRequest {
  /** The same id gives the same row. */
  requestId: string
  group: string
  /** The number of the row that this one goes in, for a group in another group. */
  parent?: number
}

export interface FillRequest {
  address: string
  value: string
}

/** `revision` is the one of the assessment with this content, as the polls and the live connection name it. */
type WithRevision<Answer> = Answer & { revision?: number }

/** Without an index the row is not there: the row around it is gone. */
export type RowAnswer = WithRevision<ExchangeAnswer> & { index?: number }

/** `filled` says whether the value stands there now, whoever put it there. */
export type FillAnswer = WithRevision<ExchangeAnswer> & { filled: boolean }

export interface DocumentTransport extends Transport {
  open(): Promise<Reply<WithRevision<OpenedDocument>, StopReason>>
  exchange(
    request: ExchangeRequest,
    last?: { keepalive: boolean },
  ): Promise<Reply<WithRevision<ExchangeAnswer>> | { status: 'current' }>
  addRow(position: Position, row: RowRequest): Promise<Reply<RowAnswer>>
  /** Answers a question that was never answered. One that somebody emptied counts as answered. */
  fill(position: Position, request: FillRequest): Promise<Reply<FillAnswer>>
}

const STOP_REASONS: StopReason[] = ['reload', 'document-unavailable', 'forbidden', 'session']
const REFUSALS: Refusal[] = [...STOP_REASONS, 'lineage', 'client-id', 'ahead', 'update-refused', 'too-large']

const isStopReason = (reason: Refusal): reason is StopReason => (STOP_REASONS as Refusal[]).includes(reason)
export const isRefusal = (reason: unknown): reason is Refusal => (REFUSALS as unknown[]).includes(reason)

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
export const isAddresses = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((address) => typeof address === 'string')

type Fields = Record<string, unknown>

async function within<Answer>(limitMs: number, work: (signal: AbortSignal) => Promise<Answer>): Promise<Answer> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // Not the signal alone: the wait for a token does not listen to it.
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('No answer within the time limit'))
      controller.abort()
    }, limitMs)
  })
  try {
    return await Promise.race([work(controller.signal), tooLate])
  } finally {
    clearTimeout(timer)
  }
}

async function readFields(res: Response): Promise<Fields> {
  const body: unknown = await res.json()
  if (typeof body !== 'object' || body === null) throw new Error('The answer is not an object')
  return body as Fields
}

async function reasonIn(res: Response): Promise<unknown> {
  try {
    return (await readFields(res)).reason
  } catch {
    return undefined
  }
}

// The word that the server gives, or else what the status says. Undefined when
// that is nothing about the request.
async function refusalOf(res: Response): Promise<Refusal | undefined> {
  const reason = await reasonIn(res)
  if (isRefusal(reason)) return reason
  switch (res.status) {
    case 400:
    case 422:
      return 'update-refused'
    case 403:
      return 'forbidden'
    case 404:
      // A server that knows the address says in its own words what is not there.
      // One of an older release, or with the documents switched off, does not
      // know the address.
      return res.headers.get('Content-Type')?.includes('problem+json') ? 'forbidden' : 'document-unavailable'
    case 413:
      return 'too-large'
    default:
      return undefined
  }
}

/** Sends a request and gives back what its answer means. Rejects when there is no answer, or none that can be read. */
function ask<Answer>(
  send: (signal: AbortSignal) => Promise<Response>,
  read: (fields: Fields) => Answer,
): Promise<Reply<Answer> | { status: 'current' }> {
  return within(REQUEST_LIMIT_MS, async (signal) => {
    let res: Response
    try {
      res = await send(signal)
    } catch (error) {
      if (error instanceof SessionExpiredError) return { status: 'refused', problem: 'session' }
      throw error
    }
    if (res.status === 204) return { status: 'current' }
    if (res.ok) return { status: 'ok', ...read(await readFields(res)) }

    const seconds = retryAfterSeconds(res)
    // Without a number the client waits as long as it finds sensible.
    if (res.status === 429 || (res.status === 503 && seconds !== undefined)) {
      return { status: 'busy', afterMs: (seconds ?? NaN) * 1000 }
    }
    const problem = await refusalOf(res)
    if (problem === undefined) throw new Error(`The server answered ${res.status}`)
    return { status: 'refused', problem }
  })
}

const revisionIn = ({ revision }: Fields) => (isCount(revision) ? { revision } : {})

function openedIn({ lineage, seq, layout, state, ...rest }: Fields): WithRevision<OpenedDocument> {
  if (typeof lineage !== 'string' || !isCount(seq) || !isCount(layout) || typeof state !== 'string') {
    throw new Error('The answer is not a document')
  }
  return { lineage, seq, layout, state: fromBase64(state), ...revisionIn(rest) }
}

function changeIn({ lineage, seq, update, nextAfterMs, dropped, unavailable, ...rest }: Fields): WithRevision<ExchangeAnswer> {
  if (typeof lineage !== 'string' || !isCount(seq) || typeof update !== 'string') {
    throw new Error('The answer is not a change of a document')
  }
  return {
    lineage,
    seq,
    update: fromBase64(update),
    ...revisionIn(rest),
    ...(typeof nextAfterMs === 'number' && { nextAfterMs }),
    ...(isAddresses(dropped) && { dropped }),
    ...(unavailable === true && { unavailable }),
  }
}

/** How the client of a document reaches the server by request. */
export function createTransport(assessmentId: string): DocumentTransport {
  /** A request next to the exchange, of which the answer also brings what it changed. */
  async function askNextTo<Answer>(
    send: typeof documentApi.addRow,
    { vector, ...position }: Position,
    request: RowRequest | FillRequest,
    read: (fields: Fields) => Answer,
  ): Promise<Reply<WithRevision<ExchangeAnswer> & Answer>> {
    const answer = await ask(
      (signal) => send(assessmentId, { ...position, vector: toBase64(vector), ...request }, { signal }),
      (fields) => ({ ...changeIn(fields), ...read(fields) }),
    )
    if (answer.status === 'current') throw new Error('The answer has no document')
    return answer
  }

  return {
    async open() {
      const answer = await ask((signal) => documentApi.open(assessmentId, { signal }), openedIn)
      if (answer.status === 'ok' || answer.status === 'busy') return answer
      if (answer.status === 'refused' && isStopReason(answer.problem)) return { status: 'refused', problem: answer.problem }
      throw new Error('The document did not open')
    },
    exchange: ({ vector, update, ...position }, last) => ask((signal) => documentApi.exchange(assessmentId, {
      ...position,
      vector: toBase64(vector),
      ...(update && { update: toBase64(update) }),
    }, { signal, ...last }), changeIn),
    addRow: (position, row) => askNextTo(documentApi.addRow, position, row,
      ({ index }) => (isCount(index) ? { index } : {})),
    fill: (position, request) => askNextTo(documentApi.fill, position, request,
      ({ filled }) => ({ filled: filled === true })),
  }
}
