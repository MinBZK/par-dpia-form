// What people type, on its way over the live connections: to the other tabs on
// the assessment at once, and into the database a moment later.
import { OutgoingMessage, type Connection } from '@hocuspocus/server'
import type { FastifyBaseLogger } from 'fastify'
import { LAYOUT_VERSION } from '@overheid-assessment/sync'
import { db } from '../db/connection.js'
import { inspectUpdate, type InspectedUpdate } from '../documents/browserUpdate.js'
import { ownersOf } from '../documents/documentClients.js'
import { lineageOf } from '../documents/documentExchange.js'
import { storeUpdates, type UpdateResult } from '../documents/documentUpdates.js'
import { DocumentRefusal } from '../documents/refusals.js'
import { EDITOR_ROLES, findRoles } from '../middleware/assessmentAccess.js'
import type { ProjectRole } from '../middleware/projectAccess.js'
import { byAuthor } from './byAuthor.js'
import { failureKind } from './failureKind.js'
import { createRateCounter } from './limits.js'
import { createWriteQueue, type Waiting } from './writeQueue.js'

// What may wait to be stored. A message counts for its bytes and MESSAGE_COST.
const MAX_WAITING_PER_PERSON = 256 * 1024
const MAX_WAITING_PER_ASSESSMENT = 4 * 1024 * 1024
const MESSAGE_COST = 4 * 1024

const MAX_UPDATE_BYTES = 64 * 1024

// What a frame holds besides the update in base64.
const FRAME_OVERHEAD = 512

// Each is a page that begins to write, or that opens the document again.
const MAX_NEW_IDS_PER_MINUTE = 60

const MAX_LINEAGE_LENGTH = 64
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/

const AGAIN = JSON.stringify({ type: 'again' })

/** A message without an answer. The answer can be there before it may go out. */
interface Unanswered {
  n: number
  /** 'unsure' when the server cannot tell what it took out of it. */
  outcome?: UpdateResult | 'unsure'
}

/** What the road keeps of one connection. */
export interface WriteState {
  /** The client id of the page behind the connection, once it wrote something. */
  clientId?: number
  /** What was handed on before this number, the connection did not hear. */
  joinedAt: number
  /** How far the document was when the road last told it. */
  seq?: number
  /** Its messages go one after the other. */
  line: Promise<void>
  /**
   * In the order in which they came in, and that is how the answers go out. A
   * page takes an answer for one to everything it sent before that.
   */
  unanswered: Unanswered[]
  /** It is being closed. What it still sent goes again, by request. */
  isOver: boolean
}

/** For a connection that logs in. */
export function newWriteState(): WriteState {
  return { joinedAt: Infinity, line: Promise.resolve(), unanswered: [], isOver: false }
}

/** A connection that is logged in. */
export interface Member {
  readonly assessmentId: string
  readonly user: { readonly id: string }
  readonly role: ProjectRole
  /** Not there before the login is complete. */
  readonly connection?: Pick<Connection, 'send' | 'sendStateless'>
  readonly writes: WriteState
}

interface Message {
  n: number
  lineage: string
  layout: number
  update: Uint8Array
}

interface Part<M extends Member> extends Waiting {
  sender: M
  userId: string
  lineage: string
  message: Unanswered
  update: InspectedUpdate
  /** Its place among everything that was handed on. */
  number: number
  /** How often it went to the database. */
  tries: number
  /** Answered or given up. A store that was let go can still come back with an answer. */
  isDone: boolean
}

export type EndReason = 'too-much' | 'not-stored' | 'failed'

export interface RoadOptions<M extends Member> {
  log: FastifyBaseLogger
  storeIntervalMs: number
  giveUpMs: number
  /** Everyone on this server who is logged in. */
  members: () => Iterable<M>
  /** Closes a connection. Its tab goes on with requests, and connects again. */
  end: (member: M, reason: EndReason) => void
  /** The role in the database is not the one that the connection has. */
  recheck: (member: M) => void
}

/**
 * The largest update that fits in a message, for the client. One that is larger
 * goes by request.
 */
