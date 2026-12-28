import type { HostWrites } from '@overheid-assessment/core'
import { diffText, type TextChange } from '@overheid-assessment/sync'
import type { FormSync } from './formSync'

type Editor = Parameters<NonNullable<HostWrites['bindText']>>[0]

/** By then the editor has read the end of a composition from the page. */
export const COMPOSITION_SETTLES_MS = 100

/** Where a place in a text is after these changes. What was put in at that very place comes after it. */
const placeAfter = (changes: TextChange[], at: number): number => {
  const before = changes.filter(({ from }) => from < at)
  return before.reduce((place, { from, to, insert }) => place + insert.length - (Math.min(to, at) - from), at)
}

/** What somebody made of the text `before`, made of the text that `before` became meanwhile. */
export function carryOver(before: string, after: string, now: string): string {
  const meanwhile = diffText(before, now)
  return diffText(before, after).reduceRight((text, { from, to, insert }) =>
    text.slice(0, placeAfter(meanwhile, from)) + insert + text.slice(placeAfter(meanwhile, to)), now)
}

/** Keeps an editor equal to a text in the document, until the function it returns is called. */
export function bindEditor(editor: Editor, instanceId: string, formSync: FormSync): () => void {
  /**
   * What the editor shows while somebody puts a letter or a word together, such
   * as an accent before its letter. The browser loses track of that when the
   * line changes, so what others do shows after it.
   */
  let held: string | undefined
  let settling: ReturnType<typeof setTimeout> | undefined

  const binding = formSync.bindText(instanceId, (changes) => {
    if (held !== undefined) return
    if (editor.hasUpdated) editor.applyChanges(changes)
    else editor.value = binding.text
  })

  const catchUp = () => editor.applyChanges(diffText(editor.value, binding.text))

  const listeners: Record<string, (event: Event) => void> = {
    input(event) {
      // The input event of the browser itself bubbles up as well, without a value.
      const value = (event as CustomEvent<{ value?: string }>).detail?.value
      if (value === undefined) return
      const caret = editor.getSelection().end
      if (held === undefined) {
        binding.type(value, caret)
        return
      }
      const text = carryOver(held, value, binding.text)
      binding.type(text, placeAfter(diffText(value, text), caret))
      held = value
    },
    compositionstart() {
      clearTimeout(settling)
      held ??= editor.value
    },
    compositionend() {
      settling = setTimeout(() => {
        held = undefined
        catchUp()
      }, COMPOSITION_SETTLES_MS)
    },
  }

  if (editor.hasUpdated) {
    // It comes from another question, and its undo history is about that one.
    catchUp()
    editor.clearHistory()
  } else {
    editor.value = binding.text
  }
  for (const [type, listener] of Object.entries(listeners)) editor.addEventListener(type, listener)
  return () => {
    clearTimeout(settling)
    for (const [type, listener] of Object.entries(listeners)) editor.removeEventListener(type, listener)
    binding.release()
  }
}
