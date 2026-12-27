import * as Y from 'yjs'
import { isInRow } from './entries.js'
import type { KeptEntry } from './entries.js'
import { isAnswer, touchKey } from './touches.js'
import type { Touch } from './touches.js'

export interface Item {
  update: Uint8Array
  /** Whose structs the update holds. Null when it only deletes. */
  client: number | null
  /** The clock of that client from which on all of it is stored. Null when no clock says so, as for a deletion. */
  end: number | null
  since: number
  touches: ReadonlyMap<string, Touch>
}

/** What one request takes, unless a single item is larger. */
const MAX_REQUEST_BYTES = 1024 * 1024

/** Two changes to one address as one: from what stood there before the first to what the last one made of it. */
function follow(earlier: Touch, later: Touch): Touch {
  if (earlier.kind === 'text') return later
  if (later.kind === 'text' || later.kind === 'completed') return { ...later, since: earlier.since }
  const { base: _, ...rest } = later
  return { ...rest, ...('base' in earlier && { base: earlier.base }), since: earlier.since } as Touch
}

function fold(items: readonly Item[]): Map<string, Touch> {
  const touched = new Map<string, Touch>()
  for (const item of items) {
    for (const [key, touch] of item.touches) {
      if (touch.kind === 'row' && !touch.mine) {
        for (const [other, held] of touched) {
          if (isAnswer(held) && isInRow(held.address, touch.address)) touched.delete(other)
        }
      }
      const earlier = touched.get(key)
      touched.set(key, earlier === undefined ? touch : follow(earlier, touch))
    }
  }
  return touched
}

function merge(items: readonly Item[]): Item {
  return {
    update: Y.mergeUpdates(items.map((item) => item.update)),
    client: items.find((item) => item.client !== null)?.client ?? null,
    // A deletion at the end can be younger than the request that stored what is before it.
    end: items[items.length - 1]?.end ?? null,
    since: (items[0] as Item).since,
    touches: fold(items),
  }
}

/** The updates of a replica that the server has not acknowledged, oldest first. */
export class Unsent {
  items: Item[] = []

  /**
   * Cut into what one request takes: updates of one client id, because the
   * server refuses more, and a bounded number of bytes.
   */
  portions(from = 0): Item[][] {
    const portions: Item[][] = []
    let client: number | null = null
    let size = 0
    for (const item of this.items.slice(from)) {
      const last = portions[portions.length - 1]
      const isOther = client !== null && item.client !== null && item.client !== client
      size += item.update.length
      if (last !== undefined && !isOther && size <= MAX_REQUEST_BYTES) {
        last.push(item)
      } else {
        portions.push([item])
        size = item.update.length
        client = null
      }
      client ??= item.client
    }
    return portions
  }

  /** The updates to send, one for each portion. */
  updates(): Uint8Array[] {
    return this.portions().map((portion) => merge(portion).update)
  }

  /** Make one item of every portion, so that hours without a connection do not make a long list. */
  compact(from: number): void {
    this.items = [...this.items.slice(0, from), ...this.portions(from).map(merge)]
  }

  /** What was changed, by address, in the order of the first change. */
  touched(from = 0): Map<string, Touch> {
    return fold(this.items.slice(from))
  }

  /** Take out what the stored document holds, also when the answer that said so never came. */
  dropStored(stateOf: (client: number) => number): void {
    // A request takes items from the front and is stored as a whole.
    const [first = []] = this.portions()
    const last = first.findLastIndex(({ client, end }) => client !== null && end !== null && stateOf(client) >= end)
    this.items = this.items.slice(last + 1)
  }

  /** What was put back is as old as it was before, and a removal still knows what went with it. */
  keepAge(entries: readonly KeptEntry[]): void {
    const kept = new Map(entries.map((entry) => [touchKey(entry), entry]))
    this.items = this.items.map((item) => {
      const touches = [...item.touches].map(([key, touch]): [string, Touch] => {
        const entry = kept.get(key)
        if (entry === undefined) return [key, touch]
        const isRemoval = touch.kind === 'row' && !touch.mine && entry.kind === 'row'
        return [key, { ...touch, since: entry.since, ...(isRemoval && entry.lost && { lost: entry.lost }) }]
      })
      return { ...item, touches: new Map(touches) }
    })
  }

  /** Go on without a claim to an address. The updates stay, because later ones build on them. */
  forget(key: string): void {
    this.items = this.items.map((item) => ({ ...item, touches: new Map([...item.touches].filter(([k]) => k !== key)) }))
  }
}
