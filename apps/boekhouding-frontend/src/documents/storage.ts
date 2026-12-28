import type { KeptStorage } from '@overheid-assessment/sync'
import type { FormType } from '@overheid-assessment/core'
import { DOCUMENT_STORAGE_PREFIX } from '../storageKeys'

/**
 * Where a tab keeps the work of one person in one assessment that is not
 * stored on the server. The form and the name go in front, for the pages that
 * do not load the assessment or that the server does not give it to.
 */
export function createStorage(userId: string, assessment: { id: string; name: string; form: FormType }): KeptStorage {
  const key = `${DOCUMENT_STORAGE_PREFIX}${userId}:${assessment.id}`
  return {
    read() {
      const held = sessionStorage.getItem(key)
      return held === null ? null : held.slice(held.indexOf('\n') + 1)
    },
    write: (text) => sessionStorage.setItem(key, `${assessment.form} ${assessment.name.replace(/\s+/g, ' ')}\n${text}`),
    clear: () => sessionStorage.removeItem(key),
  }
}

/** The assessment that is in front in what `write` stored. */
export function assessmentIn(held: string): { form: FormType; name: string } {
  const front = held.slice(0, held.indexOf('\n'))
  const formEnd = front.indexOf(' ')
  return { form: front.slice(0, formEnd) as FormType, name: front.slice(formEnd + 1) }
}
