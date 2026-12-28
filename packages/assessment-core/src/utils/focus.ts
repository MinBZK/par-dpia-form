type RenderedElement = HTMLElement & { updateComplete?: Promise<unknown> }

/**
 * Focus an element that may have just been rendered. A design-system component
 * hands focus to the control in its shadow root, which only exists once it has
 * rendered: until then focus() lands nowhere, without an error.
 */
export async function focusWhenReady(el: RenderedElement | null | undefined, options?: FocusOptions): Promise<void> {
  if (!el) return
  await el.updateComplete
  el.focus(options)
}