export function maxUpdateBytes(maxMessageBytes: number): number {
  const fits = 3 * Math.floor((maxMessageBytes - FRAME_OVERHEAD) / 4)
  return Math.min(Math.max(fits, 0), MAX_UPDATE_BYTES)
}

/** Null for a write that cannot be read, undefined for a message that is something else. */
function readMessage(text: string): Message | null | undefined {
  let message: Record<string, unknown> | null
  try {
    message = JSON.parse(text)
  } catch {
    return null
  }
  if (message?.type !== 'write') return undefined
  const { n, lineage, layout, update } = message
  const isWrite = Number.isSafeInteger(n) && Number.isSafeInteger(layout)
    && typeof lineage === 'string' && lineage.length <= MAX_LINEAGE_LENGTH
    && typeof update === 'string' && BASE64.test(update)
  return isWrite ? { n: n as number, lineage, layout: layout as number, update: Buffer.from(update, 'base64') } : null
}

// A tab that connects again can be there twice for a moment. What came in over
// the one is no news for the other.
function isSamePage(a: Member, b: Member): boolean {
  return a === b || (a.user.id === b.user.id && a.writes.clientId !== undefined && a.writes.clientId === b.writes.clientId)
}

export function createRoad<M extends Member>({ log, storeIntervalMs, giveUpMs, members, end, recheck }: RoadOptions<M>) {
  const newIds = createRateCounter(60_000)
  /** Per assessment and person: the size of what waits to be stored. */
  const waiting = new Map<string, number>()
  let handedOn = 0
  let isClosing = false

  function* membersOf(assessmentId: string): Iterable<M> {
    for (const member of members()) {
      if (member.assessmentId === assessmentId && member.connection !== undefined) yield member
    }
  }

  const missed = (member: M, part: Part<M>) => member.writes.joinedAt >= part.number && !isSamePage(member, part.sender)

  /** False when there is no room for it. */
  function hold({ assessmentId, user }: Member, size: number): boolean {
    const key = `${assessmentId} ${user.id}`
    const total = (waiting.get(key) ?? 0) + size
    if (total > MAX_WAITING_PER_PERSON) return false
    waiting.set(key, total)
    return true
  }

  function release({ assessmentId, user }: Member, size: number): void {
    const key = `${assessmentId} ${user.id}`
    const total = waiting.get(key)! - size
    if (total > 0) waiting.set(key, total)
    else waiting.delete(key)
  }

  /** False when it was done before. */
  function isDoneNow(part: Part<M>): boolean {
    if (part.isDone) return false
    part.isDone = true
    release(part.sender, part.size)
    return true
  }

  function cutOff(member: M, reason: EndReason): void {
    member.writes.isOver = true
    end(member, reason)
  }

  function cutOffUnstored(member: M, messages: number): void {
    log.error({ messages }, 'Live: connection closed, its text was not stored in time')
    cutOff(member, 'not-stored')
  }

  /** Sends the answers that are there, up to the first message that has none. */
  function sendAnswers(member: M): void {
    const { connection, writes } = member
    while (!writes.isOver && writes.unanswered[0]?.outcome !== undefined) {
      const { n, outcome } = writes.unanswered[0]
      if (outcome === 'unsure') return cutOffUnstored(member, writes.unanswered.length)
      writes.unanswered.shift()
      const message = outcome.stored
        ? { type: 'stored', n, ...(outcome.dropped.length > 0 && { dropped: outcome.dropped }) }
        : { type: 'refused', n, reason: outcome.reason }
      connection?.sendStateless(JSON.stringify(message))
    }
  }

  // These stand in the tabs that heard them, and are not going to be stored. A
  // page that connected again since can have heard them before that.
  function takeBack(assessmentId: string, lost: Part<M>[]): void {
    for (const member of membersOf(assessmentId)) {
      if (lost.some(part => !isSamePage(member, part.sender))) member.connection!.sendStateless(AGAIN)
    }
  }

  /** Who lost their role on another server stops hearing the others too. */
  async function checkConnected(assessmentId: string): Promise<void> {
    const connected = [...membersOf(assessmentId)]
    const roles = await findRoles(db, assessmentId, connected.map(({ user }) => user.id))
    for (const member of connected) if (roles.get(member.user.id) !== member.role) recheck(member)
  }

  /**
   * Each part gets an outcome of its own, from what the database holds: whether
   * its author may write, and whether it was made for the document that is there.
   */
  async function storeTogether(assessmentId: string, parts: Part<M>[], until: number): Promise<void> {
    await checkConnected(assessmentId)
    // After the parts came in, so none of them can be of a later document.
    const lineage = await lineageOf(assessmentId)
    const outcomes = new Map<Part<M>, UpdateResult>()
    for (const part of parts) {
      if (part.lineage !== lineage) outcomes.set(part, { stored: false, reason: 'lineage' })
    }
    const fitting = byAuthor(parts.filter(part => !outcomes.has(part)))
    let written: Awaited<ReturnType<typeof storeUpdates>> | undefined
    if (lineage !== undefined && fitting.length > 0) {
      for (const part of fitting) part.tries++
      try {
        written = await storeUpdates(assessmentId, lineage, fitting, log, until)
        for (const [n, result] of written.result.entries()) outcomes.set(fitting[n], result)
      } catch (error) {
        if (!(error instanceof DocumentRefusal)) throw error
        // This is about the document. What one of them holds is in the results.
        for (const part of fitting) outcomes.set(part, { stored: false, reason: error.reason })
      }
    }
    report(assessmentId, outcomes, written)
  }

  // Everything in here comes after the commit.
  function report(
    assessmentId: string,
    outcomes: ReadonlyMap<Part<M>, UpdateResult>,
    written?: Omit<Awaited<ReturnType<typeof storeUpdates>>, 'result'>,
  ): void {
    const stored: Part<M>[] = []
    const lost: Part<M>[] = []
    let isAsHeard = !written?.isUnavailable
    for (const [part, outcome] of outcomes) {
      const isGivenUp = !isDoneNow(part)
      // An earlier try can be through after all, with an answer that never came.
      // What the server took out then, only a request tells.
      const isUnsure = outcome.stored && outcome.isKnown === true && part.tries > 1
      if (!isGivenUp) part.message.outcome = isUnsure ? 'unsure' : outcome
      if (outcome.stored) {
        stored.push(part)
        if (isGivenUp || isUnsure || outcome.hasMore || outcome.dropped.length > 0) isAsHeard = false
      } else if (outcome.reason !== 'ahead') {
        // After "ahead" its page sends it again. When that page is gone, the tabs
        // that heard it find out themselves, see "Getypte tekst" in the README.
        lost.push(part)
        if (outcome.reason === 'forbidden') recheck(part.sender)
      }
    }
    for (const sender of new Set([...outcomes.keys()].map(part => part.sender))) sendAnswers(sender)
    takeBack(assessmentId, lost)
    if (written === undefined || (isAsHeard && !written.hasMoved)) return
    for (const member of membersOf(assessmentId)) {
      const { revision, seq, previousSeq } = written
      // Another server or a request can have stored something in between.
      const isRelayed = isAsHeard && previousSeq !== undefined && member.writes.seq === previousSeq && !stored.some(part => missed(member, part))
      member.writes.seq = seq
      member.connection!.sendStateless(JSON.stringify({ type: 'changed', revision, seq, ...(isRelayed && { relayed: true }) }))
    }
  }

  const logFailure = (error: unknown) => log.error(failureKind(error), 'Live: storing text failed')

  async function storeParts(assessmentId: string, parts: Part<M>[], until: number): Promise<Part<M>[]> {
    const isStored = async (those: Part<M>[]): Promise<boolean> => {
      if (performance.now() >= until) return false
      try {
        await storeTogether(assessmentId, those, until)
        return true
      } catch (error) {
        logFailure(error)
        return false
      }
    }

    if (await isStored(parts)) return []
    const authors = new Set(parts.map(({ userId }) => userId))
    if (authors.size === 1) return parts
    // The cause can be something that one of them sent. The others do not wait for that.
    const left: Part<M>[] = []
    for (const author of authors) {
      const own = parts.filter(({ userId }) => userId === author)
      if (!(await isStored(own))) left.push(...own)
    }
    return left
  }

  const queue = createWriteQueue<Part<M>>({
    intervalMs: storeIntervalMs,
    giveUpMs,
    maxSize: MAX_WAITING_PER_ASSESSMENT,
    store: storeParts,
    onFailure: logFailure,
    onGiveUp(assessmentId, parts) {
      parts.forEach(isDoneNow)
      cutOffUnstored(parts[0].sender, parts.length)
      takeBack(assessmentId, parts)
    },
  })

  /** Throws a DocumentRefusal for an id that is someone else's. */
  async function checkOwner({ assessmentId, user, writes }: Member, clientId: number | undefined): Promise<void> {
    if (clientId === undefined || clientId === writes.clientId) return
    if (newIds.hit(user.id) > MAX_NEW_IDS_PER_MINUTE) throw new DocumentRefusal('update-refused', 'clients')
    const owners = await ownersOf(db, assessmentId, [clientId])
    // Of a page whose first update is not stored yet, the database does not know.
    for (const other of membersOf(assessmentId)) if (other.writes.clientId === clientId) owners.set(clientId, other.user.id)
    if ((owners.get(clientId) ?? user.id) !== user.id) throw new DocumentRefusal('client-id')
    writes.clientId = clientId
  }

  function handOn(part: Part<M>): void {
    const { sender: { assessmentId }, lineage, update: { update } } = part
    const message = JSON.stringify({ type: 'update', lineage, update: Buffer.from(update).toString('base64') })
    const frame = new OutgoingMessage(assessmentId).writeStateless(message).toUint8Array()
    for (const other of membersOf(assessmentId)) if (!isSamePage(other, part.sender)) other.connection!.send(frame)
  }

  /** Gives back whether the message waits to be stored now. */
  async function take(sender: M, { n, lineage, layout, update: bytes }: Message, size: number, arrivedAt: number): Promise<boolean> {
    const { writes } = sender
    if (writes.isOver) return false
    const message: Unanswered = { n }
    writes.unanswered.push(message)
    const refuse = (reason: DocumentRefusal['reason']) => {
      message.outcome = { stored: false, reason }
      sendAnswers(sender)
    }
    try {
      if (!EDITOR_ROLES.includes(sender.role)) {
        refuse('forbidden')
        return false
      }
      if (layout !== LAYOUT_VERSION) throw new DocumentRefusal('reload')
      const update = inspectUpdate(bytes)
      await checkOwner(sender, update.clientId)
      // The tab sends it again to the server that comes after this one.
      if (isClosing || writes.isOver) return false
      if (performance.now() >= arrivedAt + giveUpMs) {
        cutOffUnstored(sender, 1)
        return false
      }
      const part: Part<M> = { sender, userId: sender.user.id, message, lineage, update, size, arrivedAt, number: ++handedOn, tries: 0, isDone: false }
      if (queue.add(sender.assessmentId, part)) {
        handOn(part)
        return true
      }
      cutOff(sender, 'too-much')
    } catch (error) {
      if (error instanceof DocumentRefusal) {
        const { reason, check } = error
        log.warn({ reason, check }, 'Live: update refused')
        refuse(reason)
      } else {
        log.error(failureKind(error), 'Live: update could not be checked')
        cutOff(sender, 'failed')
      }
    }
    return false
  }

  return {
    /** From now on the connection hears what the others write. */
    join({ writes }: M): void {
      writes.joinedAt = handedOn
    },

    /** Takes in a message of a connection. False when it cannot be read. */
    receive(member: M, text: string): boolean {
      const arrivedAt = performance.now()
      const message = readMessage(text)
      if (message === null) return false
      if (message === undefined || isClosing) return true
      const size = message.update.length + MESSAGE_COST
      if (hold(member, size)) {
        member.writes.line = member.writes.line.then(async () => {
          if (!(await take(member, message, size, arrivedAt))) release(member, size)
        })
      } else {
        cutOff(member, 'too-much')
      }
      return true
    },

    /** Stores what waits for the assessment. Never rejects, and takes no longer than giveUpMs. */
    settle: queue.settle,

    /** Takes nothing in any more, and stores what waits. */
    close(): Promise<void> {
      isClosing = true
      return queue.close()
    },
  }
}
