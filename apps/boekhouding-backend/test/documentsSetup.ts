// For the projects of vitest.config.ts that run the tests about saving with
// documents on. After every test each document holds what is stored for its
// assessment. With the document in the lead the stored state is also exactly
// what the document gives back.
import { afterEach, expect } from 'vitest'
import { eq } from 'drizzle-orm'
import * as Y from 'yjs'
import { stateFromDoc, type AssessmentState } from '@overheid-assessment/sync'

// These tests write the row of the assessment themselves after the last save,
// as a server without documents would: a later revision, or a state without a
// URN. They leave one document behind, and no other test does.
const LEAVE_ONE_BEHIND = new Set([
  'gets no stamp when the stored state has other content than its hash, and that is logged without content',
  'names no definition for a stored state without one',
  "is refused after a colleague saved, and the stamp names the colleague's content",
  'names none after a save by a pod of the previous release, for a state with the stored content',
  'names none after a save by a pod of the previous release, for a state with other content',
])

afterEach(async ({ task }) => {
  // These look at the documents themselves, and leave some behind.
  if (task.file.name.startsWith('test/documents/')) return

  // Not at the top: setup.ts points these modules at the test database first.
  const { db } = await import('../src/db/connection.js')
  const { assessmentDocuments, assessmentInstances } = await import('../src/db/schema.js')
  const { config } = await import('../src/config.js')
  const { syncState } = await import('../src/documents/documentCodec.js')
  const { stateUrn, versionHash } = await import('../src/utils/versionHash.js')

  const held = await db
    .select({ document: assessmentDocuments, revision: assessmentInstances.currentVersion, state: assessmentInstances.cachedState })
    .from(assessmentDocuments)
    .innerJoin(assessmentInstances, eq(assessmentInstances.id, assessmentDocuments.assessmentInstanceId))
  const behind = held.filter(({ document, revision, state }) => document.revision !== revision || stateUrn(state) === null)
  expect(behind).toHaveLength(LEAVE_ONE_BEHIND.has(task.name) ? 1 : 0)
  for (const { document, state } of held.filter(row => !behind.includes(row))) {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, document.state)
    expect(versionHash(stateFromDoc(doc))).toBe(versionHash(state))
    expect(syncState(document, state).kind).toBe('unchanged')
    if (config.documentLeads) expect(stateFromDoc(doc, { previous: state as AssessmentState })).toEqual(state)
  }
})
