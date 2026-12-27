import type { KeptStorage } from '../../src/protocol.js'

/** The storage of a tab. It goes with the tab, not with the page. */
export class TabStorage implements KeptStorage {
  text: string | null
  room: number
  /** The browser lets nobody in. */
  isBlocked = false

  constructor(text: string | null = null, room = Infinity) {
    this.text = text
    this.room = room
  }

  read(): string | null {
    this.enter()
    return this.text
  }

  write(text: string): void {
    this.enter()
    if (text.length > this.room) throw new Error('the quota has been exceeded')
    this.text = text
  }

  clear(): void {
    this.enter()
    this.text = null
  }

  private enter(): void {
    if (this.isBlocked) throw new Error('the storage is not available')
  }
}
