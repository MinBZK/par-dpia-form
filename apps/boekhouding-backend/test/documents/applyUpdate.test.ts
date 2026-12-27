import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyUpdate, MAX_DOCUMENT_MS, MAX_UPDATE_MS } from '../../src/documents/applyUpdate.js'
import { content, rawUpdate } from '../helpers/rawUpdate.js'

const words = rawUpdate({ items: Array.from({ length: 50_000 }, () => ({ holds: content.string('woord ') })) })

it('takes in an update within its time', () => {
  expect([MAX_UPDATE_MS, MAX_DOCUMENT_MS]).toEqual([1_000, 5_000])
  const doc = new Y.Doc()
  applyUpdate(doc, words, MAX_DOCUMENT_MS)
  expect(doc.getText('t:4').length).toBe(300_000)
})

it('stops at the end of it, and can do the next one', () => {
  expect(() => applyUpdate(new Y.Doc(), words, 1)).toThrow(expect.objectContaining({ code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' }))
  const doc = new Y.Doc()
  applyUpdate(doc, rawUpdate({ items: [{ holds: content.string('x') }] }), MAX_UPDATE_MS)
  expect(doc.getText('t:4').toString()).toBe('x')
})

it('throws what Yjs throws', () => {
  expect(() => applyUpdate(new Y.Doc(), Uint8Array.of(1, 2, 3), MAX_UPDATE_MS)).toThrow(Error)
})
