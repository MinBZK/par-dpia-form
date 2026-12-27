import { effectScope, onScopeDispose, ref, shallowReadonly, shallowRef, watch } from 'vue'
import type { FormType } from '@overheid-assessment/core'
import {
  DocumentClient,
  type Clock,
  type ClientHost,
  type ClientOptions,
  type ClientStatus,
  type Refusal,
  type Reply,
} from '@overheid-assessment/sync'
import { registerForm } from './inUse'
import { createInterruptions } from './interruptions'
import { holdKeptWork, lookForKeptWork } from './keptWork'
import { createRoad, isRoadOpen, type DocumentConnection } from './road'
import { createStorage } from './storage'
import { createTransport, type FillAnswer, type FillRequest, type RowAnswer, type RowRequest } from './transport'

export interface SessionOptions {
  assessmentId: string
  /** For the pages after this one, when something is not stored yet. */
  assessmentName: string
  form: FormType
  userId: string
  live: DocumentConnection
  host: Pick<ClientHost, 'changed' | 'replaced' | 'check' | 'unplaced'> & {
    /** The server refused a new row or an answer to fill in, because this person may not write. */
    forbidden: () => void
    /** This page has what is stored now. */
    heard: () => void
  }
}

/** The server answered a request next to the exchange, and did not do it. */
export class NotDoneError extends Error {
  constructor(readonly reason: Refusal | 'busy') {
    super(`The server did not do it: ${reason}`)
  }
}

const clock: Clock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  },
}

// The live connection closes for text that takes longer to store.
const STORED_WITHIN_MS = 5_000

const randomId = (): number => crypto.getRandomValues(new Uint32Array(1))[0]!

const later = (run: () => void): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(() => {
      run()
      resolve()
    })
  })

/**
 * The document of one assessment in this page: its client, with everything the
 * page and the server tell it. One session is for one mounted form.
 */
