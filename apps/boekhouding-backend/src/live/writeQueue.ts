// What came in over the live connections and is not stored yet, per assessment.
// It says when to store and when to give up, and knows nothing of how.

export interface Waiting {
  /** Who sent it. What one sender sent later builds on what came before. */
  sender: object
  /** A moment of performance.now(). */
  arrivedAt: number
  /** What it takes in memory, in bytes. */
  size: number
}

export interface WriteQueueOptions<Part extends Waiting> {
  /** From the start of one store of an assessment to that of the next. */
  intervalMs: number
  /** What is not stored for this long after it came in is not stored later either. */
  giveUpMs: number
  /** What may wait for one assessment, in bytes. */
  maxSize: number
  /**
   * Gets everything that waits, so nothing that someone sends costs the others a
   * turn. Stores nothing after `until`. Gives back what failed and may go well
   * the next time. After an error that is all of it.
   */
  store: (assessmentId: string, parts: Part[], until: number) => Promise<Part[]>
  onFailure: (error: unknown) => void
  /** Everything that waited of one sender. It does not get stored any more. */
  onGiveUp: (assessmentId: string, parts: Part[]) => void
}

interface Room<Part> {
  /** In the order in which they were added. */
  parts: Part[]
  size: number
  /** The store that is under way. */
  storing?: Promise<void>
  /** Goes on without the store that is under way, when this part is in it. */
  letGo?: (part: Part) => void
  /** Until the next store can start. */
  pause?: NodeJS.Timeout
  /** For the oldest part. */
  deadline?: NodeJS.Timeout
}

/** Not always the first: something can have taken time between coming in and being added. */
function oldestOf<Part extends Waiting>(parts: Part[]): Part {
  return parts.reduce((oldest, part) => (part.arrivedAt < oldest.arrivedAt ? part : oldest))
}

/**
 * Each assessment has a queue of its own, and one store at a time. That starts
 * at once when the previous one is long enough ago. A slow or failing one holds
 * up nothing of another assessment.
 */
export function createWriteQueue<Part extends Waiting>({ intervalMs, giveUpMs, maxSize, store, onFailure, onGiveUp }: WriteQueueOptions<Part>) {
  const rooms = new Map<string, Room<Part>>()

  function drop(assessmentId: string, { pause, deadline }: Room<Part>): void {
    clearTimeout(pause)
    clearTimeout(deadline)
    rooms.delete(assessmentId)
  }

  function remove(assessmentId: string, room: Room<Part>, gone: ReadonlySet<Part>): void {
    room.parts = room.parts.filter(part => !gone.has(part))
    room.size = room.parts.reduce((sum, { size }) => sum + size, 0)
    watchOldest(assessmentId, room)
  }

  function watchOldest(assessmentId: string, room: Room<Part>): void {
    clearTimeout(room.deadline)
    if (room.parts.length === 0) return
    const oldest = oldestOf(room.parts)
    room.deadline = setTimeout(() => {
      const given = room.parts.filter(({ sender }) => sender === oldest.sender)
      remove(assessmentId, room, new Set(given))
      room.letGo?.(oldest)
      onGiveUp(assessmentId, given)
    }, Math.max(oldest.arrivedAt + giveUpMs - performance.now(), 0))
  }

  async function attempt(assessmentId: string, parts: Part[]): Promise<Part[]> {
    try {
      return await store(assessmentId, parts, oldestOf(parts).arrivedAt + giveUpMs)
    } catch (error) {
      onFailure(error)
      return parts
    }
  }

  async function storeAll(assessmentId: string, room: Room<Part>): Promise<void> {
    const startedAt = performance.now()
    clearTimeout(room.pause)
    room.pause = undefined
    const parts = [...room.parts]
    const left = await Promise.race([
      attempt(assessmentId, parts),
      new Promise<Part[]>((resolve) => {
        room.letGo = (part) => { if (parts.includes(part)) resolve(parts) }
      }),
    ])
    room.letGo = undefined
    room.storing = undefined
    if (rooms.get(assessmentId) !== room) return

    const again = new Set(left)
    remove(assessmentId, room, new Set(parts.filter(part => !again.has(part))))
    room.pause = setTimeout(() => {
      room.pause = undefined
      if (room.parts.length > 0) room.storing = storeAll(assessmentId, room)
      else drop(assessmentId, room)
    }, Math.max(startedAt + intervalMs - performance.now(), 0))
  }

  /**
   * Stores what waits for the assessment now, without waiting for its turn.
   * Resolves after one attempt for all of it, and never later than `giveUpMs`
   * after the last of it came in.
   */
  async function settle(assessmentId: string): Promise<void> {
    const room = rooms.get(assessmentId)
    const last = room?.parts.at(-1)
    if (room === undefined || last === undefined) return
    // This one can have started before the last part came in.
    await room.storing
    if (!room.parts.includes(last)) return
    room.storing ??= storeAll(assessmentId, room)
    await room.storing
  }

  return {
    /** False when there is no room for it. Then it does not wait. */
    add(assessmentId: string, part: Part): boolean {
      if ((rooms.get(assessmentId)?.size ?? 0) + part.size > maxSize) return false
      const room = rooms.get(assessmentId) ?? { parts: [], size: 0 }
      rooms.set(assessmentId, room)
      room.parts.push(part)
      room.size += part.size
      if (oldestOf(room.parts) === part) watchOldest(assessmentId, room)
      if (room.storing === undefined && room.pause === undefined) room.storing = storeAll(assessmentId, room)
      return true
    },

    settle,

    /** Stores what waits for every assessment, and lets go of the rest. */
    async close(): Promise<void> {
      await Promise.all([...rooms.keys()].map(settle))
      for (const [assessmentId, room] of rooms) drop(assessmentId, room)
    },
  }
}
