import * as Y from 'yjs'
import { answerText } from './layout.js'
import type { TextDelta } from './view.js'

/** How far a document goes, by client id: the clocks of a state vector. */
export type Clocks = Map<number, number>

export const clocksOf = (doc: Y.Doc): Clocks => Y.decodeStateVector(Y.encodeStateVector(doc))

/** The changes in an update that add something, without what it only deletes. */
function* structsIn(update: Uint8Array): Generator<{ client: number; from: number; to: number }> {
  for (const struct of Y.decodeUpdate(update).structs) {
    // Yjs fills a hole between two updates with a struct that holds nothing.
    if (struct instanceof Y.Skip) continue
    const { client, clock } = struct.id
    yield { client, from: clock, to: clock + struct.length }
  }
}

/** Move the clocks to what an update brings, except where something is missing in between. */
export function extend(clocks: Clocks, update: Uint8Array): void {
  for (const { client, from, to } of structsIn(update)) {
    const known = clocks.get(client) ?? 0
    if (from <= known && to > known) clocks.set(client, to)
  }
}

/** Whether a document that goes this far has taken in all of an update, or left a part waiting for something else. */
export function isWithin(update: Uint8Array, clocks: Clocks): boolean {
  const deletions = [...Y.decodeUpdate(update).ds.clients].flatMap(([client, items]) =>
    items.map(({ clock, len }) => ({ client, to: clock + len })),
  )
  return [...structsIn(update), ...deletions].every(({ client, to }) => to <= (clocks.get(client) ?? 0))
}

/** Up to which clocks a document has to go to take in an update. A text or a map is never in another one. */
function* needsOf(update: Uint8Array): Generator<{ client: number; to: number }> {
  const { structs, ds } = Y.decodeUpdate(update)
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue
    yield { client: struct.id.client, to: struct.id.clock }
    const { origin, rightOrigin } = struct as Partial<Y.Item>
    for (const id of [origin, rightOrigin]) if (id) yield { client: id.client, to: id.clock + 1 }
  }
  for (const [client, deletions] of ds.clients)
    for (const { clock, len } of deletions) yield { client, to: clock + len }
}

/** Whether a document that goes this far can take in all of an update. */
export function fits(update: Uint8Array, clocks: Clocks): boolean {
  const reached = new Map(clocks)
  extend(reached, update)
  return [...needsOf(update)].every(({ client, to }) => to <= (reached.get(client) ?? 0))
}

/**
 * How many of these updates, of which each builds on the one before, can go
 * together to a document that goes as far as `clocks`. The first one always
 * goes. One that waits for something else than that one does comes later.
 */
export function countTogether(updates: readonly Uint8Array[], clocks: Clocks): number {
  const reached = new Map(clocks)
  for (const [at, update] of updates.entries()) {
    const needs = [...needsOf(update)]
    if (at === 0) for (const { client, to } of needs) reached.set(client, Math.max(to, reached.get(client) ?? 0))
    extend(reached, update)
    if (needs.some(({ client, to }) => to > (reached.get(client) ?? 0))) return at
  }
  return updates.length
}

type Deletions = ReturnType<typeof Y.decodeUpdate>['ds']

/** Whether everything the first one deletes is in the second one too. */
const isDeletedIn = ({ clients }: Deletions, gone: Deletions): boolean =>
  [...clients].every(([client, deletions]) =>
    deletions.every(({ clock, len }) =>
      gone.clients.get(client)?.some((other) => other.clock <= clock && clock + len <= other.clock + other.len),
    ),
  )

/**
 * Whether the stored document holds an update. The clocks say so for what it
 * adds. `answer` came from the server and names everything that is deleted.
 */
export function wasStored(update: Uint8Array, clocks: Clocks, answer: Uint8Array): boolean {
  return isWithin(update, clocks) && isDeletedIn(Y.decodeUpdate(update).ds, Y.decodeUpdate(answer).ds)
}

/** Whether an update adds nothing and only deletes what is gone in a document already. */
export function isKnownRemoval(update: Uint8Array, doc: Y.Doc): boolean {
  const { structs, ds } = Y.decodeUpdate(update)
  return structs.length === 0 && isDeletedIn(ds, Y.createDeleteSetFromStructStore(doc.store))
}

type Ranges = Map<number, { from: number; to: number }[]>

