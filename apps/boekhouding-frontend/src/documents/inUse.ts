/** An open form that keeps answers in the storage of this tab. */
export interface KeptForm {
  /** Whether the server has everything this person did in it. */
  isSaved(): boolean
  /** Sends what is not stored once more, and keeps its hands off the storage from then on. */
  close(): void
}

const inUse = new Set<KeptForm>()

/** Gives back what to call when the form is over. */
export function registerForm(form: KeptForm): () => void {
  inUse.add(form)
  return () => { inUse.delete(form) }
}

/** Whether somebody who logs out now leaves answers behind that the server does not have. */
export const hasUnsavedForm = (): boolean => [...inUse].some((form) => !form.isSaved())

/** Give what somebody did just now the time to get stored. Says whether all of it is. */
export async function becomesSaved(limitMs = 2000): Promise<boolean> {
  for (const end = Date.now() + limitMs; hasUnsavedForm() && Date.now() < end;) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return !hasUnsavedForm()
}

/** Before the storage is cleared: whoever still uses it would write in it again. */
export function closeForms(): void {
  for (const form of [...inUse]) form.close()
}
