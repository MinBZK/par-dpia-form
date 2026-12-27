import { randomUUID } from 'node:crypto'
import { and, eq, max, sql } from 'drizzle-orm'
import { assessmentDocumentRows } from '../db/schema.js'
import type { Transaction } from '../utils/versionClosing.js'
import { rowNumbersIn, type StoredDocument } from './documentCodec.js'
import { highestOf } from './rows.js'

/** The numbers that the server gave to rows of this assessment, or which of these it gave. */
export async function issuedAmong(tx: Transaction, assessmentId: string, numbers?: number[]): Promise<Set<number>> {
  if (numbers?.length === 0) return new Set()
  const rows = await tx
    .select({ index: assessmentDocumentRows.rowIndex })
    .from(assessmentDocumentRows)
    .where(and(
      eq(assessmentDocumentRows.assessmentInstanceId, assessmentId),
      // As one parameter, for the same reason as in ownersOf.
      numbers && sql`${assessmentDocumentRows.rowIndex} = any(string_to_array(${numbers.join(',')}, ',')::int[])`,
    ))
  return new Set(rows.map(({ index }) => index))
}

/** The highest number that the server gave to a row of this assessment, or 0. */
export async function highestIssued(tx: Transaction, assessmentId: string): Promise<number> {
  const [{ highest }] = await tx
    .select({ highest: max(assessmentDocumentRows.rowIndex) })
    .from(assessmentDocumentRows)
    .where(eq(assessmentDocumentRows.assessmentInstanceId, assessmentId))
  return highest ?? 0
}

/**
 * For a document that is built anew or emptied: the next one does not know the
 * rows that are gone. Keeps the highest number, so that no new row gets it.
 */
export async function keepHighest(tx: Transaction, assessmentId: string, stored: StoredDocument): Promise<void> {
  const rowIndex = highestOf(rowNumbersIn(stored))
  if (rowIndex <= await highestIssued(tx, assessmentId)) return
  await tx.insert(assessmentDocumentRows).values({ assessmentInstanceId: assessmentId, requestId: randomUUID(), rowIndex })
}
