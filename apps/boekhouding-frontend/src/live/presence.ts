// A type and not an interface: it goes into the awareness state as it is,
// and only a type alias passes for a plain record there.
export type Place = {
  namespace: string | null
  section: string | null
  field: string | null
}

export interface Person {
  id: string
  name: string
  // One place per open tab of this person.
  places: Place[]
}

const NAMELESS = 'Collega zonder naam'

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * The people behind a list of awareness states, one entry per person whatever
 * the number of tabs. A state without a user the server wrote is left out, and
 * so is everything of `selfId`. Without `selfId` nobody is listed: the reader
 * would show up as their own colleague.
 */
export function groupPeople(states: readonly unknown[], selfId: string | null): Person[] {
  if (selfId === null) return []
  const people = new Map<string, Person>()
  for (const state of states) {
    if (!isRecord(state) || !isRecord(state.user)) continue
    const id = textOrNull(state.user.id)
    if (id === null || id === selfId) continue
    let person = people.get(id)
    if (!person) {
      const name = typeof state.user.name === 'string' ? state.user.name.trim() : ''
      person = { id, name: name || NAMELESS, places: [] }
      people.set(id, person)
    }
    person.places.push({
      namespace: textOrNull(state.namespace),
      section: textOrNull(state.section),
      field: textOrNull(state.field),
    })
  }
  return [...people.values()].sort(byName)
}

/** Whether two plain values hold the same data, key order included. */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function byName(a: Person, b: Person): number {
  return a.name.localeCompare(b.name, 'nl') || a.id.localeCompare(b.id)
}

// Past three names a sentence stops being something to listen to.
function listNames(names: string[]): string {
  if (names.length <= 2) return names.join(' en ')
  if (names.length === 3) return `${names[0]}, ${names[1]} en ${names[2]}`
  return `${names[0]} en ${names.length - 1} anderen`
}

/** Two names at most, the rest as a number: what fits on one line of the header. */
export function summarizeNames(names: string[]): string {
  if (names.length <= 2) return names.join(' en ')
  const rest = names.length - 2
  return `${names[0]}, ${names[1]} en ${rest} ${rest === 1 ? 'andere' : 'anderen'}`
}

/** One sentence per direction for the people who came and the people who went. */
export function describeChanges(arrived: string[], left: string[]): string {
  const sentences: string[] = []
  if (arrived.length > 0) {
    sentences.push(`${listNames(arrived)} ${arrived.length === 1 ? 'is' : 'zijn'} nu ook aanwezig.`)
  }
  if (left.length > 0) {
    sentences.push(`${listNames(left)} ${left.length === 1 ? 'is' : 'zijn'} niet meer aanwezig.`)
  }
  return sentences.join(' ')
}
