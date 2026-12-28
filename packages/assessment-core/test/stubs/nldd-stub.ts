// Stand-in for every @nldd/design-system import in unit tests: the Lit custom
// elements stay unregistered in jsdom, so nldd-* tags render as inert host
// elements and tests assert on attributes, slots and CustomEvents.

interface StubNotificationOptions {
  text: string
  supportingText?: string
  variant?: string
  duration?: number
  actions?: { text: string; onClick?: () => void }[]
}

// NLDDNotification.show() as the real one does it, minus the rendering: an
// nldd-notification in the body carrying the options as attributes, removed on
// a dismiss event, an action click or the handle.
export const NLDDNotification = {
  show(options: StubNotificationOptions) {
    const element = document.createElement('nldd-notification')
    const dismiss = () => element.remove()
    element.setAttribute('text', options.text)
    if (options.supportingText !== undefined) element.setAttribute('supporting-text', options.supportingText)
    if (options.variant !== undefined) element.setAttribute('variant', options.variant)
    if (options.duration !== undefined) element.setAttribute('duration', String(options.duration))
    for (const action of options.actions ?? []) {
      const button = document.createElement('nldd-button')
      button.slot = 'actions'
      button.setAttribute('text', action.text)
      button.addEventListener('click', () => {
        action.onClick?.()
        dismiss()
      })
      element.append(button)
    }
    element.addEventListener('dismiss', dismiss)
    document.body.append(element)
    return { element, dismiss, update: () => {} }
  },
}
