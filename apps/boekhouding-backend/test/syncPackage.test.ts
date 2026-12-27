import { describe, it, expect } from 'vitest'
import * as Y from 'yjs'
import { docFromState, OUTPUT_SCHEMA_URL, stateFromDoc } from '@overheid-assessment/sync'

// Yjs compares constructors, so a document of a second copy of yjs is not a
// document to the first.
describe('the assessment-sync package', () => {
  const state = {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01T00:00:00.000Z' },
    answers: { '0.1': { value: 'Inleiding', lastEditedAt: '2026-01-01T00:00:00.000Z' } },
  }

  it('makes documents of the yjs the backend imports', () => {
    expect(docFromState(state, { isText: () => true })).toBeInstanceOf(Y.Doc)
  })

  it('reads a document the backend loaded with its own yjs', () => {
    const stored = Y.encodeStateAsUpdate(docFromState(state, { isText: () => true }))
    const loaded = new Y.Doc()
    Y.applyUpdate(loaded, stored)
    expect(stateFromDoc(loaded, { previous: state })).toEqual(state)
  })
})
