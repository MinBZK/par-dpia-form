import { useAuth } from '../composables/useAuth'
import { getConfig } from '../config'
import { DOCUMENT_STORAGE_PREFIX, PENDING_STORAGE_PREFIX } from '../storageKeys'
import type { DocPersistence, DocumentOptions as Options, NoDocument } from './docPersistence'
import { assessmentIn } from './storage'

export type { DocPersistence, NoDocument }
export type DocumentOptions = Omit<Options, 'userId'>

export type OpenedForm =
  | { persistence: DocPersistence }
  /**
   * The form saves the ordinary way. `reason` is null when typing together is
   * not for this form. `handOver` gives that save what this tab did not get
   * stored in the document, once the form has its answers.
   */
  | { persistence: null; reason: NoDocument | null; handOver: () => void }

/**
 * Open the document of an assessment. Null when typing together is off or not
 * for this person, or when the ordinary save still has answers in this tab to
 * put back. The module behind it only loads when there is a use for it.
 */
export async function openDocument(options: DocumentOptions): Promise<OpenedForm | null> {
  const user = useAuth().user.value
  if (!user || sessionStorage.getItem(PENDING_STORAGE_PREFIX + options.assessmentId) !== null) return null
  const isForThisForm = getConfig().liveTyping && options.mayWrite()
  // An earlier page of this tab can have left answers behind.
  if (!isForThisForm && sessionStorage.getItem(`${DOCUMENT_STORAGE_PREFIX}${user.id}:${options.assessmentId}`) === null) return null
  let module: typeof import('./docPersistence')
  try {
    module = await import('./docPersistence')
  } catch (error) {
    // The ordinary save does not need it.
    console.error('Failed to load what typing together needs:', error)
    return null
  }
  const persistence = module.createDocPersistence({ ...options, userId: user.id })
  const reason = isForThisForm ? await persistence.open() : null
  if (isForThisForm && reason === null) return { persistence }
  persistence.close()
  return { persistence: null, reason, handOver: persistence.handOver }
}

/**
 * The server refuses the assessment itself. Nothing can store what an earlier
 * page of this tab kept of it, so that goes on the list. `prepare` gets
 * the questions of the forms when there is something, and says whether to go on.
 * Says whether there was something.
 */
export async function leaveKeptWork(
  options: Omit<DocumentOptions, 'form' | 'loaded' | 'mayWrite'>,
  refused: 'forbidden' | 'deleted',
  prepare: () => Promise<boolean>,
): Promise<boolean> {
  const userId = useAuth().user.value?.id
  const held = sessionStorage.getItem(`${DOCUMENT_STORAGE_PREFIX}${userId}:${options.assessmentId}`)
  if (userId === undefined || held === null) return false
  const { leaveKept } = await import('./docPersistence')
  if (!await prepare()) return false
  const { form, name } = assessmentIn(held)
  leaveKept({ ...options, userId, form, loaded: { name } }, refused)
  return true
}
