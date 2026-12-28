let isOnPurpose = false

/** Somebody chose to leave and knows what that costs, so nothing asks again. */
export function leaveOnPurpose(): void {
  isOnPurpose = true
}

/** Load the page again. What is not stored is in the storage of the tab by then, or `isKept` is false and the browser asks. */
export function reloadPage(isKept: boolean): void {
  if (isKept) leaveOnPurpose()
  window.location.reload()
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
