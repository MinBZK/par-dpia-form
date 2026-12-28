// The requests of a browser that works in the document of an assessment, for
// the tests of the routes that serve it.
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { expect, vi } from 'vitest'
import * as Y from 'yjs'
import { LAYOUT_VERSION } from '@overheid-assessment/sync'
import { db } from '../../src/db/connection.js'
import { assessmentInstances } from '../../src/db/schema.js'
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

/** Lets this happen while a request waits for the lock of the assessment, and gives its answer. */
export async function whileWaiting<Answer>(assessmentId: string, send: () => Promise<Answer>, happen: () => Promise<unknown>): Promise<Answer> {
  const { sent } = await db.transaction(async (tx) => {
    await tx.select().from(assessmentInstances).where(eq(assessmentInstances.id, assessmentId)).for('update')
    const sent = send()
    await vi.waitFor(async () => {
      const [{ waiting }] = await db.execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
      )
      expect(waiting).toBe(1)
    }, { timeout: 10_000 })
    await happen()
    return { sent }
  })
  return sent
}

/** What a tab holds after it opened the document. */
export interface Replica {
  doc: Y.Doc
  lineage: string
  seq: number
}

// Above the range of the server, and never the same twice in a test run.
let nextClientId = 100_000

export function replicaOf(opened: { lineage: string; seq: number; state: string }): Replica {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytesOf(opened.state))
  doc.clientID = nextClientId++
  return { doc, lineage: opened.lineage, seq: opened.seq }
}

/** What this changes in the document, as the one update a tab sends for it. */
export function updateOf(doc: Y.Doc, change: (doc: Y.Doc) => void): Uint8Array {
  const updates: Uint8Array[] = []
  const collect = (update: Uint8Array) => { updates.push(update) }
  doc.on('update', collect)
  change(doc)
  doc.off('update', collect)
  return Y.mergeUpdates(updates)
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
