import { config } from '../config.js'

// A rebuild holds one connection of the pool from its first read to its last.
// At most a quarter of the pool rebuilds at once in this process, and at least
// one, so that saves keep the rest. A rebuild beyond that waits for its turn.
// A user has one turn at a time and this many rebuilds waiting for one.
export const rebuildTurns = {
  atOnce: Math.max(1, Math.floor(config.db.max / 4)),
  maxWaitMs: 10_000,
  waitingPerUser: 4,
}

/** No turn came in time. */
export class RebuildsBusy extends Error {}
/** The user has as many rebuilds waiting as one user may have. */
export class RebuildQueueFull extends Error {}
/** The client that asked for the rebuild has gone. */
export class RebuildAbandoned extends Error {}

type Waiter = { user: string; take: () => void }

const holding = new Set<string>()
const waiting: Waiter[] = []
// Since when each user that waits is without a turn: how many turns had come
// back when its last one did, or when it came. A user of whom no rebuild waits
// is forgotten and comes anew, behind who waits already.
const without = new Map<string, number>()
let back = 0

function forget(user: string): void {
  if (!waiting.some(waiter => waiter.user === user)) without.delete(user)
}

/**
 * Resolves when this rebuild of `user` may run. Rejects with RebuildsBusy when
 * its turn did not come in time, with RebuildQueueFull at once when the user
 * has as many rebuilds waiting as one user may have, and with RebuildAbandoned
 * when `signal` aborts before the turn came: the place in the queue goes with
 * it.
 */
export function takeRebuildTurn(user: string, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new RebuildAbandoned())
  // A turn that is free has no one waiting who may take it.
  if (holding.size < rebuildTurns.atOnce && !holding.has(user)) {
    holding.add(user)
    return Promise.resolve()
  }
  if (waiting.filter(waiter => waiter.user === user).length >= rebuildTurns.waitingPerUser) {
    return Promise.reject(new RebuildQueueFull())
  }
  return new Promise((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abandon)
    }
    const leave = (error: Error) => {
      settle()
      waiting.splice(waiting.indexOf(waiter), 1)
      forget(user)
      reject(error)
    }
    const abandon = () => leave(new RebuildAbandoned())
    const timer = setTimeout(() => leave(new RebuildsBusy()), rebuildTurns.maxWaitMs)
    const waiter: Waiter = {
      user,
      take: () => {
        settle()
        resolve()
      },
    }
    signal?.addEventListener('abort', abandon)
    if (!without.has(user)) without.set(user, back)
    waiting.push(waiter)
  })
}

/**
 * Gives the turn of `user` back. It goes to a rebuild that waits and whose
 * user holds no turn: of the user that is longest without a turn, the rebuild
 * that waited longest.
 */
export function giveRebuildTurn(user: string): void {
  holding.delete(user)
  without.set(user, ++back)
  let next: Waiter | undefined
  for (const waiter of waiting) {
    if (holding.has(waiter.user)) continue
    if (!next || without.get(waiter.user)! < without.get(next.user)!) next = waiter
  }
  if (next) {
    waiting.splice(waiting.indexOf(next), 1)
    holding.add(next.user)
    next.take()
  }
  forget(user)
}
