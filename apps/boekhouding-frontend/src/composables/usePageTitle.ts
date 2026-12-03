import { toValue, watchEffect, type MaybeRefOrGetter } from 'vue'

const SITE_NAME = 'Invulhulpen'

// Page name first: a tab strip and a screen reader's window list cut off the end.
export function setPageTitle(pageName?: string | null): void {
  document.title = pageName ? `${pageName} – ${SITE_NAME}` : SITE_NAME
}

// For a view whose name is only known once its data has loaded. The route's own
// title stays until the source has a value.
export function usePageTitle(pageName: MaybeRefOrGetter<string | null | undefined>): void {
  watchEffect(() => {
    const name = toValue(pageName)
    if (name) setPageTitle(name)
  })
}
