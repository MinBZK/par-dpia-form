import { onBeforeUnmount } from 'vue'
import {
  NLDDNotification,
  type NotificationHandle,
  type NotificationOptions,
} from '@nldd/design-system/notification'

/**
 * One notification at a time for the calling component, raised from code.
 *
 * An nldd-notification moves itself to a shared area outside the component, so
 * one rendered by Vue is no longer where Vue left it: once that area emptied
 * and went away, the next notification landed in the detached area and never
 * showed. NLDDNotification.show() owns the element instead.
 *
 * `onDismiss` runs when the notification leaves on its own: its close button,
 * Escape, or its clock. Not when `show()` replaces it or `dismiss()` is called.
 *
 * An action takes the notification away, as show() does it. `keepOpen` leaves
 * it up instead, for a failure that stays until its state clears: a retry that
 * fails again changes nothing the caller could react to.
 */
export function useNotification(onDismiss?: () => void) {
  let handle: NotificationHandle | null = null

  const dismiss = () => {
    handle?.dismiss()
    handle = null
  }

  const show = ({ keepOpen = false, ...options }: NotificationOptions & { keepOpen?: boolean }) => {
    dismiss()
    const current = NLDDNotification.show(keepOpen ? { ...options, actions: undefined } : options)
    if (keepOpen) {
      for (const action of options.actions ?? []) {
        const button = document.createElement('nldd-button')
        button.slot = 'actions'
        button.setAttribute('size', 'sm')
        button.setAttribute('text', action.text)
        button.addEventListener('click', () => action.onClick?.())
        current.element.append(button)
      }
    }
    current.element.addEventListener('dismiss', () => {
      if (handle !== current) return
      handle = null
      onDismiss?.()
    })
    handle = current
  }

  onBeforeUnmount(dismiss)

  return { show, dismiss }
}
