import * as Y from 'yjs'
import { STATE_BODY_LIMIT } from '../utils/routeSchemas.js'
import { MAX_GENERATION } from './documentCodec.js'
import { DocumentRefusal } from './refusals.js'
import { rowNumberIn } from './rows.js'

// Items plus deleted ranges in one update. Measured on a DPIA with 60
// processings, 665 rows in all: filling it in at once takes 9,670 of them, and
// changing every answer in it at once 9,000.
export const MAX_PARTS = 25_000

// Rows that one update adds. That same DPIA has 1,031 of them when every group
// shows at least its first one. A page adds 17 for a new processing.
export const MAX_NEW_ROWS = 5_000

// What the document may take in all, and the state it holds as JSON. A state of
// this size fits in an ordinary save, with 1 MiB for what else that carries.
export const MAX_TOTAL_BYTES = STATE_BODY_LIMIT - 1024 * 1024

// Where small changes stop too, for a document that is above MAX_TOTAL_BYTES.
export const MAX_DOCUMENT_BYTES = MAX_TOTAL_BYTES + 4 * 1024 * 1024

// In characters, for one answer. A page of A4 holds about 3,000.
export const MAX_TEXT_LENGTH = 2_000_000

// How far the items of one client id go. Yjs counts a character as one, and
// counts exactly up to 2 ** 53.
const MAX_CLOCK = 2 ** 31

export const MAX_CLIENT_ID = 0xffff_ffff

/** An update of a browser that holds nothing the document has no place for. */
export interface InspectedUpdate {
  update: Uint8Array
  /** The client id its items are under. Undefined for an update that only deletes. */
  clientId?: number
  /** Per client id up to where its items have to be stored for this update to fit on. */
  needs: ReadonlyMap<number, number>
  /** The numbers of the rows it names. A row that the document has already can be missing here. */
  rowNumbers: ReadonlySet<number>
}

/** The start of an update: how many client ids have items in it, and how many the first one has. */
function readHead(update: Uint8Array): { clients: number; items: number } {
  // A number has 7 bits in a byte, the lowest first, and the last byte is below 128.
  let items = 0
  for (let at = 1; at < update.length; at++) {
    items += (update[at] & 127) * 128 ** (at - 1)
    if (update[at] < 128) break
  }
  return { clients: update[0], items }
}

function decode(update: Uint8Array) {
  try {
    return Y.decodeUpdate(update)
  } catch {
    throw new DocumentRefusal('update-refused', 'undecodable')
  }
}

// What the writers of assessment-sync make: a piece of text, one value, or
// either of these that is deleted again.
const isPlain = (content: Y.Item['content']): boolean =>
  content instanceof Y.ContentString
  || content instanceof Y.ContentDeleted
  || (content instanceof Y.ContentAny && content.arr.length === 1)

// A marker is the value `true`, and so is a completed chapter. One that takes
// the place of an earlier value does not say in which of the two it is.
const canBeRow = ({ content, parent }: Y.Item): boolean =>
  content instanceof Y.ContentAny && content.arr[0] === true && (parent as unknown) !== 'completed'

/**
 * The checks of an update that need no document and no database. Throws a
 * DocumentRefusal.
 *
 * All items are under one client id that is not the server's, follow on each
 * other without a gap, and stand in a root of the document. The document does
 * not show it afterwards when they do not.
 *
 * A number of many bytes can come out as NaN. That is not below any limit, and
 * not above it either, so the checks ask for what is allowed.
 */
export function inspectUpdate(update: Uint8Array): InspectedUpdate {
  const head = readHead(update)
  if (head.clients > 1) throw new DocumentRefusal('update-refused', 'client')
  if (head.clients === 1 && !(head.items <= MAX_PARTS)) throw new DocumentRefusal('update-refused', 'size')
  const { structs, ds } = decode(update)
  // A client id without items does not show in what is decoded.
  if (head.clients === 1 && structs.length === 0) throw new DocumentRefusal('update-refused', 'client')
  const ranges = [...ds.clients.values()].reduce((sum, { length }) => sum + length, 0)
  if (structs.length + ranges > MAX_PARTS) throw new DocumentRefusal('update-refused', 'size')

  const needs = new Map<number, number>()
  const need = (client: number, clock: number) => {
    if (!(client <= MAX_CLIENT_ID)) throw new DocumentRefusal('update-refused', 'client')
    needs.set(client, Math.max(clock, needs.get(client) ?? 0))
  }

  const first = structs[0]?.id
  let end = first?.clock ?? 0
  let rows = 0
  const rowNumbers = new Set<number>()
  if (first !== undefined) {
    if (first.client <= MAX_GENERATION) throw new DocumentRefusal('update-refused', 'client')
    need(first.client, end)
  }
  for (const struct of structs) {
    const isNext = struct.id.client === first.client && struct.id.clock === end && struct.length > 0
    if (!isNext || !(struct instanceof Y.Item) || struct.parent instanceof Y.ID || !isPlain(struct.content)) {
      throw new DocumentRefusal('update-refused', 'items')
    }
    for (const neighbour of [struct.origin, struct.rightOrigin]) {
      if (neighbour === null) continue
      if (!(neighbour.clock < MAX_CLOCK)) throw new DocumentRefusal('update-refused', 'clock')
      if (neighbour.client !== first.client) need(neighbour.client, neighbour.clock + 1)
      else if (neighbour.clock >= end) throw new DocumentRefusal('update-refused', 'items')
    }
    // A piece that is gone has a length of its own choice.
    if (struct.length > MAX_TEXT_LENGTH) throw new DocumentRefusal('update-refused', 'length')
    end += struct.length
    if (end > MAX_CLOCK) throw new DocumentRefusal('update-refused', 'clock')
    if (canBeRow(struct)) rows++
    // The key in a map, or the name of a text.
    rowNumberIn(struct.parentSub ?? String(struct.parent)).forEach(number => rowNumbers.add(number))
  }
  if (rows > MAX_NEW_ROWS) throw new DocumentRefusal('update-refused', 'rows')
  for (const [client, deleted] of ds.clients) {
    for (const { clock, len } of deleted) {
      if (!(len >= 1)) throw new DocumentRefusal('update-refused', 'deletes')
      if (!(clock + len <= MAX_CLOCK)) throw new DocumentRefusal('update-refused', 'clock')
      if (client !== first?.client || clock + len > end) need(client, clock + len)
    }
  }
  return { update, clientId: first?.client, needs, rowNumbers }
}
