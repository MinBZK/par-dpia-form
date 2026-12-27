import type { DocumentClient } from '@overheid-assessment/sync'

type Values = Pick<DocumentClient['doc'], 'getMap'>
type Entry = NonNullable<ReturnType<ReturnType<Values['getMap']>['_map']['get']>>

const has = (entry: Entry, { client, clock }: Entry['id']): boolean =>
  entry.id.client === client && clock >= entry.id.clock && clock < entry.id.clock + entry.length

/**
 * Knows of values that this tab wrote whether somebody else replaced them
 * without having seen them. Of two values that are written at the same moment
 * one stays, and the document itself does not say that there was another.
 */
export function createTypedValues<Value>() {
  const typed = new Map<string, { id: Entry['id']; value: Value }>()
  const entryAt = (doc: Values, address: string) => doc.getMap('answers')._map.get(address)

  return {
    /** This tab just wrote this value. */
    wrote(doc: Values, address: string, value: Value): void {
      typed.set(address, { id: entryAt(doc, address)!.id, value })
    },

    /** The value of this tab at a place that somebody else changed, when they did not know of it. Gives it once. */
    overtakenAt(doc: Values, address: string): Value | undefined {
      const mine = typed.get(address)
      const entry = entryAt(doc, address)
      if (mine === undefined || entry === undefined || has(entry, mine.id)) return undefined
      typed.delete(address)
      // Each value names the one that was there when it was written.
      let seen = entry.origin
      for (let before = entry.left; before !== null && seen !== null; before = before.left) {
        if (!has(before, seen)) continue
        // Yjs puts values that are gone together, also those that came after the one that was seen.
        if (has(before, mine.id) && mine.id.clock <= seen.clock) return undefined
        seen = before.origin
      }
      return mine.value
    },

    forget: () => typed.clear(),
  }
}
