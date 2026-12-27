// The requests of a browser that works in the document of an assessment, for
// the tests of the routes that serve it.
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { LAYOUT_VERSION } from '@overheid-assessment/sync'
import type { SeededUser } from './fixtures.js'
import { headersFor } from './savesClient.js'

export const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
export const bytesOf = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

const documentUrl = (assessmentId: string) => `/api/v1/assessments/${assessmentId}/document`

export async function open(app: FastifyInstance, user: SeededUser | null, assessmentId: string) {
  return app.inject({ method: 'GET', url: documentUrl(assessmentId), headers: user ? await headersFor(user) : {} })
}

export async function call(app: FastifyInstance, user: SeededUser | null, assessmentId: string, action: string, payload: unknown) {
  return app.inject({
    method: 'POST',
    url: `${documentUrl(assessmentId)}/${action}`,
    headers: user ? await headersFor(user) : {},
    payload: payload as object,
  })
}

/** What a tab holds after it opened the document. */
export interface Replica {
  doc: Y.Doc
  lineage: string
  seq: number
}

export function replicaOf(opened: { lineage: string; seq: number; state: string }): Replica {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytesOf(opened.state))
  return { doc, lineage: opened.lineage, seq: opened.seq }
}

/** What each request of a tab names: where it is, and what it has. */
export const positionOf = ({ doc, lineage, seq }: Replica) => ({
  lineage, seq, layout: LAYOUT_VERSION, vector: base64(Y.encodeStateVector(doc)),
})

/** A stored document after this many pages each wrote something in it and took it out again. */
export function afterPages(state: Uint8Array, pages: number): Uint8Array {
  const updates = Array.from({ length: pages }, (_, page) => {
    const doc = new Y.Doc()
    doc.clientID = 4_000_000_000 + page
    doc.getMap('answers').set(`99.${page}`, { v: page })
    doc.getMap('answers').delete(`99.${page}`)
    return Y.encodeStateAsUpdate(doc)
  })
  return Y.mergeUpdates([state, ...updates])
}
