/** Why a document cannot be used from here on, or not by this person. */
export type StopReason =
  /** This bundle and the server do not speak the same version. */
  | 'reload'
  /** There is no document for this assessment, only the ordinary save. */
  | 'document-unavailable'
  /** This person may not write, or not read. */
  | 'forbidden'
  /** Nobody is logged in any more. */
  | 'session'

export type Refusal =
  | StopReason
  /** The replica and the stored document do not come from the same beginning. */
  | 'lineage'
  /** The Yjs client id belongs to someone else. */
  | 'client-id'
  /** The update builds on something the server does not have. That says nothing about the work in it. */
  | 'ahead'
  | 'update-refused'
  | 'too-large'

/** `busy` is a server that asks to wait. It counts as an answer, not as a failure. */
export type Reply<Answer, Problem = Refusal> =
  ({ status: 'ok' } & Answer) | { status: 'busy'; afterMs: number } | { status: 'refused'; problem: Problem }

export interface OpenedDocument {
  lineage: string
  seq: number
  layout: number
  state: Uint8Array
}

export interface ExchangeRequest {
  lineage: string
  layout: number
  seq: number
  /** What the sender knows to be stored: the server answers with the rest. */
  vector: Uint8Array
  /** What the sender adds. Without it the request only pulls. */
  update?: Uint8Array
}

/** A change to the stored document: in an answer, or handed on by the server. */
export interface StoredChange {
  lineage: string
  seq: number
  update: Uint8Array
}

export interface ExchangeAnswer extends StoredChange {
  /** How long the sender waits before its next write. */
  nextAfterMs?: number
  /** Addresses the server removed because their row is gone. */
  dropped?: readonly string[]
  /** The write is stored, and the document does not exist after it. */
  unavailable?: boolean
}

/**
 * An update on the road: the server hands it on to colleagues at once and
 * stores it a moment later. `n` comes back in the answer.
 */
export interface RoadMessage {
  n: number
  lineage: string
  layout: number
  update: Uint8Array
}

export type RoadEvent =
  | { type: 'opened' }
  | { type: 'closed' }
  /**
   * What a colleague did. It may not be stored yet. The client leaves out what
   * it sent itself over an earlier connection.
   */
  | { type: 'update'; lineage: string; update: Uint8Array }
  /** Message `n` is stored. `dropped` as in the answer to a request. */
  | { type: 'stored'; n: number; dropped?: readonly string[] }
  | { type: 'refused'; n: number; problem: Refusal }
  /** Something that was handed on did not get stored. */
  | { type: 'again' }

/**
 * A way next to the requests on which messages follow each other without
 * waiting. Both directions keep the order. What gets lost with the road is sent
 * once more, so a message that cannot leave is no error. A road belongs to one
 * client, because the numbers start again with the next one.
 *
 * The server decodes and checks an update before it hands it on. The client
 * does not rely on that: it leaves out what it cannot take in, and looks at
 * what is stored.
 */
export interface Road {
  /** An update of more bytes goes by request. */
  readonly maxBytes: number
  send(message: RoadMessage): void
  /** Called once. */
  listen(hear: (event: RoadEvent) => void): void
}

/**
 * How requests reach the server. A promise that rejects means: no answer, the
 * request may have arrived or not. So a transport needs a time limit of its own.
 */
export interface Transport {
  /** Not there when a host has requests only. */
  readonly road?: Road
  open(): Promise<Reply<OpenedDocument, StopReason>>
  /**
   * `current`: there is nothing to pull. `last` is there for the requests a
   * page sends while it goes away. Nobody reads their answer.
   */
  exchange(
    request: ExchangeRequest,
    last?: { keepalive: boolean },
  ): Promise<Reply<ExchangeAnswer> | { status: 'current' }>
}

/**
 * One place in a storage that lives as long as the tab, for one person and one
 * assessment. Each of these may throw: a browser can refuse its storage, or
 * have no room left.
 */
export interface KeptStorage {
  read(): string | null
  write(text: string): void
  clear(): void
}

export interface Clock {
  /** Milliseconds since the epoch: a kept time is compared after a reload. */
  now(): number
  /** Run once after a delay. Gives back what cancels it. */
  after(ms: number, run: () => void): () => void
}
