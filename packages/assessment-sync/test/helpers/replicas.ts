import * as Y from 'yjs'

/** A second replica of a document, with a client id of its own. */
export function replicaOf(source: Y.Doc, clientID: number): Y.Doc {
  const replica = new Y.Doc()
  replica.clientID = clientID
  Y.applyUpdate(replica, Y.encodeStateAsUpdate(source))
  return replica
}

/** Send each replica what the other one has. */
export function exchange(a: Y.Doc, b: Y.Doc): void {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(b, toB)
  Y.applyUpdate(a, toA)
}

/** The document as a replica sees it that received everything in one update. */
export function reloaded(source: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(source))
  return copy
}
