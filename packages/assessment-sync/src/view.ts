import { applyChanges, diffTextAt } from './diff.js'
import { toWellFormed } from './json.js'
import type { TextChange } from './types.js'

// What nldd-text-editor does with a text it is given: it takes out U+2060,
// which it uses itself to mark the edges of an annotation, and CodeMirror
// turns every line break into \n. In that order, so \r and \n with only
// U+2060 in between are one line break.
const FOLDED = /\r\u2060*\n|[\r\u2060]/g

/** The text as the editor shows it. */
export function viewOf(raw: string): string {
  return raw.replace(FOLDED, (found) => (found === '\u2060' ? '' : '\n'))
}

export interface TextView {
  text: string
  /** The stretch of the raw text behind a stretch of the view. */
  toRaw(from: number, to: number): { from: number; to: number }
  /** The position in the view of a position in the raw text. Within a line break of two characters: after it. */
  toView(at: number): number
}

/** A raw text as the editor shows it, with the way back to the raw positions. */
export function textView(raw: string): TextView {
  const text = viewOf(raw)
  // starts[i] and ends[i]: where the raw text of character i of the view begins and ends.
  const starts: number[] = []
  const ends: number[] = []
  if (text !== raw) {
    let at = 0
    const keepUpTo = (end: number): void => {
      while (at < end) {
        starts.push(at)
        ends.push(++at)
      }
    }
    for (const found of raw.matchAll(FOLDED)) {
      keepUpTo(found.index)
      at += found[0].length
      if (found[0] !== '\u2060') {
        starts.push(found.index)
        ends.push(at)
      }
    }
    keepUpTo(raw.length)
  }
  const startOf = (index: number): number => starts[index] ?? index
  const endOf = (index: number): number => (index < 0 ? 0 : (ends[index] ?? index + 1))
  return {
    text,
    // An empty stretch lies right behind the character before it.
    toRaw: (from, to) => ({ from: from === to ? endOf(from - 1) : startOf(from), to: endOf(to - 1) }),
    toView: (at) => {
      if (text === raw) return at
      let low = 0
      let high = text.length
      while (low < high) {
        const middle = (low + high) >> 1
        if ((starts[middle] as number) < at) low = middle + 1
        else high = middle
      }
      return low
    },
  }
}

/**
 * What an edit in the editor changes in the raw text: `value` is the whole text
 * the editor reports after the edit, `caret` where its caret is. The view of
 * the changed text is `value`, and what the edit did not touch stays as it was
 * stored. The exception is an edit that brings a \n right behind a \r, which
 * would make one line break of two: then the text is stored as the editor shows it.
 */
export function changesFromEditor(raw: string, value: string, caret: number): TextChange[] {
  const view = textView(raw)
  const next = viewOf(toWellFormed(value))
  const changes = diffTextAt(view.text, next, caret).map((change) => ({
    ...view.toRaw(change.from, change.to),
    insert: change.insert,
  }))
  return viewOf(applyChanges(raw, changes)) === next ? changes : diffTextAt(raw, next, caret)
}

/** The changes of a Y.Text event, `event.delta`. */
export type TextDelta = readonly { insert?: unknown; delete?: number; retain?: number }[]

/**
 * What a change to the raw text changes in the editor, in the shape
 * `applyChanges` of nldd-text-editor takes. `delta` is what the Y.Text event
 * says about the way from `before` to `after`. Where that does not hold for the
 * view (a \n that landed behind a \r), the two views are compared.
 */
export function changesForEditor(before: string, after: string, delta: TextDelta): TextChange[] {
  const view = textView(before)
  const next = viewOf(after)
  const changes: TextChange[] = []
  let at = 0
  let open: TextChange | null = null
  for (const part of delta) {
    if (part.retain !== undefined) {
      at += part.retain
      open = null
      continue
    }
    if (open === null) {
      const from = view.toView(at)
      open = { from, to: from, insert: '' }
      changes.push(open)
    }
    if (part.delete !== undefined) open.to = view.toView((at += part.delete))
    else if (typeof part.insert === 'string') open.insert += viewOf(part.insert)
  }
  const kept = changes.filter((change) => change.from !== change.to || change.insert !== '')
  return applyChanges(view.text, kept) === next ? kept : diffTextAt(view.text, next)
}
