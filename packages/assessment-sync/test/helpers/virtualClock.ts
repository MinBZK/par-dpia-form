import type { Clock } from '../../src/protocol.js'

/** Let every promise that can go on do so. */
export const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/**
 * Time that only passes when a test says so. As in a browser the timers count
 * the time that passed, whatever is done to the clock.
 */
export class VirtualClock implements Clock {
  /** The time that really is. */
  time = Date.parse('2026-12-26T09:00:00.000Z')
  private shift = 0
  private timers: { at: number; run: () => void }[] = []

  now(): number {
    return this.time + this.shift
  }

  after(ms: number, run: () => void): () => void {
    // What a browser makes of a delay it cannot hold.
    const timer = { at: this.time + (ms >= 0 && ms < 2 ** 31 ? ms : 1), run }
    this.timers.push(timer)
    return () => {
      this.timers = this.timers.filter((other) => other !== timer)
    }
  }

  get waiting(): number {
    return this.timers.length
  }

  /** Someone sets the clock. */
  set(by: number): void {
    this.shift += by
  }

  /** The machine sleeps: time passes, and what was due runs once it is awake. */
  sleep(ms: number): void {
    this.time += ms
  }

  async advance(ms: number): Promise<void> {
    const until = this.time + ms
    for (;;) {
      const [next] = this.timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)
      if (next === undefined) break
      this.timers = this.timers.filter((other) => other !== next)
      this.time = Math.max(this.time, next.at)
      next.run()
      await settled()
    }
    this.time = until
    await settled()
  }
}