/** What the updates add, by client id and in the order of its clock. */
function additionsIn(updates: readonly Uint8Array[]): Ranges {
  const added: Ranges = new Map()
  for (const { client, from, to } of updates.flatMap((update) => [...structsIn(update)])) {
    const ranges = added.get(client) ?? []
    const last = ranges[ranges.length - 1]
    if (last !== undefined && from <= last.to) last.to = Math.max(last.to, to)
    else ranges.push({ from, to })
    added.set(client, ranges)
  }
  return added
}

const isIn = (ranges: Ranges, client: number, clock: number): boolean =>
  ranges.get(client)?.some(({ from, to }) => from <= clock && clock < to) === true

/**
 * What `updates` did to a text, as a change of that text in `doc`. `after`
 * holds both, and can hold work of others that is not in `doc`: nothing of that
 * goes along. A comparison of two versions could not tell whose it is.
 */
export function changeBy(updates: readonly Uint8Array[], after: Y.Doc, doc: Y.Doc, address: string): TextDelta {
  const added = additionsIn(updates)
  const { ds: removed } = Y.decodeUpdate(Y.mergeUpdates([...updates]))
  const delta: { retain?: number; delete?: number; insert?: string }[] = []
  for (let item = answerText(after, address)._start; item !== null; item = item.right) {
    const { client, clock } = item.id
    const known = Y.getState(doc.store, client)
    const end = Math.min(clock + item.length, known)
    for (let at = clock; at < end;) {
      const there = Y.getItem(doc.store, Y.createID(client, at)) as Y.Item
      const next = Math.min(there.id.clock + there.length, end)
      for (; !there.deleted && at < next; at++) {
        const kind = Y.isDeleted(removed, Y.createID(client, at)) ? 'delete' : 'retain'
        const last = delta[delta.length - 1]
        if (last?.[kind] === undefined) delta.push({ [kind]: 1 })
        else last[kind]++
      }
      at = next
    }
    // What is deleted has a length and no characters.
    if (item.deleted) continue
    for (const [at, character] of item.content.getContent().entries()) {
      if (clock + at < known || !isIn(added, client, clock + at)) continue
      const last = delta[delta.length - 1]
      if (last?.insert === undefined) delta.push({ insert: character })
      else last.insert += character
    }
  }
  return delta
}

/**
 * A text as it would be without what `updates` did to it. `doc` holds the
 * updates and `before` does not. More than reading it from `before`: what a
 * colleague typed next to such a change can only stand where the change is.
 */
export function textWithout(updates: readonly Uint8Array[], doc: Y.Doc, before: Y.Doc, address: string): string {
  const added = additionsIn(updates)
  let text = ''
  for (let item = answerText(doc, address)._start; item !== null; item = item.right) {
    const { client, clock } = item.id
    const known = Y.getState(before.store, client)
    if (item.deleted) {
      // Deleted by the updates when it still stands in the other document.
      const end = Math.min(clock + item.length, known)
      for (let at = clock; at < end;) {
        const there = Y.getItem(before.store, Y.createID(client, at)) as Y.Item
        const [from, to] = [at - there.id.clock, end - there.id.clock]
        if (!there.deleted) text += there.content.getContent().slice(from, to).join('')
        at = there.id.clock + there.length
      }
      continue
    }
    for (const [at, character] of item.content.getContent().entries()) {
      if (clock + at < known || !isIn(added, client, clock + at)) text += character
    }
  }
  return text
}

/** The characters that `updates` added and someone else deleted in `doc`, by the item there that they were in. */
export function takenFrom(updates: readonly Uint8Array[], doc: Y.Doc): Map<Y.Item, string> {
  const taken = new Map<Y.Item, string>()
  const { structs, ds } = Y.decodeUpdate(Y.mergeUpdates([...updates]))
  for (const struct of structs) {
    if (!(struct instanceof Y.Item && struct.content instanceof Y.ContentString)) continue
    const { client, clock } = struct.id
    const end = clock + struct.length
    for (let at = clock; at < end;) {
      const there = Y.getItem(doc.store, Y.createID(client, at)) as Y.Item
      const next = Math.min(there.id.clock + there.length, end)
      for (; there.deleted && at < next; at++) {
        if (Y.isDeleted(ds, Y.createID(client, at))) continue
        taken.set(there, (taken.get(there) ?? '') + struct.content.str.charAt(at - clock))
      }
      at = next
    }
  }
  return taken
}

/** A text with what `takenFrom` found, where it stood. */
export function textWith(taken: ReadonlyMap<Y.Item, string>, doc: Y.Doc, address: string): string {
  let text = ''
  for (let item = answerText(doc, address)._start; item !== null; item = item.right) {
    text += item.deleted ? (taken.get(item) ?? '') : item.content.getContent().join('')
  }
  return text
}
