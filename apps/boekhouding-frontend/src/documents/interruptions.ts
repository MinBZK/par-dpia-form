import { watch } from 'vue'
import { readAnswer, type DocumentClient } from '@overheid-assessment/sync'

/** Whoever goes on for longer than this without the server can change what somebody else changes too. */
const LONG_MS = 10_000

export interface InterruptionOptions {
  client: DocumentClient
  /** Whether everything reaches this page as it happens. */
  isConnected: () => boolean
  now: () => number
}

/**
 * Knows which texts somebody typed in while the server was out of reach for a
 * while. When somebody else changed such a text too, the two are put together
 * and nobody has read the whole.
 */
export function createInterruptions({ client, isConnected, now }: InterruptionOptions) {
  /** Whether this page has what the server has. */
  let isInTouch = false
  let heardAt = now()
  /** The texts that this person typed in since then, by address, with when that began. */
  let typedIn = new Map<string, number>()
  /** What this person had in those texts when another document came. */
  let before: { address: string; text: string }[] = []

  const unsentTexts = () => client.unsentWork().flatMap((entry) =>
    entry.kind === 'answer' && entry.mine?.kind === 'text' ? [{ address: entry.address, since: entry.since, text: entry.mine.value }] : [])

  function startOver(isNow: boolean): void {
    isInTouch = isNow
    heardAt = now()
    typedIn = new Map(isNow ? [] : unsentTexts().map(({ address, since }) => [address, since]))
  }

  // With the connection back there can still be something that this page did not get.
  watch(isConnected, (isNow) => { if (!isNow && isInTouch) startOver(false) }, { flush: 'sync' })

  const isLongAgo = (since: number) => now() - Math.min(heardAt, since) > LONG_MS
  const textAt = (address: string): string | undefined => {
    const held = readAnswer(client.doc, address)
    return held?.kind === 'text' ? held.value : undefined
  }

  return {
    /** The server gave this page everything it has. */
    heard: () => startOver(isConnected()),

    /** This person typed in a text. */
    edited(address: string): void {
      if (!isInTouch && !typedIn.has(address)) typedIn.set(address, now())
    },

    /** Whether a text that somebody else changed is one that this person typed in meanwhile. */
    isPutTogether(address: string): boolean {
      const since = typedIn.get(address)
      return since !== undefined && isLongAgo(since) && textAt(address) !== undefined
    },

    /** A document is about to take the place of the one that this page has, or an earlier page had. */
    opens(): void {
      before = unsentTexts().filter(({ since }) => isLongAgo(since))
    },

    /** Which texts are different in that document. */
    putTogether: (): string[] =>
      before.splice(0).filter(({ address, text }) => ![undefined, text].includes(textAt(address))).map(({ address }) => address),
  }
}