export function createDocumentSession({ assessmentId, assessmentName, form, userId, live, host }: SessionOptions) {
  const status = shallowRef<ClientStatus>({ saved: true, failures: 0, kept: true, stopped: null })
  const savedAt = shallowRef<Date>()
  // The client reports its list first, and in the same go that nothing waits any more.
  let isGivingUp = false
  let listed = 0
  // The revision of the assessment that the document holds, as far as an answer said so.
  const revision = ref<number>()
  const raise = (to: unknown) => {
    if (typeof to === 'number' && to > (revision.value ?? -1)) revision.value = to
  }

  let receivedAt = -Infinity
  const storage = createStorage(userId, { id: assessmentId, name: assessmentName, form })
  const letGo = holdKeptWork(assessmentId, storage)
  /** Whether the server took what was sent as the form went away. */
  const last: Promise<boolean>[] = []

  const requests = createTransport(assessmentId)
  // Who asked for what is stored. A request that left before that does not count.
  const asking = new Set<() => void>()
  let underWay: Promise<unknown> = Promise.resolve()
  let heard: Promise<unknown> = Promise.resolve()

  function follow<Answer extends { status: string; revision?: number }>(answer: Promise<Answer>) {
    const answered = [...asking]
    underWay = answer.then((reply) => {
      if (reply.status !== 'ok' && reply.status !== 'current') return
      // The client takes the answer in first.
      return later(() => {
        raise(reply.revision)
        interruptions.heard()
        host.heard()
        for (const done of answered) done()
      })
    }).catch(() => {})
    return answer
  }

  /** Resolves once this page holds what is stored now, or will not get it any more. That can take until the connection is back. */
  function pull(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        asking.delete(done)
        resolve()
      }
      asking.add(done)
      client.pull()
    })
  }

  // The signal of a save of this page is usually here before the answer to that save.
  async function hearRevision(stored: number, seq: unknown): Promise<void> {
    await underWay
    // The document can also move on while the answers stay the same.
    const isFurther = typeof seq === 'number' && seq > client.position.seq
    if (stored <= (revision.value ?? -1) && !isFurther) return
    await pull()
    if (status.value.stopped === null) raise(stored)
  }

  const options: ClientOptions = {
    transport: {
      open: () => follow(requests.open().then((opened) => {
        interruptions.opens()
        return opened
      })),
      exchange(request, isLast) {
        if (!isLast) return follow(requests.exchange(request))
        const answer = requests.exchange(request, isLast)
        last.push(answer.then((reply) => reply.status === 'ok' && !reply.dropped?.length, () => false))
        return answer
      },
    },
    storage,
    clock,
    randomId,
    host: {
      ...host,
      replaced() {
        host.replaced()
        const texts = interruptions.putTogether()
        if (texts.length > 0) host.check(texts)
      },
      statusChanged: (now) => {
        if (now.saved && !status.value.saved && !isGivingUp) savedAt.value = new Date(clock.now())
        status.value = now
        if (now.stopped !== null) for (const done of [...asking]) done()
      },
      unplaced: (items) => {
        isGivingUp = items.length > listed
        listed = items.length
        queueMicrotask(() => { isGivingUp = false })
        host.unplaced(items)
      },
    },
  }

  const scope = effectScope(true)
  const onPage = (target: EventTarget, type: string, run: (event: Event) => void) => {
    target.addEventListener(type, run)
    onScopeDispose(() => target.removeEventListener(type, run))
  }

  const client = scope.run(() => {
    onScopeDispose(live.onSignal('update', () => { receivedAt = clock.now() }))
    onScopeDispose(live.onSignal('changed', ({ revision: stored, seq, relayed }) => {
      // What came over the live connection is in the document already.
      if (relayed === true && isRoadOpen(live)) raise(stored)
      else if (typeof stored === 'number') heard = hearRevision(stored, seq)
    }))
    onPage(window, 'pagehide', () => client.leave())
    onPage(window, 'pageshow', (event) => {
      if ((event as PageTransitionEvent).persisted) client.open()
    })
    onPage(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') client.keep()
    })
    onPage(window, 'online', () => client.retry())

    return new DocumentClient({ ...options, transport: { ...options.transport, road: createRoad(live) } })
  })!

  const interruptions = scope.run(() => createInterruptions({
    client,
    isConnected: () => live.state.value === 'connected' && status.value.failures === 0,
    now: clock.now,
  }))!

  const isSaved = () => status.value.saved

  /** What a request next to the exchange gave, with what it changed in the document. */
  async function takeIn<Answer extends RowAnswer | FillAnswer>(asked: Promise<Reply<Answer>>): Promise<Answer> {
    const answer = await asked
    if (answer.status !== 'ok') {
      // The client finds out what is the matter.
      client.pull()
      if (answer.status === 'refused' && answer.problem === 'forbidden') host.forbidden()
      throw new NotDoneError(answer.status === 'busy' ? 'busy' : answer.problem)
    }
    client.receive(answer)
    raise(answer.revision)
    if (answer.unavailable) client.pull()
    return answer
  }

  /** Whether the server gets everything that is in this document. False when that does not go by itself. */
  function becomesStored(aborted?: Promise<void>): Promise<boolean> {
    const { failures: before } = status.value
    if (before > 0) client.retry()
    return new Promise((resolve) => {
      const finish = (isStored: boolean) => {
        stopWatching()
        resolve(isStored)
      }
      const look = () => {
        const { saved, failures, stopped } = status.value
        if (saved) finish(true)
        else if (stopped !== null || failures > before) finish(false)
      }
      const stopWatching = watch(status, look, { flush: 'sync' })
      void aborted?.then(() => finish(false))
      look()
    })
  }

  /** The form goes away. What is not stored is sent once more, and waits in the tab. */
  function close(): void {
    if (!scope.active) return
    last.length = 0
    client.leave()
    scope.stop()
    const isWhole = last.length > 0 && listed === 0
    void letGo(Promise.all(last).then((answers) => isWhole && answers.every(Boolean)))
  }
  scope.run(() => onScopeDispose(registerForm({ isSaved, close })))

  return {
    client,
    status: shallowReadonly(status),
    interruptions,
    /** Whether the server has everything in the document. */
    isSaved,
    becomesStored,
    /** When the last of this person's work was stored, if this page saw that. */
    savedAt: shallowReadonly(savedAt),
    revision,
    /** Whether others wrote just now. Over the live connection that is here before it is stored. */
    othersWrite: () => clock.now() - receivedAt < STORED_WITHIN_MS,
    pull,
    close,
    /** From then on nothing is to be written in the document: it would end up in the storage. */
    get isOver() { return !scope.active },

    /** Forget what is not stored, once another way to save has it. */
    discard(): void {
      client.discard()
      // After `close` this client leaves the storage alone, and the next one would put the work back.
      if (!scope.active) new DocumentClient(options).discard()
    },

    /** The same, with the list that the client keeps. Only after `close`. */
    forgetKept(): void {
      this.discard()
      storage.clear()
      lookForKeptWork()
    },

    /** Wait for what the last signal announced, with a limit so that nobody waits on a connection that is gone. */
    async caughtUp(timeoutMs = 2000): Promise<void> {
      // Whoever asks because of a signal can have heard it before this session did.
      await Promise.resolve()
      await Promise.race([heard, new Promise((resolve) => setTimeout(resolve, timeoutMs))])
    },

    /**
     * Add a row. Gives its number once the document has it, and null when that
     * row or the one around it is gone. Rejects when the server did not say.
     */
    async addRow(row: RowRequest): Promise<number | null> {
      return (await takeIn(requests.addRow(client.position, row))).index ?? null
    },

    /**
     * Answer a question that was never answered. Says whether that is its answer
     * now. Rejects when the server did not say.
     */
    async fill(request: FillRequest): Promise<boolean> {
      return (await takeIn(requests.fill(client.position, request))).filled
    },
  }
}

export type DocumentSession = ReturnType<typeof createDocumentSession>
