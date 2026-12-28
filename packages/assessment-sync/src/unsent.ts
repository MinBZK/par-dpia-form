import * as Y from 'yjs'
import { countTogether } from './clocks.js'
import type { Clocks } from './clocks.js'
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
  /** The message or request it is under way with. */
  n?: number
  /** It was sent before, and this client does not know what became of it. */
  wasSent?: boolean
  /** It went over the road, where the server can refuse it and store what went after it. */
  wentAlone?: boolean
}

/** What one request takes, unless a single item is larger. */
const MAX_REQUEST_BYTES = 1024 * 1024

/** Neither its own clock nor what is stored after it says that the server has it. Only an answer does. */
const isLoose = ({ end, wentAlone }: Item): boolean => end === null && wentAlone === true

/** An item without what it adds. With that, and without what is stored after it, a request would have a hole. */
function deletionsOf(item: Item): Item {
  const { to } = Y.parseUpdateMeta(item.update)
  return { ...item, update: Y.diffUpdate(item.update, Y.encodeStateVector(to)), client: null }
}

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
  const hasLoose = items.some(isLoose)
  return {
    update: Y.mergeUpdates(items.map((item) => item.update)),
    client: items.find((item) => item.client !== null)?.client ?? null,
    // A deletion at the end can be younger than the request that stored what is before it.
    end: hasLoose ? null : (items[items.length - 1]?.end ?? null),
    since: (items[0] as Item).since,
    touches: fold(items),
    wasSent: items.some((item) => item.wasSent),
    wentAlone: hasLoose,
  }
}

/**
 * An update of an earlier replica. It can hold a deletion that is younger than
 * a request that stored the rest of it, and then no clock says that all of it is there.
 */
export function itemFrom(update: Uint8Array, since: number): Item {
  const { structs, ds } = Y.decodeUpdate(update)
  const last = structs[structs.length - 1]
  const end = last === undefined || ds.clients.size > 0 ? null : last.id.clock + last.length
  return { update, client: last?.id.client ?? null, end, since, touches: new Map(), wasSent: true }
}

/** The updates of a replica that the server has not acknowledged, oldest first. */
export class Unsent {
  items: Item[] = []

  /** How many of the items are on their way. They are the first ones. */
  get underWay(): number {
    return this.items.findLastIndex(({ n }) => n !== undefined) + 1
  }

  /** The next `count` items leave, together and as number `n`: over the road, or with a request. */
  depart(count: number, n: number, by: 'road' | 'request'): void {
    const from = this.underWay
    this.items = this.items.map((item, at) => {
      return at < from || at >= from + count ? item : { ...item, n, ...(by === 'road' && { wentAlone: true }) }
    })
  }

  /** Take out what went with message `n`, and with earlier ones: the server answers in order. */
  arrive(n: number): Item[] {
    const hasArrived = (item: Item): boolean => item.n !== undefined && item.n <= n
    const arrived = this.items.filter(hasArrived)
    this.items = this.items.filter((item) => !hasArrived(item))
    return arrived
  }

  /**
   * What went with a message up to `n` is not on its way any more: no answer
   * will come, or none that counts. False when nothing was.
   */
  recall(n = Infinity): boolean {
    let wasUnderWay = false
    this.items = this.items.map((item) => {
      if (item.n === undefined || item.n > n) return item
      wasUnderWay = true
      const { n: _, ...rest } = item
      return { ...rest, wasSent: true }
    })
    return wasUnderWay
  }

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

  /**
   * What of a portion goes first when the stored document goes as far as
   * `stored`. The rest builds on work of others that is not stored either.
   * They can wait for this part in turn.
   */
  first(portion: readonly Item[], stored: Clocks): Item[] {
    return portion.slice(
      0,
      countTogether(
        portion.map(({ update }) => update),
        stored,
      ),
    )
  }

  /** The portions, cut where one can have to wait for the work of others while what is before it has not. */
  private parts(from: number, stored: Clocks): Item[][] {
    return this.portions(from).flatMap((portion) => {
      const parts: Item[][] = []
      for (let rest = portion; rest.length > 0; rest = rest.slice(parts[parts.length - 1]?.length)) {
        parts.push(this.first(rest, stored))
      }
      return parts
    })
  }

  /** The updates for a next page. */
  updates(stored: Clocks): Uint8Array[] {
    return this.parts(0, stored).map((part) => merge(part).update)
  }

  /**
   * The updates to send when no answer can be waited for: every portion, with
   * what of it goes first on its own when that is not all of it. They hold
   * the same then, so it does not matter which arrives first.
   */
  lastUpdates(stored: Clocks): Uint8Array[] {
    return this.portions().flatMap((portion) => {
      const first = this.first(portion, stored)
      return (first.length < portion.length ? [first, portion] : [portion]).map((items) => merge(items).update)
    })
  }

  /** Make one item of what can go together, so that hours without a connection do not make a long list. */
  compact(from: number, stored: Clocks): void {
    this.items = [...this.items.slice(0, from), ...this.parts(from, stored).map(merge)]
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
    const staying = this.items
      .slice(0, last + 1)
      .filter(isLoose)
      .map(deletionsOf)
    this.items = [...staying, ...this.items.slice(last + 1)]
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
