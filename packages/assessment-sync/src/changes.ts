import type * as Y from 'yjs'
import { isAnswerKey, isTaskId, parseAnswerAddress, parseInstanceAddress } from './address.js'
import { compare } from './json.js'
import { ROOT, TEXT_PREFIX } from './layout.js'
import type { DocChanges } from './types.js'

/**
 * What a transaction touched, by address. Works for local and remote
 * transactions, during `afterTransaction` or later.
 */
export function changesOf(transaction: Y.Transaction): DocChanges {
  // Keyed by the type's entry map and not by the type: Doc.get replaces the
  // placeholder of a root that arrived in an update with a typed object, which
  // takes over that same map. `transaction.changed` may still hold the placeholder.
  const names = new Map<unknown, string>()
  for (const [name, type] of transaction.doc.share) names.set(type._map, name)

  const changes: DocChanges = {
    answers: new Set(),
    instances: new Set(),
    completed: new Set(),
    meta: new Set(),
    prescan: new Set(),
    foreign: [],
  }
  const known: Record<string, { into: Set<string>; accepts: (key: string) => boolean }> = {
    [ROOT.answers]: { into: changes.answers, accepts: (key) => parseAnswerAddress(key) !== null },
    [ROOT.instances]: { into: changes.instances, accepts: (key) => parseInstanceAddress(key) !== null },
    [ROOT.completed]: { into: changes.completed, accepts: isTaskId },
    [ROOT.meta]: { into: changes.meta, accepts: () => true },
    [ROOT.prescan]: { into: changes.prescan, accepts: isAnswerKey },
  }

  for (const [type, keys] of transaction.changed) {
    const name = names.get(type._map)
    if (name === undefined) {
      changes.foreign.push('nested type')
      continue
    }
    const address = name.startsWith(TEXT_PREFIX) ? name.slice(TEXT_PREFIX.length) : null
    const map = Object.hasOwn(known, name) ? known[name] : undefined
    for (const key of keys) {
      if (address !== null && key === null && parseAnswerAddress(address) !== null) changes.answers.add(address)
      else if (map !== undefined && key !== null && map.accepts(key)) map.into.add(key)
      else changes.foreign.push(key === null ? name : `${name}#${key}`)
    }
  }
  changes.foreign.sort(compare)
  return changes
}
