import type { InspectedUpdate } from '../documents/browserUpdate.js'

/**
 * The same updates, with those of one author together. People who type at the
 * same moment take turns all the time, and what follows each other of one
 * author is stored as one change.
 *
 * An update never comes before one it builds on. So it could have come in like
 * this too, and the document is the same afterwards.
 */
export function byAuthor<Part extends { userId: string; update: InspectedUpdate }>(parts: Part[]): Part[] {
  const ordered: Part[] = []
  let left = parts
  while (left.length > 0) {
    const [{ userId }] = left
    const later: Part[] = []
    // Per client id from where its items come later.
    const missing = new Map<number, number>()
    for (const part of left) {
      const { clientId, needs } = part.update
      const canGo = part.userId === userId
        && [...needs].every(([client, clock]) => clock <= (missing.get(client) ?? Infinity))
      if (canGo) {
        ordered.push(part)
        continue
      }
      later.push(part)
      if (clientId !== undefined) missing.set(clientId, Math.min(needs.get(clientId)!, missing.get(clientId) ?? Infinity))
    }
    left = later
  }
  return ordered
}
