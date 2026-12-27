import * as Y from 'yjs'
import { heldAt, isInRow, rowContent, sameHeld } from './entries.js'
import type { Held, KeptEntry } from './entries.js'
import { answerText, parseEntry, rootsOf } from './layout.js'
import type { DocChanges } from './types.js'

/**
 * What one transaction of this person changed. For a text only that it
 * changed: what is unsent of it follows from the two replicas.
 */
export type Touch = Exclude<KeptEntry, { kind: 'left' }> | { kind: 'text'; address: string; since: number }

/** A text and a value at one address are the same answer. */
export const touchKey = ({ kind, address }: { kind: string; address: string }): string =>
  `${kind === 'text' ? 'answer' : kind}#${address}`

export const isAnswer = ({ kind }: { kind: string }): boolean => kind === 'answer' || kind === 'text'

/** The text that a transaction deleted. Yjs lets go of it right after `afterTransaction`. */
function deletedText({ doc, deleteSet }: Y.Transaction, address: string): string {
  let text = ''
  for (let item = answerText(doc, address)._start; item !== null; item = item.right) {
    if (Y.isDeleted(deleteSet, item.id)) text += item.content.getContent().join('')
  }
  return text
}

/**
 * Rows first: a change to an answer in a removed row is part of the removal.
 * `unsent` is what this person changed before. Call it during `afterTransaction`.
 */
export function touchesOf(
  transaction: Y.Transaction,
  changes: DocChanges,
  acked: Y.Doc,
  since: number,
  unsent: Iterable<Touch>,
): Touch[] {
  const { doc } = transaction
  const { answers, instances, completed } = rootsOf(doc)
  const touches: Touch[] = []
  const removed: string[] = []
  for (const address of changes.instances) {
    const mine = instances.has(address)
    if (!mine) removed.push(address)
    const lost: Record<string, Held> = {}
    for (const touch of mine ? [] : unsent) {
      if ((touch.kind !== 'text' && touch.kind !== 'answer') || !isInRow(touch.address, address)) continue
      const held: Held =
        touch.kind === 'answer' ? touch.mine : { kind: 'text', value: deletedText(transaction, touch.address) }
      if (!sameHeld(held, null)) lost[touch.address] = held
    }
    const base = rowContent(acked, address)
    touches.push({ kind: 'row', address, since, base, mine, ...(Object.keys(lost).length > 0 && { lost }) })
  }
  const event = transaction.changedParentTypes.get(answers as Y.AbstractType<any>)?.[0]
  for (const address of changes.answers) {
    if (removed.some((row) => isInRow(address, row))) continue
    const mine = heldAt(doc, address)
    if (mine?.kind === 'text') {
      touches.push({ kind: 'text', address, since })
      continue
    }
    const old = event?.changes.keys.get(address)
    const entry = parseEntry(address, old?.oldValue)
    let base: Held = null
    // A text is not in the entry, and what the person saw of it is what was acknowledged.
    if (old === undefined || entry?.kind === 'text') base = heldAt(acked, address)
    else if (entry !== null) base = entry
    touches.push({ kind: 'answer', address, since, base, mine })
  }
  for (const address of changes.completed) {
    touches.push({ kind: 'completed', address, since, mine: completed.has(address) })
  }
  return touches
}
