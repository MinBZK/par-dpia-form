import { onScopeDispose, watch } from 'vue'
import type { Road, RoadEvent } from '@overheid-assessment/sync'
import type { LiveConnection, LiveSignal } from '../live/connection'
import { fromBase64, toBase64 } from './base64'
import { isAddresses, isRefusal } from './transport'

/** What a document uses of the live connection of its assessment. */
export type DocumentConnection = Pick<LiveConnection, 'state' | 'session' | 'onSignal' | 'send'>

const WRITERS: unknown[] = ['editor', 'owner']

// An empty update cannot be read, and the client looks at what is stored then.
function bytesIn(update: unknown): Uint8Array {
  try {
    return fromBase64(update as string)
  } catch {
    return new Uint8Array()
  }
}

const EVENTS: Record<string, (signal: LiveSignal) => RoadEvent | null> = {
  update: ({ lineage, update }) =>
    typeof lineage === 'string' ? { type: 'update', lineage, update: bytesIn(update) } : null,
  stored: ({ n, dropped }) =>
    typeof n === 'number' ? { type: 'stored', n, ...(isAddresses(dropped) && { dropped }) } : null,
  refused: ({ n, reason }) =>
    typeof n === 'number' ? { type: 'refused', n, problem: isRefusal(reason) ? reason : 'update-refused' } : null,
  again: () => ({ type: 'again' }),
}

/**
 * The road of one client over the live connection. It is open while that
 * connection is logged in and takes updates, and this person may write. It
 * ends with the effect scope in which the client begins to listen.
 */
export function createRoad(connection: DocumentConnection): Road {
  const maxBytes = () => connection.session.value?.maxUpdateBytes ?? null
  const isOpen = () => connection.state.value === 'connected'
    && WRITERS.includes(connection.session.value?.role)
    && maxBytes() !== null

  return {
    get maxBytes() {
      return maxBytes() ?? 0
    },
    send({ n, lineage, layout, update }) {
      connection.send({ type: 'write', n, lineage, layout, update: toBase64(update) })
    },
    listen(hear) {
      for (const [type, read] of Object.entries(EVENTS)) {
        onScopeDispose(connection.onSignal(type, (signal) => {
          const event = read(signal)
          // To the client the road is open again with anything it hears.
          if (event !== null && isOpen()) hear(event)
        }))
      }
      if (isOpen()) hear({ type: 'opened' })
      watch(isOpen, (open) => hear({ type: open ? 'opened' : 'closed' }), { flush: 'sync' })
    },
  }
}
