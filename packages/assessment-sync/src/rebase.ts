import * as Y from 'yjs'
import { diffTextAt } from './diff.js'
import { toWellFormed } from './json.js'
import { changeText } from './write.js'

/**
 * Put `mine` back over `theirs`, two texts that both came from `base`, when the
 * document that could merge them is gone. Every word either side added is in
 * the result, whole, and a word of `base` is missing only when a side removed
 * it. Where both added something at one place, `theirs` comes first.
 *
 * What both sides hold as new stands there twice, unless the two are equal. So
 * does a word of `base` between two words that both sides replaced.
 */
export function rebaseText(base: string, mine: string, theirs: string): string {
  if (mine === theirs) return toWellFormed(mine)
  const origin = new Y.Doc()
  origin.clientID = 1
  origin.getText().insert(0, toWellFormed(base))
  const start = Y.encodeStateAsUpdate(origin)
  const reach = (clientID: number, side: string): Y.Doc => {
    const doc = new Y.Doc()
    doc.clientID = clientID
    Y.applyUpdate(doc, start)
    const text = doc.getText()
    const next = toWellFormed(side)
    doc.transact(() => {
      changeText(text, diffTextAt(text.toString(), next))
    })
    return doc
  }
  const merged = reach(2, theirs)
  Y.applyUpdate(merged, Y.encodeStateAsUpdate(reach(3, mine)))
  return merged.getText().toString()
}
