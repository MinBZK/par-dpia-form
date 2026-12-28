import * as Y from 'yjs'
import { parseInstanceAddress } from './address.js'
import type { Row } from './address.js'
import { diffTextAt } from './diff.js'
import { hasRow, heldAt, partsOf, sameHeld, sameRow, standingAt, textIn, writeHeld } from './entries.js'
import type { KeptEntry, RowContent, Standing, Stretch } from './entries.js'
import { answerText } from './layout.js'
import type { Refusal } from './protocol.js'
import { rebaseText } from './rebase.js'
import { touchKey } from './touches.js'
import type { TextChange } from './types.js'
import type { TextDelta } from './view.js'
import { addInstance, editText, removeInstance, setCompleted } from './write.js'

/** Unsent work that did not get into the document. */
export interface LeftOut {
  entry: KeptEntry
  /**
   * A refusal of the server, or `changed`: somebody else changed the same
   * thing, or `gone`: the row or the answer is no longer there, or `not-kept`:
   * the storage had no room for it, and only the address is left, or `hidden`:
   * an answer of somebody else hides the question. Only the host gives that one.
   */
  reason: Refusal | 'changed' | 'gone' | 'not-kept' | 'hidden'
  /** The question with the answer that hides this one, when the host named it. */
  by?: string
  /**
   * What stood there instead at that moment, as far as the client knew. It is
   * missing when it was too large to keep.
   */
  stored?: Standing
}

/** The same on the list the client keeps, until the host dismisses it. */
export interface Unplaced extends LeftOut {
  id: number
}

/** Entries as they go on the list, with what stands in `doc`. */
export function leftOut(doc: Y.Doc, entries: readonly KeptEntry[], reason: LeftOut['reason']): LeftOut[] {
  return entries
    .flatMap((entry) => partsOf(entry, doc))
    .map((entry) => ({ entry, reason: entry.kind === 'left' ? 'not-kept' : reason, stored: standingAt(doc, entry) }))
}

export interface PutBack {
  /**
   * Answers for the person to check: they were written, or the person had taken
   * something back that is there now, whoever wrote it.
   */
  check: string[]
  unplaced: LeftOut[]
  /** What was written in texts and can hold words that others had written there. */
  mixed: Stretch[]
}

const isText = (entry: KeptEntry): boolean => entry.kind === 'answer' && entry.mine?.kind === 'text'

/**
 * Put unsent work back over a document that did not come from the one it was
 * made in. Every entry ends in the document or in the list of what has no
 * place, unless the document already holds it or a later entry for the same
 * answer replaces it. What somebody else changed stays as it is. Only two texts
 * are put together.
 *
 * `typed` says of texts what exactly was changed in them, where that is known.
 * A comparison takes whole words, which stand there twice when somebody else
 * puts back the same text at that moment. `isMixed` says of which texts the
 * work can hold words of others already.
 */
export function putBack(
  doc: Y.Doc,
  entries: readonly KeptEntry[],
  typed: ReadonlyMap<KeptEntry, TextDelta> = new Map(),
  isMixed: (entry: KeptEntry) => boolean = () => false,
): PutBack {
  const check = new Set<string>()
  const mixed: Stretch[] = []
  /** `work` tells whether it took out words that stood there. They can stand in what it wrote as well. */
  const write = (entry: KeptEntry, work: () => boolean): void => {
    const { address } = entry
    const { clientID: client } = doc
    const from = Y.getState(doc.store, client)
    const hasReplaced = work()
    const to = Y.getState(doc.store, client)
    if ((hasReplaced || isMixed(entry)) && to > from) mixed.push({ address, client, from, to })
    check.add(address)
  }
  let unplaced: LeftOut[] = []
  const leaveOut = (entry: KeptEntry, reason: LeftOut['reason']): void => {
    unplaced.push(...leftOut(doc, [entry], reason))
  }

  const putAnswer = (entry: KeptEntry & { kind: 'answer' }): void => {
    const { address, base, mine } = entry
    const theirs = heldAt(doc, address)
    if (sameHeld(mine, theirs)) return
    if (base !== undefined && sameHeld(mine, base)) {
      if (theirs !== null) check.add(address)
      return
    }
    // Someone removed the answer: its row is gone, or its question is hidden.
    const isGone = theirs === null && (base === undefined || !sameHeld(base, null))
    if (!hasRow(doc, address) || isGone) {
      leaveOut(entry, 'gone')
      return
    }
    if (base !== undefined && sameHeld(theirs, base)) {
      const delta = typed.get(entry)
      write(entry, () => {
        if (delta === undefined || theirs?.kind !== 'text') return writeHeld(doc, address, mine)
        answerText(doc, address).applyDelta([...delta])
        return false
      })
      return
    }
    const from = base === undefined || mine?.kind !== 'text' ? null : textIn(base)
    const to = textIn(theirs)
    if (from === null || to === null || mine?.kind !== 'text') {
      leaveOut(entry, 'changed')
      if (mine === null) check.add(address)
      return
    }
    const merged = rebaseText(from, mine.value, to)
    const changes = diffTextAt(to, merged)
    const takesOut = (change: TextChange): boolean => change.to > change.from
    // Someone else can have written anew what this person took out. And a word that
    // this person replaced comes back whole when it is gone, whoever wrote a part of it.
    write(entry, () => {
      editText(doc, address, changes)
      return changes.some(takesOut) || diffTextAt(from, mine.value).some(takesOut)
    })
  }

  const putRow = (entry: KeptEntry & { kind: 'row' }): void => {
    const { group, index } = parseInstanceAddress(entry.address) as Row
    const theirs = standingAt(doc, entry) as RowContent | null
    if (entry.mine) addInstance(doc, group, index)
    else if (theirs === null) return
    else if (entry.base !== undefined && sameRow(theirs, entry.base)) removeInstance(doc, group, index)
    else leaveOut(entry, 'changed')
  }

  for (const entry of entries) {
    // A later choice takes the place of an earlier one. A text has to stay in sight.
    const isReplaced = (earlier: KeptEntry): boolean => touchKey(earlier) === touchKey(entry) && !isText(earlier)
    unplaced = unplaced.filter((item) => item.reason !== 'changed' || !isReplaced(item.entry))
    if (entry.kind === 'answer') putAnswer(entry)
    else if (entry.kind === 'row') putRow(entry)
    else if (entry.kind === 'completed') setCompleted(doc, entry.address, entry.mine)
    else leaveOut(entry, 'not-kept')
  }
  return { check: [...check], unplaced, mixed }
}
