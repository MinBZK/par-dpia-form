import { and, eq, gt, sql } from 'drizzle-orm'
import type { db } from '../db/connection.js'
import { assessmentDocumentClients } from '../db/schema.js'
import type { Transaction } from '../utils/versionClosing.js'
import { DocumentRefusal } from './refusals.js'

// Each page that opens the document and writes in it takes one. This is a page
// every minute and a half, all day and all night.
export const MAX_NEW_CLIENTS_PER_DAY = 1_000

type Executor = Pick<typeof db, 'select' | 'insert' | '$count'>

/** Which user each of these client ids belongs to. An id that belongs to nobody is left out. */
export async function ownersOf(
  executor: Pick<Executor, 'select'>,
  assessmentId: string,
  clientIds: Iterable<number>,
): Promise<Map<number, string>> {
  const asked = [...new Set(clientIds)]
  if (asked.length === 0) return new Map()
  const rows = await executor
    .select({ clientId: assessmentDocumentClients.clientId, userId: assessmentDocumentClients.userId })
    .from(assessmentDocumentClients)
    .where(and(
      eq(assessmentDocumentClients.assessmentInstanceId, assessmentId),
      // As one parameter: a state vector can name more of them than a query has room for.
      sql`${assessmentDocumentClients.clientId} = any(string_to_array(${asked.join(',')}, ',')::bigint[])`,
    ))
  return new Map(rows.map(({ clientId, userId }) => [clientId, userId]))
}

/**
 * Makes a client id that of this user, the first time it is seen. From then on
 * nobody else writes under it. Throws a DocumentRefusal when it belongs to
 * someone else. Needs no lock on the assessment.
 */
export async function bindClient(
  executor: Executor,
  { assessmentId, userId, clientId }: { assessmentId: string; userId: string; clientId: number },
): Promise<void> {
  let owner = (await ownersOf(executor, assessmentId, [clientId])).get(clientId)
  if (owner === undefined) {
    const isNew = await executor.$count(assessmentDocumentClients, and(
      eq(assessmentDocumentClients.assessmentInstanceId, assessmentId),
      eq(assessmentDocumentClients.userId, userId),
      gt(assessmentDocumentClients.createdAt, sql`now() - interval '1 day'`),
    ))
    if (isNew >= MAX_NEW_CLIENTS_PER_DAY) throw new DocumentRefusal('update-refused', 'clients')
    await executor
      .insert(assessmentDocumentClients)
      .values({ assessmentInstanceId: assessmentId, clientId, userId })
      .onConflictDoNothing()
    // Read again: someone else can have been first.
    owner = (await ownersOf(executor, assessmentId, [clientId])).get(clientId)
  }
  if (owner !== userId) throw new DocumentRefusal('client-id')
}

/** For a document that is built anew or emptied: none of the ids occur in it any more. */
export async function forgetClients(tx: Transaction, assessmentId: string): Promise<void> {
  await tx.delete(assessmentDocumentClients).where(eq(assessmentDocumentClients.assessmentInstanceId, assessmentId))
}
