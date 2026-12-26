import { assessmentTypeEnum } from '../db/schema.js'

const NAMESPACES: readonly unknown[] = assessmentTypeEnum.enumValues
const MAX_POSITION_LENGTH = 255

// A task id, and a task id with the index of one instance of a repeatable
// task. These are the shapes schemas/assessment-output.v2.schema.json gives
// metadata.completedTasks and an answer key. A test holds the two together.
export const SECTION_PATTERN = /^[0-9]+(\.[A-Za-z0-9-]+){0,31}$/
export const FIELD_PATTERN = /^[0-9]+(\.[A-Za-z0-9-]+){0,31}(\[(0|[1-9][0-9]{0,8})\])?$/

export interface PresenceUser {
  id: string
  name: string
}

/**
 * Which person a Yjs client id belongs to, for one document, from first use
 * until the document closes. A connection that goes does not release its id,
 * so nobody else can take it meanwhile. A tab of the frontend comes back under
 * a new id.
 */
export interface PresenceRegistry {
  owners: Map<number, string>
  // Per person, in order of last use.
  clients: Map<string, Set<number>>
}

export function createPresenceRegistry(): PresenceRegistry {
  return { owners: new Map(), clients: new Map() }
}

/** What one connection did with presence so far. */
export interface PresenceConnection {
  /** The one Yjs client id this connection speaks for: the first it used. */
  clientId?: number
  windowStart: number
  updates: number
}

export interface PresenceLimits {
  /** Client ids remembered per person and document. */
  maxClientsPerUser: number
  /** Awareness updates of one connection per window. */
  maxUpdates: number
  windowMs: number
}

function claim(registry: PresenceRegistry, clientId: number, userId: string, maxClientsPerUser: number) {
  let own = registry.clients.get(userId)
  if (!own) {
    own = new Set()
    registry.clients.set(userId, own)
  }
  own.delete(clientId)
  own.add(clientId)
  registry.owners.set(clientId, userId)

  // Every visit to the page is a new client id. Past the bound the id this
  // person used longest ago is forgotten, so only their own old tab can lose
  // its place, and never a colleague.
  if (own.size > maxClientsPerUser) {
    const oldest = own.values().next().value as number
    own.delete(oldest)
    registry.owners.delete(oldest)
  }
}

function position(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && value.length <= MAX_POSITION_LENGTH && pattern.test(value) ? value : null
}

/**
 * Rewrite an inbound awareness update in place to what its sender may say:
 * only about the one client id of this connection, and only a position. Who
 * the sender is comes from the login, never from the update. Whatever is taken
 * out is dropped silently: a browser also sends a removal for a colleague it
 * has not heard from for 30 seconds.
 *
 * `states` and `removedClients` are the ones Hocuspocus applies afterwards. An
 * id that was not in the update must never be added to either.
 */
export function filterPresence(
  registry: PresenceRegistry,
  user: PresenceUser,
  connection: PresenceConnection,
  limits: PresenceLimits,
  states: Map<number, unknown>,
  removedClients: Set<number>,
  now: number = Date.now(),
): void {
  if (now - connection.windowStart >= limits.windowMs) {
    connection.windowStart = now
    connection.updates = 0
  }
  connection.updates += 1
  if (connection.updates > limits.maxUpdates) {
    states.clear()
    removedClients.clear()
    return
  }

  for (const clientId of removedClients) {
    if (clientId !== connection.clientId || registry.owners.get(clientId) !== user.id) removedClients.delete(clientId)
  }

  for (const [clientId, state] of states) {
    const owner = registry.owners.get(clientId)
    const free = owner === undefined || owner === user.id
    if (free && connection.clientId === undefined) connection.clientId = clientId
    if (!free || clientId !== connection.clientId) {
      states.delete(clientId)
      continue
    }

    claim(registry, clientId, user.id, limits.maxClientsPerUser)

    // The state is whatever JSON the client sent, a number or a string too.
    const { namespace, section, field } = state as Record<string, unknown>
    states.set(clientId, {
      user: { id: user.id, name: user.name },
      namespace: NAMESPACES.includes(namespace) ? namespace : null,
      section: position(section, SECTION_PATTERN),
      field: position(field, FIELD_PATTERN),
    })
  }
}
