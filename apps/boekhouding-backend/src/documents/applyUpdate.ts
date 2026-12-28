import { createContext, Script } from 'node:vm'
import * as Y from 'yjs'

// For one update of a browser.
export const MAX_UPDATE_MS = 1_000

// For a stored document.
export const MAX_DOCUMENT_MS = 5_000

// Node only stops code that a script of node:vm runs.
const context = createContext({})
const script = new Script('work()')

/** Y.applyUpdate, which throws when it takes longer than this. The document is of no use then. */
export function applyUpdate(doc: Y.Doc, update: Uint8Array, milliseconds: number): void {
  context.work = () => { Y.applyUpdate(doc, update) }
  try {
    script.runInContext(context, { timeout: milliseconds })
  } finally {
    context.work = undefined
  }
}
