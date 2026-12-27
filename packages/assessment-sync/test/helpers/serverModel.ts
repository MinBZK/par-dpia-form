import * as Y from 'yjs'
import { parseInstanceAddress } from '../../src/address.js'
import { checkDoc, orphansOf } from '../../src/check.js'
import { heldAt } from '../../src/entries.js'
import { heldAddresses, LAYOUT_VERSION, rawText, rootsOf } from '../../src/layout.js'
import type {
  ExchangeAnswer,
  ExchangeRequest,
  OpenedDocument,
  Refusal,
  Reply,
  StopReason,
  StoredChange,
} from '../../src/protocol.js'
import { applyStateToDoc } from '../../src/translate.js'
import type { AssessmentState } from '../../src/types.js'
import { dropAnswer } from '../../src/write.js'
import { isText } from './states.js'

/** Client ids up to here are the server's own. */
const SERVER_IDS = 0xffff

/** One value that a write changed in the stored document. Null stands for no value. */
export interface StoredValue {
  address: string
  /** Who wrote it, or null for the server itself. */
  by: string | null
  from: unknown
  to: unknown
  sender: Sender
}

/** What the page that made a request knew at that moment. */
export interface Sender {
  sentAt: number
  /** When it last heard what is stored. */
  lookedAt: number
  /** The changes to a stored value it had heard of. */
  heard: ReadonlySet<StoredValue>
}

const NOBODY: Sender = { sentAt: 0, lookedAt: 0, heard: new Set() }

/**
 * What the server does with an open, a pull and a write, without a database: it
 * keeps bytes and nothing between two requests. The checks are the ones the
 * README lists under "Updates van een browser".
 */
export class ServerModel {
  bytes: Uint8Array
  lineage = 'lineage 1'
  seq = 0
  /** Which user a client id belongs to. */
  clients = new Map<number, string>()
  problem: StopReason | null = null
  readonly refusals: Refusal[] = []
  /** How many updates of a page had a hole between what they add. The server refuses those. */
  gaps = 0
  readonly values: StoredValue[] = []
  /** Every character that has been in the stored document, and so in the history. */
  readonly seen = new Set<string>()
  /** Every character that came in an answer of a row that is gone. */
  readonly dropped = new Set<string>()
  readonly relayed: { change: StoredChange; from: object | null; values: StoredValue[] }[] = []
  private builds = 1

  constructor(state: AssessmentState) {
    const doc = new Y.Doc()
    doc.clientID = this.builds
    applyStateToDoc(doc, state, { isText })
    this.bytes = Y.encodeStateAsUpdate(doc)
  }

