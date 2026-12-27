import type { KeptStorage } from '@overheid-assessment/sync'
import { DOCUMENT_STORAGE_PREFIX } from '../storageKeys'

/**
 * Where a tab keeps the work of one person in one assessment that is not
 * stored on the server. The name goes in front, for the pages that do not load
 * the assessment.
 */
export function createStorage(userId: string, assessment: { id: string; name: string }): KeptStorage {
  const key = `${DOCUMENT_STORAGE_PREFIX}${userId}:${assessment.id}`
  return {
    read() {
      const held = sessionStorage.getItem(key)
      return held === null ? null : held.slice(held.indexOf('\n') + 1)
    },
    write: (text) => sessionStorage.setItem(key, `${assessment.name.replace(/\s+/g, ' ')}\n${text}`),
    clear: () => sessionStorage.removeItem(key),
  }
}

/** The name of the assessment in what `write` stored. */
export const nameIn = (held: string): string => held.slice(0, held.indexOf('\n'))
