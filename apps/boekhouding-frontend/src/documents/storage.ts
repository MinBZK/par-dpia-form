import type { KeptStorage } from '@overheid-assessment/sync'
import { DOCUMENT_STORAGE_PREFIX } from '../storageKeys'

/** Where a tab keeps the work of one person in one assessment that is not stored on the server. */
export function createStorage(userId: string, assessmentId: string): KeptStorage {
  const key = `${DOCUMENT_STORAGE_PREFIX}${userId}:${assessmentId}`
  return {
    read: () => sessionStorage.getItem(key),
    write: (text) => sessionStorage.setItem(key, text),
    clear: () => sessionStorage.removeItem(key),
  }
}
