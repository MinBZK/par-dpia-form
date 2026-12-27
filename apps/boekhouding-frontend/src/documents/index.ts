import { useAuth } from '../composables/useAuth'
import { getConfig } from '../config'
import { PENDING_STORAGE_PREFIX } from '../storageKeys'
import type { DocPersistence, DocumentOptions as Options, NoDocument } from './docPersistence'

export type { DocPersistence, NoDocument }
export type DocumentOptions = Omit<Options, 'userId'>

export type OpenedForm =
  | { persistence: DocPersistence }
  /** The form saves the ordinary way. `left` still has what this tab did not get stored in the document. */
  | { persistence: null; reason: NoDocument; left: Pick<DocPersistence, 'unsentWork' | 'discard'> }

/**
 * Open the document of an assessment, for somebody who may write in it. Null
 * when typing together is off, or when the ordinary save still has answers in
 * this tab to put back. The module behind it only loads when there is a use for it.
 */
export async function openDocument(options: DocumentOptions): Promise<OpenedForm | null> {
  const user = useAuth().user.value
  if (!getConfig().liveTyping || !user) return null
  if (sessionStorage.getItem(PENDING_STORAGE_PREFIX + options.assessmentId) !== null) return null
  let module: typeof import('./docPersistence')
  try {
    module = await import('./docPersistence')
  } catch (error) {
    // The ordinary save does not need it.
    console.error('Failed to load what typing together needs:', error)
    return null
  }
  const persistence = module.createDocPersistence({ ...options, userId: user.id })
  const reason = await persistence.open()
  if (reason === null) return { persistence }
  persistence.close()
  return { persistence: null, reason, left: persistence }
}
