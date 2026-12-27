import * as Y from 'yjs'
import { isTaskId, parseAnswerAddress, parseInstanceAddress } from './address.js'
import type { KeptEntry, Stretch } from './entries.js'
import { isJson, isPlainObject } from './json.js'
import type { KeptStorage } from './protocol.js'
import type { Unplaced } from './putBack.js'

/** What a colleague did that was not stored yet, and since when this tab has it. */
export interface Relay {
  update: Uint8Array
  since: number
}

/** Unsent work as it survives a reload. */
export interface KeptWork {
  /** The document the updates belong to. */
  lineage: string
  /** The updates themselves, for a document of that lineage. None when there was no room for them. */
  updates: Uint8Array[]
  /** What colleagues did and was not stored yet, as far as this page knew. The updates can build on it. */
  relayed: Relay[]
  /** Since when the server says that the updates build on something it does not have. Missing when it does not. */
  aheadSince?: number
  /** The server refused the updates. They only tell what it holds already, behind an answer that got lost. */
  isRefused: boolean
  /** When the last message over the road left, or 0. A server can still store it a while after that. */
  sentAt: number
  /** What the updates changed, for a document of another lineage. */
  entries: KeptEntry[]
  /** What of the updates can hold words of others, see `putBack`. Missing when there is none. */
  mixed?: Stretch[]
}

/** All a page leaves behind for the next one in its tab. */
export interface Kept {
  works: KeptWork[]
  /** What has no place in the document. It is nowhere else. */
  unplaced: Unplaced[]
}

const FORMAT = 1
/** An update that adds nothing. */
export const NOTHING = Y.encodeStateAsUpdate(new Y.Doc())
/** An answer of this many characters is kept without what stood there before, and gives way when the storage is full. */
const LARGE = 100_000

// Both exist in every browser and in Node, and this package has the types of neither.
declare function btoa(binary: string): string
declare function atob(base64: string): string

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }
  return btoa(binary)
}

const fromBase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (character) => character.charCodeAt(0))

const isLarge = (value: unknown): boolean => value !== undefined && JSON.stringify(value).length > LARGE

function withoutLargeBase(entry: KeptEntry): KeptEntry {
  if (!('base' in entry) || !isLarge(entry.base)) return entry
  const { base: _, ...rest } = entry
  return rest
}

function withoutLarge(entry: KeptEntry): KeptEntry {
  if (entry.kind === 'row' && Object.values(entry.lost ?? {}).some(isLarge)) {
    const lost = Object.entries(entry.lost as object).map(([address, held]) => [address, isLarge(held) ? null : held])
    return { ...entry, lost: Object.fromEntries(lost) }
  }
  const isTooLarge = entry.kind === 'answer' && isLarge(entry.mine)
  return isTooLarge ? { kind: 'left', address: entry.address, since: entry.since } : entry
}

function withoutLargeSurroundings({ stored, ...item }: Unplaced): Unplaced {
  return { ...item, entry: withoutLargeBase(item.entry), ...(!isLarge(stored) && { stored }) }
}

function withoutLargeWork(item: Unplaced): Unplaced {
  const entry = withoutLarge(item.entry)
  return entry.kind === 'left' ? { ...item, entry, reason: 'not-kept' } : item
}

/**
 * Store what a next page needs. Gives back what was written, or null when the
 * storage has no room for it. `isWhole` is false when a next page gets no more
 * than the address of an answer.
 */
export function writeKept(storage: KeptStorage, kept: Kept): { text: string; isWhole: boolean } | null {
  const write = (works: KeptWork[], unplaced: Unplaced[]): string | null => {
    const text = JSON.stringify({
      format: FORMAT,
      works: works.map((work) => ({
        ...work,
        updates: work.updates.map(toBase64),
        relayed: work.relayed.map(({ update, since }) => ({ update: toBase64(update), since })),
      })),
      unplaced,
    })
    try {
      storage.write(text)
      return text
    } catch {
      return null
    }
  }
  const reduced = (from: readonly KeptWork[], change: (entry: KeptEntry) => KeptEntry): KeptWork[] =>
    from.map((work) => ({ ...work, entries: work.entries.map(change) }))

  const most = reduced(kept.works, withoutLargeBase)
  const less = reduced(most, withoutLarge)
  // That there was something of colleagues still says what the entries can hold.
  const least = less.map((work) => {
    const relayed = work.relayed.slice(0, 1).map(({ since }) => ({ update: NOTHING, since }))
    return { ...work, updates: [], relayed }
  })
  const list = kept.unplaced.map(withoutLargeSurroundings)
  const named = list.map(withoutLargeWork)
  // The updates hold a large answer too, as long as the server did not refuse them. Not one that went with a row.
  const whole = new Set(most.flatMap(({ entries }) => entries))
  const isWorkWhole = ({ updates, isRefused, entries }: KeptWork): boolean =>
    entries.every((entry) => whole.has(entry) || (updates.length > 0 && !isRefused && entry.kind !== 'row'))
  for (const [works, unplaced] of [
    [most, list],
    [less, list],
    [least, list],
    [least, named],
  ] as const) {
    const text = write(works, unplaced)
    if (text !== null) return { text, isWhole: unplaced === list && works.every(isWorkWhole) }
  }
  return null
}

