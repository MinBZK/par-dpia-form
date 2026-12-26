import { and, eq, isNull, sql } from 'drizzle-orm'
import type { db } from '../db/connection.js'
import { assessmentVersions } from '../db/schema.js'
import { stateUrn, versionHash } from './versionHash.js'

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

// Records that a version is closed: the moment, on the clock of the database,
// the hash of its content and the URN that hash is taken under. The caller
// holds the row lock of the assessment and passes the state it read under that
// lock, which for the latest version is its content. A closing that is already
// recorded stays as it is. A caller that has taken the hash of that state
// already passes it along.
export async function recordClosing(tx: Transaction, versionId: string, state: unknown, contentHash = versionHash(state)) {
  const [closed] = await tx
    .update(assessmentVersions)
    .set({ closedAt: sql`now()`, contentHash, contentUrn: stateUrn(state) })
    .where(and(eq(assessmentVersions.id, versionId), isNull(assessmentVersions.closedAt)))
    .returning()
  return closed
}
