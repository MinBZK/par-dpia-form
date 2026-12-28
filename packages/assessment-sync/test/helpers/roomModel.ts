import type { Refusal, RoadEvent, RoadMessage } from '../../src/protocol.js'
import type { Sender, ServerModel, StoredValue } from './serverModel.js'

/** A tab with a live connection, as the server sees it. */
export interface Tab {
  readonly page: { readonly user: string }
  tell(event: RoadEvent, part?: Part): void
}

/** One message that waits for its place in the stored document. */
export interface Part {
  tab: Tab
  message: RoadMessage
  sender: Sender
  receivedAt: number
  /** The values it changed, once it is stored. */
  values: StoredValue[]
  /** Set by a test to have it refused. */
  problem: Refusal | null
}

/** What could not be stored for this long after it came in is given up, together with the connections. */
export const GIVE_UP_MS = 4_000

/**
 * What a live server does with the messages of an assessment: it hands them on
 * at once, keeps them in a queue and stores that a moment later. Several of
 * these can stand next to one stored document.
 */
export class RoomModel {
  readonly tabs = new Set<Tab>()
  queue: Part[] = []
  private readonly server: ServerModel

  constructor(server: ServerModel) {
    this.server = server
  }

  /**
   * A message came in. A server hands it to every other connection, and does
   * not know that one of those can be the next one of the same tab.
   */
  write(tab: Tab, message: RoadMessage, sender: Sender, receivedAt: number): void {
    const { n, lineage, update } = message
    const problem = this.server.problemOf(tab.page.user, update)
    if (problem !== null) {
      tab.tell({ type: 'refused', n, problem })
      return
    }
    const part: Part = { tab, message, sender, receivedAt, values: [], problem: null }
    for (const other of this.tabs) if (other !== tab) other.tell({ type: 'update', lineage, update }, part)
    this.queue.push(part)
  }

  /** Store the first parts of the queue, in the order of arrival. Gives back what did not get stored. */
  flush(count = Infinity): Part[] {
    const { server, tabs } = this
    return this.queue.splice(0, count).filter((part) => {
      const { tab, message, sender } = part
      const { n, lineage, update } = message
      const { user } = tab.page
      const result = part.problem ?? (lineage === server.lineage ? server.put(user, update, sender) : 'lineage')
      if (typeof result === 'string') {
        tab.tell({ type: 'refused', n, problem: result })
        // What builds on something else comes again. Anything else never does, and the others have it in sight.
        if (result !== 'ahead') for (const other of tabs) other.tell({ type: 'again' })
        return true
      }
      part.values = result.values
      tab.tell({ type: 'stored', n, dropped: result.dropped })
      // These tabs have it already, but not what the server did to it.
      const except = new Set(result.dropped.length > 0 ? [] : [...tabs].map(({ page }) => page))
      server.relayed.push({ change: null, except, values: [] })
      return false
    })
  }
}
