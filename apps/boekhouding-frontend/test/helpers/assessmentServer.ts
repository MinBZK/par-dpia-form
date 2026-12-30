/**
 * One assessment on the backend, in memory: what a save does to the stored
 * state, the revision and the versions, and what the call that closes a
 * version answers. Content is read, checked and compared by the functions of
 * the backend itself. Takes the place of `src/api` in a test:
 *
 *   vi.mock('../src/api', () => import('./helpers/assessmentServer'))
 */
import { dropRepeatedAnswers } from '../../../boekhouding-backend/src/utils/answersById'
import { diffStates } from '../../../boekhouding-backend/src/utils/diffStates'
import { stripUnknownStateKeys } from '../../../boekhouding-backend/src/utils/sanitizeState'
import { validateState } from '../../../boekhouding-backend/src/utils/validateState'
import { stateUrn, versionHash } from '../../../boekhouding-backend/src/utils/versionHash'

export type State = Record<string, any>
type Hook = (() => void | Promise<void>) | null

export class ApiError extends Error {
  constructor(public status: number) { super(String(status)) }
}
export class SessionExpiredError extends Error {}

const start = () => ({
  state: {} as State,
  revision: 1,
  updatedAt: '2026-11-25T09:00:00.000Z',
  // The number of the newest version, and the hash it was closed with.
  version: 1,
  closedHash: null as string | null,
  // What every closed version holds, by its number.
  closed: new Map<number, State>(),
  // The version of the questionnaire that every save goes on to.
  renewsTo: null as string | null,
  puts: 0,
  gets: 0,
  // Each call that closes a version, by whether content went along to compare.
  closes: [] as ('with content' | 'without content')[],
  failPut: null as (() => Error) | null,
  failGet: null as (() => Error) | null,
  failClose: null as (() => Error) | null,
  // The next save is stored, and its answer never arrives.
  loseAnswer: false,
  // The next save is stored, and its answer is still on its way.
  afterPut: null as Hook,
  afterGet: null as Hook,
  // The next call that closes a version is out, or every one of them.
  duringClose: null as Hook,
  atEveryClose: null as Hook,
  // How long a request takes, on its way there and on its way back.
  delay: null as (() => Promise<void>) | null,
})

export const server = start()

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value))

export function serverHolds(state: State) {
  Object.assign(server, start(), { state: copy(state) })
}

// As the database gives JSON back: the keys by their length, and then by their bytes.
function fromDatabase(value: any): any {
  if (Array.isArray(value)) return value.map(fromDatabase)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1))
    .map(([key, held]) => [key, fromDatabase(held)]))
}

function read(state: State): State {
  const { state: stripped } = stripUnknownStateKeys(copy(state))
  if (!validateState(stripped).valid) throw new ApiError(400)
  return stripped as State
}

export function save(state: State) {
  const previous = server.state
  const next = dropRepeatedAnswers(read(state)).state as State
  if (server.renewsTo) next.metadata.urn = server.renewsTo
  server.state = next
  server.updatedAt = new Date().toISOString()
  if (diffStates(previous, next, 'someone').length === 0
    && versionHash(previous, stateUrn(previous) ?? stateUrn(next)) === versionHash(next)) return

  server.revision++
  // No save goes into the first version either.
  if (server.version === 1 || server.closedHash !== null) {
    server.version++
    server.closedHash = null
  }
}

function close(state?: State) {
  const sent = state && read(state)
  const urn = stateUrn(server.state)
  const held = versionHash(server.state)
  const stateMatches = sent === undefined
    ? null
    : versionHash(sent) === held || (urn === null && versionHash(sent) === versionHash(server.state, stateUrn(sent)))
  const none = { version: null, contentHash: null, closedAt: null, urn: null, currentVersion: server.revision, stateMatches }

  if (stateMatches === false) return { ...none, urn }
  if (server.closedHash !== null && ![held, versionHash(server.state, null)].includes(server.closedHash)) return none
  if (server.closedHash === null) {
    server.closedHash = held
    server.closed.set(server.version, copy(server.state))
  }
  return { ...none, version: server.version, contentHash: server.closedHash, closedAt: '2026-12-23T10:00:00.000Z', urn }
}

function takeHook(name: 'afterPut' | 'duringClose'): Hook {
  const hook = server[name]
  server[name] = null
  return hook
}

export const assessments = {
  get: async () => {
    server.gets++
    await server.delay?.()
    if (server.failGet) throw server.failGet()
    const answer = { currentVersion: server.revision, updatedAt: server.updatedAt, state: fromDatabase(server.state) }
    await server.afterGet?.()
    await server.delay?.()
    return answer
  },
  update: async (_id: string, state: State, { expectedVersion }: { expectedVersion: number }) => {
    await server.delay?.()
    if (server.failPut) throw server.failPut()
    if (expectedVersion !== server.revision) throw new ApiError(409)
    save(state)
    server.puts++
    const answer = { currentVersion: server.revision }
    const lost = server.loseAnswer
    server.loseAnswer = false
    await takeHook('afterPut')?.()
    await server.delay?.()
    if (lost) throw new TypeError('Failed to fetch')
    return answer
  },
  closeVersion: async (_id: string, state?: State) => {
    server.closes.push(state ? 'with content' : 'without content')
    await server.delay?.()
    if (server.failClose) throw server.failClose()
    const answer = close(state)
    await takeHook('duringClose')?.()
    await server.atEveryClose?.()
    await server.delay?.()
    return answer
  },
}
