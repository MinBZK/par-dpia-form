let isOnPurpose = false

/** Somebody chose to leave and knows what that costs, so nothing asks again. */
export function leaveOnPurpose(): void {
  isOnPurpose = true
}

/** Let the browser ask before it closes the page, while `isNeeded` says so. Gives back what stops that. */
export function holdPage(isNeeded: () => boolean): () => void {
  const ask = (event: BeforeUnloadEvent) => {
    if (isOnPurpose || !isNeeded()) return
    event.preventDefault()
    // Some browsers still only honour the legacy returnValue.
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', ask)
  return () => window.removeEventListener('beforeunload', ask)
}
