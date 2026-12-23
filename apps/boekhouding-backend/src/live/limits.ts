// The counter is keyed by what a client presents (an address, a token subject),
// so the number of keys is bounded. At the bound the oldest key goes first:
// someone with that many keys to spend can restart a count, nobody can fill
// the memory.
const MAX_KEYS = 10_000

/**
 * Count events per key in a fixed window. `hit` returns how often the key was
 * seen in its current window, this time included.
 */
export function createRateCounter(windowMs: number, maxKeys = MAX_KEYS) {
  const windows = new Map<string, { start: number; count: number }>()

  return {
    hit(key: string, now: number = Date.now()): number {
      let window = windows.get(key)
      if (!window || now - window.start >= windowMs) {
        windows.delete(key)
        if (windows.size >= maxKeys) windows.delete(windows.keys().next().value as string)
        window = { start: now, count: 0 }
        windows.set(key, window)
      }
      window.count += 1
      return window.count
    },
  }
}
