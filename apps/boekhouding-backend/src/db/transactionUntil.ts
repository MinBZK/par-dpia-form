import { sql } from 'drizzle-orm'
import type { Transaction } from '../utils/versionClosing.js'
import { db } from './connection.js'

/** The moment came before the transaction was through. Nothing of it is stored. */
export class TooLateError extends Error {
  constructor() {
    super('Not stored in time')
    this.name = 'TooLateError'
  }
}

/**
 * A transaction that does not commit after `until`, a moment of
 * performance.now(). The database holds to it too, so a process that stops
 * halfway and goes on later stores nothing either. Without `until` an ordinary
 * transaction.
 */
export function transactionUntil<Result>(
  until: number | undefined,
  work: (tx: Transaction) => Promise<Result>,
): Promise<Result> {
  return db.transaction(async (tx) => {
    if (until === undefined) return work(tx)
    const limit = async () => {
      const left = Math.floor(until - performance.now())
      if (left < 1) throw new TooLateError()
      // The second one is for the time until the next statement comes, which
      // can be the commit.
      await tx.execute(sql`select
        set_config('statement_timeout', ${String(left)}, true),
        set_config('idle_in_transaction_session_timeout', ${String(left)}, true)`)
    }
    await limit()
    const result = await work(tx)
    await limit()
    return result
  })
}
