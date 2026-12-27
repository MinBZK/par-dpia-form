import { shallowReadonly, shallowRef } from 'vue'
import type { KeptStorage } from '@overheid-assessment/sync'
import { useAuth } from '../composables/useAuth'
import { DOCUMENT_STORAGE_PREFIX } from '../storageKeys'
import { registerForm } from './inUse'
import { assessmentIn } from './storage'

/** An assessment that is not open, and of which this tab holds work that the server does not have. */
export interface KeptWork {
  assessmentId: string
  assessmentName: string
  /** Its form has just closed, and the last request can still store it. */
  isSending: boolean
}

let owner: string | undefined
const works = shallowRef<readonly KeptWork[]>([])
/** The assessments with a form, which tells about its own work. */
const inForm = new Set<string>()
const sending = new Set<string>()
/** After logging out the storage is cleared. */
let isOver = false
let stopCounting: (() => void) | undefined

function find(): KeptWork[] {
  if (isOver || owner === undefined) return []
  const prefix = `${DOCUMENT_STORAGE_PREFIX}${owner}:`
  try {
    return Object.entries<string>(sessionStorage).filter(([key]) => key.startsWith(prefix))
      .map(([key, held]) => ({ assessmentId: key.slice(prefix.length), assessmentName: assessmentIn(held).name }))
      .filter(({ assessmentId }) => !inForm.has(assessmentId))
      .map((work) => ({ ...work, isSending: sending.has(work.assessmentId) }))
  } catch {
    // Without a storage nothing was kept.
    return []
  }
}

/** Looks again in the storage. */
export const lookForKeptWork = (): void => { works.value = find() }

/** The work of this person in this tab that waits for its assessment to be opened again. */
export function useKeptWork() {
  const userId = useAuth().user.value?.id
  if (userId !== owner) {
    owner = userId
    stopCounting?.()
    stopCounting = registerForm({
      isSaved: () => works.value.length === 0,
      close() {
        isOver = true
        lookForKeptWork()
      },
    })
    lookForKeptWork()
  }
  return { works: shallowReadonly(works) }
}

/**
 * A form tells about the work in this assessment from here on. Gives back what
 * to call when it closes, with whether its last requests store all of it.
 */
export function holdKeptWork(assessmentId: string, storage: KeptStorage) {
  inForm.add(assessmentId)
  lookForKeptWork()
  const read = () => { try { return storage.read() } catch { return null } }
  return async (isStored: Promise<boolean>): Promise<void> => {
    const kept = read()
    inForm.delete(assessmentId)
    sending.add(assessmentId)
    lookForKeptWork()
    // The next form of this assessment can have put its own work there.
    if (await isStored && kept !== null && read() === kept) storage.clear()
    sending.delete(assessmentId)
    lookForKeptWork()
  }
}
