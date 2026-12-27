import { answerAddress } from '@overheid-assessment/sync'
import { answersById } from '../utils/answersById.js'
import { parseInstanceId } from '../utils/fieldId.js'
import { stateUrn } from '../utils/versionHash.js'
import { questionnaireFor } from './questions.js'

type Fields = Record<string, unknown>

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The state with every answer of a first row in that row. A version that was
 * rebuilt can hold it under a loose key (`16.1.1[0]`), or a state in a row of
 * another group, while a browser that works in the document looks for it in
 * its own row. Of more than one the answer that answersById counts stays.
 *
 * Only for row 0: nobody added that one, so the content and its hash stay the
 * same when it comes. An answer in a row that the form does not have stays where
 * it is, and a state without a stray answer comes back as it is.
 */
export function inFirstRows(state: unknown): unknown {
  // A row that comes can give a row that follows it, or is in it, its place.
  let placed = state
  let before: unknown
  do {
    before = placed
    placed = placeOnce(before)
  } while (placed !== before)
  return placed
}

function placeOnce(state: unknown): unknown {
  const questions = questionnaireFor(stateUrn(state))
  const { answers } = (state ?? {}) as { answers?: unknown }
  if (questions === undefined || !isObject(answers)) return state

  // An answer under the name of a group itself has the place of its rows.
  const isFree = (group: string) => !Object.hasOwn(answers, group) || Array.isArray(answers[group])

  const rowsOf = (group: string) => (Array.isArray(answers[group]) ? answers[group] as (Fields | null)[] : [])
  const firstOf = (group: string) => rowsOf(group).find(row => row?._index === 0)

  /** Whether the form shows this row. It shows a first one where there is no other. */
  const isShown = (group: string, index: number): boolean => {
    const { parent, follows } = questions.groups.get(group)!
    if (follows !== undefined) return isShown(follows, index)
    const rows = rowsOf(group)
    if (rows.some(row => row?._index === index)) return true
    if (parent === undefined) return index === 0 && rows.length === 0
    return isShown(parent, index) && !rows.some(row => (row?.[parent] ?? row?._index) === index)
  }

  /** Whether a first row can stand here, so whether the one that it follows or is in is there. */
  const hasPlace = (group: string): boolean => {
    const { parent, follows } = questions.groups.get(group)!
    if (follows !== undefined) return isShown(follows, 0)
    return parent === undefined || isShown(parent, (firstOf(group)?.[parent] ?? 0) as number)
  }

  const homes = new Map<string, string | undefined>()
  /** The group whose first row this answer can stand in, looked up once for each question. */
  const homeOf = (taskId: string): string | undefined => {
    if (homes.has(taskId)) return homes.get(taskId)
    const group = questions.groupAround(taskId)
    const isAsked = group !== undefined && questions.kindAt(answerAddress(taskId, { group, index: 0 })) !== undefined
    // The answer to a repeatable question can be in a row that is in another one.
    const row = questions.groups.has(taskId) && firstOf(taskId) ? taskId : group
    const home = isAsked && isFree(group) && hasPlace(row!) ? group : undefined
    homes.set(taskId, home)
    return home
  }

  const counted = answersById(answers)
  const firstRows = new Map<string, Fields>()
  /** Whether the answer goes from here, and to its own row when it is the one that counts. */
  const take = (id: string, value: unknown, place?: string): boolean => {
    const { taskId, index } = parseInstanceId(id)
    if (index !== 0 || !isObject(value) || !('value' in value)) return false
    const home = homeOf(taskId)
    if (home === undefined || home === place) return false
    const fields = firstRows.get(home) ?? {}
    if (counted.get(id)!.group === (place ?? null)) fields[taskId] = value
    firstRows.set(home, fields)
    // The answer to a repeatable question is a row of that question too.
    if (questions.groups.has(taskId) && isFree(taskId)) firstRows.set(taskId, firstRows.get(taskId) ?? {})
    return true
  }

  const placed = new Map<string, unknown>()
  for (const [key, entry] of Object.entries(answers)) {
    if (!Array.isArray(entry)) {
      if (!take(key, entry)) placed.set(key, entry)
      continue
    }
    placed.set(key, entry.map(row => (row?._index === 0
      ? Object.fromEntries(Object.entries(row).filter(([child, value]) => !take(`${child}[0]`, value, key)))
      : row)))
  }
  if (firstRows.size === 0) return state

  for (const [group, fields] of firstRows) {
    const rows = (placed.get(group) ?? []) as (Fields | null)[]
    const first = rows.find(row => row?._index === 0)
    placed.set(group, [{ _index: 0, ...first, ...fields }, ...rows.filter(row => row !== first)])
  }
  return { ...(state as Fields), answers: Object.fromEntries(placed) }
}
