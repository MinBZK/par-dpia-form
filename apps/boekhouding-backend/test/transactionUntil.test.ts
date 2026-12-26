// What is not stored at the given moment is not stored later either, whatever
// holds it up.
import { beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { setTimeout as sleep } from 'node:timers/promises'
import { db, queryClient } from '../src/db/connection.js'
import { projects } from '../src/db/schema.js'
import { TooLateError, transactionUntil } from '../src/db/transactionUntil.js'
import type { Transaction } from '../src/utils/versionClosing.js'
import { createProject, createUser } from './helpers/fixtures.js'
import { truncateAll } from './helpers/testDb.js'

let projectId: string

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  projectId = (await createProject((await createUser()).id, 'Voor')).id
})

const rename = (tx: Transaction) => tx.update(projects).set({ name: 'Na' }).where(eq(projects.id, projectId))

async function storedName() {
  const [{ name }] = await db.select({ name: projects.name }).from(projects)
  return name
}

const limits = sql`select current_setting('statement_timeout') as statement, current_setting('idle_in_transaction_session_timeout') as idle`

describe('transactionUntil', () => {
  it('stores what is ready in time, and gives back what the work gave', async () => {
    expect(await transactionUntil(performance.now() + 2000, async (tx) => { await rename(tx); return 'klaar' })).toBe('klaar')
    expect(await storedName()).toBe('Na')
  })

  it('sets no limits of its own without a moment', async () => {
    const [ordinary] = await db.execute(limits)
    const [inside] = await transactionUntil(undefined, tx => tx.execute(limits))
    expect(inside).toEqual(ordinary)
  })

  it('leaves the connection the limits it had', async () => {
    const [ordinary] = await db.execute(limits)
    let pid: unknown
    const [inside] = await transactionUntil(performance.now() + 2000, async (tx) => {
      ;[{ pid }] = await tx.execute(sql`select pg_backend_pid() as pid`)
      return tx.execute(limits)
    })
    expect(inside).not.toEqual(ordinary)

    // Every connection of the pool, so the one that was used is among them.
    const seen = await Promise.all(Array.from({ length: queryClient.options.max }, () => db.transaction(async (tx) => {
      const [row] = await tx.execute(sql`select pg_backend_pid() as pid, current_setting('statement_timeout') as statement, current_setting('idle_in_transaction_session_timeout') as idle, pg_sleep(0.05)`)
      return row
    })))
    expect(seen.find(row => row.pid === pid)).toMatchObject(ordinary)
  })

  it('does not start on something that is too late already', async () => {
    let started = false
    await expect(transactionUntil(performance.now(), async () => { started = true })).rejects.toBeInstanceOf(TooLateError)
    expect(started).toBe(false)
  })

  it('stores nothing when the work has taken all the time', async () => {
    await expect(transactionUntil(performance.now() + 200, async (tx) => {
      await rename(tx)
      // Busy: the connection waits for nothing, and the database hears of no delay.
      const until = performance.now() + 100
      while (performance.now() < until) await tx.execute(sql`select 1`)
      await sleep(110)
    })).rejects.toBeInstanceOf(TooLateError)
    expect(await storedName()).toBe('Voor')
  })

  it('has the database end it when the process stops halfway, which lets go of its locks', async () => {
    let goOn = () => {}
    const halted = new Promise<void>((resolve) => { goOn = resolve })
    await expect(transactionUntil(performance.now() + 200, async (tx) => {
      await rename(tx)
      await halted
    })).rejects.toMatchObject({ code: '25P03' })

    await db.update(projects).set({ name: 'Van een ander' })
    goOn()
    await sleep(50)
    expect(await storedName()).toBe('Van een ander')
  })

  it('does not wait longer for a lock', async () => {
    let release = () => {}
    const released = new Promise<void>((resolve) => { release = resolve })
    const holder = db.transaction(async (tx) => {
      await tx.select().from(projects).for('update')
      await released
    })
    await sleep(50)
    const from = performance.now()
    await expect(transactionUntil(from + 200, rename)).rejects.toMatchObject({ cause: { code: '57014' } })
    expect(performance.now() - from).toBeLessThan(1500)
    release()
    await holder
    expect(await storedName()).toBe('Voor')
  })
})
