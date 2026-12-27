import type * as Y from 'yjs'
import type { Stretch } from './entries.js'
import { answerText, rootsOf } from './layout.js'
import type { TextChange } from './types.js'
import { changeText, dropAnswer } from './write.js'

/**
 * Take out of a text what these client ids wrote, and give it back. What is in
 * `mixed` stays. An answer that holds nothing else goes as a whole.
 */
export function takeTyped(doc: Y.Doc, address: string, ids: ReadonlySet<number>, mixed: readonly Stretch[]): string {
  const text = answerText(doc, address)
  const changes: TextChange[] = []
  let typed = ''
  let at = 0
  for (let item = text._start; item !== null; item = item.right) {
    if (item.deleted) continue
    const { client, clock } = item.id
    const others = mixed.filter((stretch) => stretch.client === client)
    for (const [offset, character] of ids.has(client) ? item.content.getContent().entries() : []) {
      if (others.some(({ from, to }) => from <= clock + offset && clock + offset < to)) continue
      typed += character
      const from = at + offset
      const last = changes[changes.length - 1]
      if (last?.to === from) last.to++
      else changes.push({ from, to: from + 1, insert: '' })
    }
    at += item.length
  }
  if (typed === '') return ''
  changeText(text, changes)
  if (text.length === 0) dropAnswer(doc, address)
  return typed
}

/**
 * Whether what these client ids wrote in an answer is in a document that goes
 * as far as `reached`. `unsure` when that holds for a part, or nothing of it is known.
 */
export function howStored(
  doc: Y.Doc,
  address: string,
  ids: ReadonlySet<number>,
  reached: (client: number) => number,
): 'all' | 'none' | 'unsure' {
  const written: boolean[] = []
  const look = ({ id, length }: Y.Item): void => {
    if (ids.has(id.client)) written.push(id.clock + length <= reached(id.client))
  }
  for (let item = answerText(doc, address)._start; item !== null; item = item.right) look(item)
  for (let item: Y.Item | null | undefined = rootsOf(doc).answers._map.get(address); item; item = item.left) look(item)
  if (written.length === 0) return 'unsure'
  if (written.every(Boolean)) return 'all'
  return written.some(Boolean) ? 'unsure' : 'none'
}