/** Updates build on each other. When one of them cannot be read the entries have to do. */
function readUpdates(texts: readonly string[]): Uint8Array[] {
  try {
    const updates = texts.map(fromBase64)
    for (const update of updates) Y.decodeUpdate(update)
    return updates
  } catch {
    return []
  }
}

function isHeld(held: unknown): boolean {
  if (held === null) return true
  if (!isPlainObject(held)) return false
  if (held.kind === 'text') return typeof held.value === 'string'
  return (held.kind === 'value' && isJson(held.value)) || (held.kind === 'raw' && isJson(held.raw))
}

const isRowContent = (content: unknown): boolean => isPlainObject(content) && Object.values(content).every(isHeld)

/** Whether an entry is one, and not what is left of it. */
function isEntry(entry: unknown): entry is KeptEntry {
  if (!isPlainObject(entry) || !Number.isFinite(entry.since)) return false
  const { kind, address, base = null, mine, lost = {} } = entry
  if (typeof address !== 'string') return false
  if (kind === 'completed') return isTaskId(address) && typeof mine === 'boolean'
  if (kind === 'row') {
    const isContent = (base === null || isRowContent(base)) && isRowContent(lost)
    return parseInstanceAddress(address) !== null && isContent && typeof mine === 'boolean'
  }
  if (parseAnswerAddress(address) === null) return false
  return kind === 'left' || (kind === 'answer' && isHeld(base) && isHeld(mine))
}

/** A time that was kept. Not one that is still to come, and long ago when it is no time. */
const timeOf = (time: unknown, now: number): number => (Number.isFinite(time) ? Math.min(time as number, now) : 0)

const isStretch = (stretch: unknown): stretch is Stretch =>
  isPlainObject(stretch) &&
  typeof stretch.address === 'string' &&
  [stretch.client, stretch.from, stretch.to].every(Number.isSafeInteger)

type StoredRelay = Omit<Relay, 'update'> & { update: string }
type StoredWork = Omit<KeptWork, 'updates' | 'relayed'> & { updates: string[]; relayed: StoredRelay[] }

function readRelays(relays: readonly StoredRelay[], now: number): Relay[] {
  const updates = Array.isArray(relays)
    ? readUpdates(relays.map((relay: StoredRelay | null) => relay?.update ?? ''))
    : []
  return updates.map((update, at) => ({ update, since: timeOf(relays[at]?.since, now) }))
}

function readWork(work: StoredWork, now: number): KeptWork[] {
  try {
    // A time that is still to come: the clock was set back, and nobody knows how long this has waited.
    const entries = work.entries.filter(isEntry).map((entry) => (entry.since > now ? { ...entry, since: 0 } : entry))
    const sentAt = timeOf(work.sentAt, now)
    const { mixed, aheadSince, ...rest } = work
    const ahead = aheadSince !== undefined && { aheadSince: timeOf(aheadSince, now) }
    const stretches = Array.isArray(mixed) ? mixed.filter(isStretch) : []
    const [updates, relayed] = [readUpdates(work.updates), readRelays(work.relayed, now)]
    return [{ ...rest, ...ahead, updates, relayed, sentAt, entries, ...(stretches.length > 0 && { mixed: stretches }) }]
  } catch {
    return []
  }
}

function readUnplaced(item: unknown): Unplaced[] {
  if (!isPlainObject(item) || typeof item.id !== 'number' || typeof item.reason !== 'string') return []
  const { id, reason, by, entry, stored } = item
  if (!isEntry(entry)) return []
  const isStanding = isHeld(stored) || isRowContent(stored) || typeof stored === 'boolean'
  return [{ id, reason, ...(typeof by === 'string' && { by }), entry, ...(isStanding && { stored }) } as Unplaced]
}

/**
 * What an earlier page of this tab stored, without what is damaged. Empty when
 * there is nothing, or nothing this version can read.
 */
export function readKept(text: string | null, now: number): Kept {
  const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
  let kept: unknown = null
  try {
    kept = JSON.parse(text ?? 'null')
  } catch {
    // Someone else wrote it.
  }
  const { format, works, unplaced } = isPlainObject(kept) ? kept : {}
  if (format !== FORMAT) return { works: [], unplaced: [] }
  return {
    works: listOf(works).flatMap((work) => readWork(work as never, now)),
    unplaced: listOf(unplaced).flatMap(readUnplaced),
  }
}
