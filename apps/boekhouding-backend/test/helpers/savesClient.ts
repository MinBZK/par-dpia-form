// A client that saves over the API, for the tests that compare what the
// database holds afterwards, and a reader for the document of an assessment.
import { isDeepStrictEqual } from 'node:util'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { OUTPUT_SCHEMA_URL, stateFromDoc, type AssessmentState } from '@overheid-assessment/sync'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments, assessmentInstances } from '../../src/db/schema.js'
import { versionHash } from '../../src/utils/versionHash.js'
import { getJwks } from './testContext.js'
import type { SeededUser } from './fixtures.js'

export const URN = 'urn:nl:dpia:3.0'
export const AT = '2026-01-01T00:00:00.000Z'

export const answer = (value: unknown, lastEditedAt = AT) => ({ value, lastEditedAt })

export const stateOf = (answers: Record<string, unknown>, more: Record<string, unknown> = {}, urn = URN) => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { urn, createdAt: AT },
  answers,
  ...more,
})

export async function headersFor(user: SeededUser) {
  return { authorization: `Bearer ${await getJwks().signToken({ sub: user.oidcSub, email: user.email, name: user.displayName })}` }
}

export async function put(app: FastifyInstance, user: SeededUser, assessmentId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: 'PUT',
    url: `/api/v1/assessments/${assessmentId}`,
    headers: await headersFor(user),
    payload,
  })
}

export async function storedAssessment(assessmentId: string) {
  const [row] = await db
    .select({ currentVersion: assessmentInstances.currentVersion, cachedState: assessmentInstances.cachedState })
    .from(assessmentInstances)
    .where(eq(assessmentInstances.id, assessmentId))
  return row as { currentVersion: number; cachedState: AssessmentState }
}

/** The row of the document, with the state it holds read next to what is stored for the assessment. */
export async function storedDocument(assessmentId: string) {
  const [row] = await db
    .select()
    .from(assessmentDocuments)
    .where(eq(assessmentDocuments.assessmentInstanceId, assessmentId))
  if (row === undefined) return undefined
  const doc = new Y.Doc()
  Y.applyUpdate(doc, row.state)
  const { cachedState } = await storedAssessment(assessmentId)
  const held = stateFromDoc(doc)
  return {
    ...row,
    doc,
    held,
    isUpToDate: versionHash(held) === versionHash(cachedState)
      && isDeepStrictEqual(held._prescanAnswers, cachedState._prescanAnswers),
  }
}