  get doc(): Y.Doc {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, this.bytes)
    return doc
  }

  text(address: string): string {
    const held = heldAt(this.doc, address)
    return held?.kind === 'text' ? held.value : ''
  }

  open(): Reply<OpenedDocument, StopReason> {
    if (this.problem !== null) return { status: 'refused', problem: this.problem }
    return { status: 'ok', lineage: this.lineage, seq: this.seq, layout: LAYOUT_VERSION, state: this.bytes }
  }

  exchange(
    user: string,
    request: ExchangeRequest,
    from: object | null,
    sender = NOBODY,
  ): Reply<ExchangeAnswer> | { status: 'current' } {
    const { lineage, vector, update } = request
    const refuse = (problem: Refusal): { status: 'refused'; problem: Refusal } => {
      this.refusals.push(problem)
      return { status: 'refused', problem }
    }
    if (this.problem !== null) return refuse(this.problem)
    if (lineage !== this.lineage) return refuse('lineage')
    if (update === undefined) {
      if (request.seq === this.seq) return { status: 'current' }
      return { status: 'ok', lineage, seq: this.seq, update: Y.diffUpdate(this.bytes, vector) }
    }

    const { structs, ds } = Y.decodeUpdate(update)
    if (structs.some((struct) => struct instanceof Y.Skip)) this.gaps++
    const ids = new Set(structs.map((struct) => struct.id.client))
    if (ids.size > 1 || structs.some((struct) => !(struct instanceof Y.Item))) return refuse('update-refused')
    const doc = this.doc
    const [id] = ids
    if (id !== undefined) {
      if (id <= SERVER_IDS) return refuse('update-refused')
      const owner = this.clients.get(id)
      if (owner !== undefined && owner !== user) return refuse('client-id')
    }
    // The sender goes on from something that is not here.
    for (const [client, clock] of Y.decodeStateVector(vector)) {
      if (clock > Y.getState(doc.store, client)) return refuse('ahead')
    }

    const before = this.doc
    Y.applyUpdate(doc, update)
    if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return refuse('ahead')
    if (id !== undefined) this.clients.set(id, user)
    const dropped = this.dropRows(before, doc)
    if (checkDoc(doc).length > 0) return refuse('update-refused')
    if (structs.length > 0 || ds.clients.size > 0) this.store(before, doc, user, from, sender)
    return { status: 'ok', lineage, seq: this.seq, update: Y.diffUpdate(this.bytes, vector), dropped }
  }

  /** What the server or an ordinary save changes in the document itself. */
  write(change: (doc: Y.Doc) => void): void {
    const doc = this.doc
    doc.clientID = this.builds
    doc.transact(() => {
      change(doc)
      for (const address of orphansOf(doc)) dropAnswer(doc, address)
    })
    this.store(this.doc, doc, null, null, NOBODY)
  }

  /** Build the document anew: the same content from another beginning. */
  rebuild(): void {
    const before = this.doc
    const doc = new Y.Doc()
    doc.clientID = ++this.builds
    doc.transact(() => {
      const [from, to] = [rootsOf(before), rootsOf(doc)]
      for (const name of ['meta', 'answers', 'instances', 'completed'] as const) {
        for (const [key, value] of from[name]) to[name].set(key, value)
      }
      for (const name of before.share.keys()) {
        if (name.startsWith('t:')) doc.getText(name).insert(0, before.getText(name).toString())
      }
    })
    this.bytes = Y.encodeStateAsUpdate(doc)
    this.lineage = `lineage ${this.builds}`
    this.seq = 0
    this.clients.clear()
  }

  // A browser adds the marker of a first row only. What is left without a row goes, under the server's own id.
  private dropRows(before: Y.Doc, doc: Y.Doc): string[] {
    doc.clientID = this.builds
    const { instances } = rootsOf(doc)
    return doc.transact(() => {
      for (const marker of [...instances.keys()]) {
        if (!rootsOf(before).instances.has(marker) && parseInstanceAddress(marker)?.index !== 0)
          instances.delete(marker)
      }
      const orphans = orphansOf(doc)
      for (const address of orphans) {
        for (const character of rawText(doc, address)) this.dropped.add(character)
        dropAnswer(doc, address)
      }
      return orphans
    })
  }

  private store(before: Y.Doc, after: Y.Doc, user: string | null, from: object | null, sender: Sender): void {
    const update = Y.encodeStateAsUpdate(after, Y.encodeStateVector(before))
    this.bytes = Y.encodeStateAsUpdate(after)
    this.seq++
    for (const address of heldAddresses(after))
      for (const character of rawText(after, address)) this.seen.add(character)
    const values: StoredValue[] = []
    const { answers } = rootsOf(after)
    for (const address of new Set([...answers.keys(), ...rootsOf(before).answers.keys()])) {
      const [was, is] = [before, after].map((doc) => {
        const held = heldAt(doc, address)
        return held?.kind === 'value' ? held.value : null
      })
      if (was === is) continue
      values.push({ address, by: user, from: was, to: is, sender })
    }
    this.values.push(...values)
    this.relayed.push({ change: { lineage: this.lineage, seq: this.seq, update }, from, values })
  }
}
