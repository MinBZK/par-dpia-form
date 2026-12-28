// Updates of Yjs byte by byte, for what no Yjs document makes itself. The
// format is that of Y.encodeStateAsUpdate: every number has a variable length.

export function varUint(value: number): number[] {
  // Long enough for Yjs to read it as NaN, or as Infinity.
  if (!Number.isFinite(value)) return [...Array<number>(150).fill(128), Number.isNaN(value) ? 0 : 1]
  const bytes: number[] = []
  let rest = value
  while (rest > 127) {
    bytes.push(128 | (rest & 127))
    rest = Math.floor(rest / 128)
  }
  return [...bytes, rest]
}

const text = (value: string) => {
  const bytes = [...Buffer.from(value)]
  return [...varUint(bytes.length), ...bytes]
}

type Id = [client: number, clock: number]

/** The kinds of content, with the number that Yjs gives them. */
export const content = {
  gc: (length: number) => ({ kind: 0, bytes: varUint(length), bare: true }),
  deleted: (length: number) => ({ kind: 1, bytes: varUint(length) }),
  string: (value: string) => ({ kind: 4, bytes: text(value) }),
  /** The value `true`, a number of times. */
  trues: (count: number) => ({ kind: 8, bytes: [...varUint(count), ...Array<number>(count).fill(120)] }),
  /** One value that is this many arrays deep. */
  nested: (depth: number) => ({ kind: 8, bytes: [1, ...Array<number[]>(depth).fill([117, 1]).flat(), 120] }),
}

export interface RawItem {
  holds: { kind: number; bytes: number[]; bare?: boolean }
  /** The items it stands between, or the root it stands in, or the item of a type it stands in. */
  origin?: Id
  right?: Id
  root?: string
  inside?: Id
  /** The key in a map. */
  key?: string
}

function struct({ holds, origin, right, root = 't:4', inside, key }: RawItem): number[] {
  if (holds.bare) return [holds.kind, ...holds.bytes]
  const flags = (origin ? 128 : 0) | (right ? 64 : 0) | (key === undefined ? 0 : 32)
  const place = inside ? [0, ...inside.flatMap(varUint)] : [1, ...text(root)]
  return [
    holds.kind | flags,
    ...[origin, right].flatMap(id => (id ? id.flatMap(varUint) : [])),
    ...(origin || right ? [] : [...place, ...(key === undefined ? [] : text(key))]),
    ...holds.bytes,
  ]
}

export function rawUpdate(
  { client = 90_000, clock = 0, items = [], deletes = [] }:
  { client?: number; clock?: number; items?: RawItem[]; deletes?: [client: number, clock: number, length: number][] },
): Uint8Array {
  return Uint8Array.from([
    ...(items.length > 0 ? [1, ...varUint(items.length), ...varUint(client), ...varUint(clock), ...items.flatMap(struct)] : [0]),
    ...varUint(deletes.length),
    ...deletes.flatMap(([of, from, length]) => [of, 1, from, length].flatMap(varUint)),
  ])
}
