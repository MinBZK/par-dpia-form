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
  /** What was handed on to it. What that stored comes later. */
  parts?: readonly { values: StoredValue[] }[]
}

const NOBODY: Sender = { sentAt: 0, lookedAt: 0, heard: new Set() }

/** What a server tells everyone about a stored change. Without the change itself they have to ask. */
export interface Told {
  change: StoredChange | null
  /** Who does not need to hear it. */
  except: ReadonlySet<object | null>
  values: StoredValue[]
}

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
  /** The rows that were gone from the stored document at some time. */
  readonly goneRows = new Set<string>()
  readonly relayed: Told[] = []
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

    const problem = this.problemOf(user, update)
    if (problem !== null) return refuse(problem)
    // The sender goes on from something that is not here.
    const { store } = this.doc
    for (const [client, clock] of Y.decodeStateVector(vector)) {
      if (clock > Y.getState(store, client)) return refuse('ahead')
    }
    const result = this.put(user, update, sender)
    if (typeof result === 'string') return refuse(result)
    const { change, values, dropped } = result
    if (change !== null) this.relayed.push({ change, except: new Set([from]), values })
    return { status: 'ok', lineage, seq: this.seq, update: Y.diffUpdate(this.bytes, vector), dropped }
  }

  /** What is wrong with an update of this person, as far as that shows without the stored document. */
  problemOf(user: string, update: Uint8Array): Refusal | null {
    const { structs } = Y.decodeUpdate(update)
    if (structs.some((struct) => struct instanceof Y.Skip)) this.gaps++
    const ids = new Set(structs.map((struct) => struct.id.client))
    if (ids.size > 1 || structs.some((struct) => !(struct instanceof Y.Item))) return 'update-refused'
    const [id] = ids
    if (id === undefined) return null
    if (id <= SERVER_IDS) return 'update-refused'
    return (this.clients.get(id) ?? user) === user ? null : 'client-id'
  }

  /** Store one update, or say why not. An update that builds on something that is not here is `ahead`. */
  put(
    user: string,
    update: Uint8Array,
    sender: Sender,
  ): Refusal | { change: StoredChange | null; values: StoredValue[]; dropped: string[] } {
    const { structs, ds } = Y.decodeUpdate(update)
    const doc = this.doc
    const before = this.doc
    Y.applyUpdate(doc, update)
    if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) return 'ahead'
    const dropped = this.dropRows(before, doc)
    if (checkDoc(doc).length > 0) return 'update-refused'
    for (const { id } of structs) this.clients.set(id.client, user)
    const isEmpty = structs.length === 0 && ds.clients.size === 0
    return { ...(isEmpty ? { change: null, values: [] } : this.store(before, doc, user, sender)), dropped }
  }

  /** What the server or an ordinary save changes in the document itself. */
  write(change: (doc: Y.Doc) => void): void {
    const doc = this.doc
    doc.clientID = this.builds
    doc.transact(() => {
      change(doc)
      for (const address of orphansOf(doc)) dropAnswer(doc, address)
    })
    this.relayed.push({ ...this.store(this.doc, doc, null, NOBODY), except: new Set() })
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

  private store(
    before: Y.Doc,
    after: Y.Doc,
    user: string | null,
    sender: Sender,
  ): { change: StoredChange; values: StoredValue[] } {
    const update = Y.encodeStateAsUpdate(after, Y.encodeStateVector(before))
    this.bytes = Y.encodeStateAsUpdate(after)
    this.seq++
    for (const row of rootsOf(before).instances.keys()) if (!rootsOf(after).instances.has(row)) this.goneRows.add(row)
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
    return { change: { lineage: this.lineage, seq: this.seq, update }, values }
  }
}
