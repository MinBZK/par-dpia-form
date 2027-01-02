import { describe, it, expect, afterEach, vi } from 'vitest'
import { getEventListeners } from 'node:events'
import {
  giveRebuildTurn, RebuildAbandoned, RebuildQueueFull, RebuildsBusy, rebuildTurns, takeRebuildTurn,
} from '../../src/utils/rebuildTurns.js'

// Whether a promise has settled by now. What settles it runs in microtasks,
// which are done after one round of the event loop.
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false
  const mark = () => { done = true }
  promise.then(mark, mark)
  await new Promise(resolve => setImmediate(resolve))
  return done
}

describe('rebuildTurns', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetModules()
    vi.doUnmock('../../src/config.js')
  })

  it.each([[1, 1], [3, 1], [7, 1], [8, 2], [9, 2], [20, 5]])('lets a quarter of a pool of %i rebuild at once, and at least one: %i', async (pool, atOnce) => {
    vi.resetModules()
    vi.doMock('../../src/config.js', () => ({ config: { db: { max: pool } } }))

    expect((await import('../../src/utils/rebuildTurns.js')).rebuildTurns.atOnce).toBe(atOnce)
  })

  it('waits ten seconds for a turn', () => {
    expect(rebuildTurns.maxWaitMs).toBe(10_000)
  })

  it('lets one user have four rebuilds waiting', () => {
    expect(rebuildTurns.waitingPerUser).toBe(4)
  })

  it('gives a turn at once while fewer rebuilds run than may', async () => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(2)

    await takeRebuildTurn('sam')
    await takeRebuildTurn('noor')

    giveRebuildTurn('sam')
    giveRebuildTurn('noor')
  })

  it('makes a rebuild beyond that wait until a turn is given back, the one that waited longest first', async () => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
    await takeRebuildTurn('sam')
    const second = takeRebuildTurn('noor')
    const third = takeRebuildTurn('kim')

    expect(await settled(second)).toBe(false)

    giveRebuildTurn('sam')
    await second
    expect(await settled(third)).toBe(false)

    giveRebuildTurn('noor')
    await third
    giveRebuildTurn('kim')

    // Every turn is back: the next one is given at once.
    await takeRebuildTurn('sam')
    giveRebuildTurn('sam')
  })

  it('gives one user one turn at a time, also while another turn is free', async () => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(2)
    await takeRebuildTurn('sam')
    const again = takeRebuildTurn('sam')

    expect(await settled(again)).toBe(false)
    // The free turn is there for somebody else, and stays free when it comes
    // back while sam still holds one.
    await takeRebuildTurn('noor')
    giveRebuildTurn('noor')
    expect(await settled(again)).toBe(false)

    giveRebuildTurn('sam')
    await again
    giveRebuildTurn('sam')
  })

  it('gives the turn that comes back to the user whose last turn is longest ago, and not to who asked most', async () => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
    const order: string[] = []
    await takeRebuildTurn('sam')
    const waiting = [
      takeRebuildTurn('sam').then(() => order.push('sam 2')),
      takeRebuildTurn('sam').then(() => order.push('sam 3')),
      takeRebuildTurn('noor').then(() => order.push('noor 1')),
      takeRebuildTurn('kim').then(() => order.push('kim 1')),
      takeRebuildTurn('noor').then(() => order.push('noor 2')),
    ]

    for (const user of ['sam', 'noor', 'kim', 'sam', 'noor', 'sam']) {
      giveRebuildTurn(user)
      await new Promise(resolve => setImmediate(resolve))
    }
    await Promise.all(waiting)

    expect(order).toEqual(['noor 1', 'kim 1', 'sam 2', 'noor 2', 'sam 3'])
  })

  it('starts a user that neither holds a turn nor waits for one anew, behind who waits already', async () => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
    const order: string[] = []
    // Sam had a turn, and nothing of sam is left. Lena came after that turn
    // came back, and sam comes after lena.
    await takeRebuildTurn('sam')
    giveRebuildTurn('sam')
    await takeRebuildTurn('kim')
    const noor = takeRebuildTurn('noor')
    giveRebuildTurn('kim')
    await noor
    const waiting = [
      takeRebuildTurn('lena').then(() => order.push('lena')),
      takeRebuildTurn('sam').then(() => order.push('sam')),
    ]

    for (const user of ['noor', 'lena', 'sam']) {
      giveRebuildTurn(user)
      await new Promise(resolve => setImmediate(resolve))
    }
    await Promise.all(waiting)

    expect(order).toEqual(['lena', 'sam'])
  })

  // Colleagues who each read one version after another come back the moment
  // their rebuild is done.
  it.each([
    { colleagues: 2, atOnce: 1 },
    { colleagues: 4, atOnce: 2 },
  ])('serves a waiting rebuild within one round of $colleagues colleagues who each read one version after another, $atOnce at once', async ({ colleagues, atOnce }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(atOnce)
    const REBUILD_MS = 100
    const names = Array.from({ length: colleagues }, (_, nr) => `colleague ${nr + 1}`)
    const had = new Map<string, number>()
    // Resolves to the most turns one colleague had when this rebuild began.
    const rebuild = async (user: string) => {
      await takeRebuildTurn(user)
      const before = Math.max(...names.map(name => had.get(name) ?? 0))
      had.set(user, (had.get(user) ?? 0) + 1)
      await new Promise(resolve => setTimeout(resolve, REBUILD_MS))
      giveRebuildTurn(user)
      return before
    }
    let reading = true
    const readOn = async (user: string) => {
      while (reading) await rebuild(user)
    }

    const running = rebuild('sam')
    const waited = rebuild('sam')
    waited.catch(() => {})
    const others = names.map(readOn)
    await vi.advanceTimersByTimeAsync(rebuildTurns.maxWaitMs)

    expect(await waited).toBeLessThanOrEqual(1)

    reading = false
    await vi.advanceTimersByTimeAsync(REBUILD_MS * (colleagues + 1))
    await Promise.all([running, ...others])
  })

  it('refuses at once a rebuild of a user who has four waiting, and takes one again when a place came free', async () => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
    await takeRebuildTurn('sam')
    const four = [1, 2, 3, 4].map(() => takeRebuildTurn('sam'))

    await expect(takeRebuildTurn('sam')).rejects.toBeInstanceOf(RebuildQueueFull)
    // Somebody else still gets a place, and the next turn.
    const other = takeRebuildTurn('noor')

    giveRebuildTurn('sam')
    await other
    giveRebuildTurn('noor')
    await four[0]
    const fifth = takeRebuildTurn('sam')
    for (const turn of [...four.slice(1), fifth]) {
      giveRebuildTurn('sam')
      await turn
    }
    giveRebuildTurn('sam')
  })

  it('refuses a rebuild whose turn did not come in time, and keeps no place for it', async () => {
    vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
    const maxWait = vi.spyOn(rebuildTurns, 'maxWaitMs', 'get').mockReturnValue(20)
    await takeRebuildTurn('sam')
    const late = takeRebuildTurn('noor')
    const alsoLate = takeRebuildTurn('noor')
    maxWait.mockReturnValue(10_000)
    const behind = takeRebuildTurn('kim')

    await expect(late).rejects.toBeInstanceOf(RebuildsBusy)
    await expect(alsoLate).rejects.toBeInstanceOf(RebuildsBusy)

    // The turn that comes back goes to the rebuild that still waits.
    giveRebuildTurn('sam')
    await behind
    giveRebuildTurn('kim')
    await takeRebuildTurn('noor')
    giveRebuildTurn('noor')
  })

  describe('of a client that has gone', () => {
    it('refuses a rebuild whose client had gone before it asked, and takes no turn for it', async () => {
      vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)

      await expect(takeRebuildTurn('sam', AbortSignal.abort())).rejects.toBeInstanceOf(RebuildAbandoned)

      await takeRebuildTurn('noor')
      giveRebuildTurn('noor')
    })

    it('takes a rebuild out of the queue the moment its client goes: the turn goes to the next', async () => {
      vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
      const client = new AbortController()
      await takeRebuildTurn('sam')
      const gone = takeRebuildTurn('noor', client.signal)
      const stays = takeRebuildTurn('kim', new AbortController().signal)

      client.abort()

      await expect(gone).rejects.toBeInstanceOf(RebuildAbandoned)
      giveRebuildTurn('sam')
      await stays
      giveRebuildTurn('kim')
    })

    it('keeps the turn of a user whose other rebuild was left by its client', async () => {
      vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
      const client = new AbortController()
      await takeRebuildTurn('sam')
      const gone = takeRebuildTurn('sam', client.signal)
      const other = takeRebuildTurn('noor')

      client.abort()
      await expect(gone).rejects.toBeInstanceOf(RebuildAbandoned)

      // Sam still holds the only turn.
      expect(await settled(other)).toBe(false)
      giveRebuildTurn('sam')
      await other
      giveRebuildTurn('noor')
    })

    it('starts a user anew whose only rebuild left the queue', async () => {
      vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
      const order: string[] = []
      const client = new AbortController()
      await takeRebuildTurn('kim')
      const gone = takeRebuildTurn('sam', client.signal)
      client.abort()
      await expect(gone).rejects.toBeInstanceOf(RebuildAbandoned)
      // Two turns came back when sam comes again, after noor.
      giveRebuildTurn('kim')
      await takeRebuildTurn('noor')
      giveRebuildTurn('noor')
      await takeRebuildTurn('kim')
      const waiting = [
        takeRebuildTurn('noor').then(() => order.push('noor')),
        takeRebuildTurn('sam').then(() => order.push('sam')),
      ]

      for (const user of ['kim', 'noor', 'sam']) {
        giveRebuildTurn(user)
        await new Promise(resolve => setImmediate(resolve))
      }
      await Promise.all(waiting)

      expect(order).toEqual(['noor', 'sam'])
    })

    it('keeps the place of a user of whom one rebuild left the queue and another still waits', async () => {
      vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
      const order: string[] = []
      const client = new AbortController()
      await takeRebuildTurn('kim')
      const lena = takeRebuildTurn('lena')
      const gone = takeRebuildTurn('sam', client.signal)
      giveRebuildTurn('kim')
      await lena
      // Noor came after sam, and this rebuild of sam after that of noor.
      const waiting = [
        takeRebuildTurn('noor').then(() => order.push('noor')),
        takeRebuildTurn('sam').then(() => order.push('sam')),
      ]
      client.abort()
      await expect(gone).rejects.toBeInstanceOf(RebuildAbandoned)

      for (const user of ['lena', 'sam', 'noor']) {
        giveRebuildTurn(user)
        await new Promise(resolve => setImmediate(resolve))
      }
      await Promise.all(waiting)

      expect(order).toEqual(['sam', 'noor'])
    })

    it('does not time out a rebuild that got its turn: who waits behind it keeps its place', async () => {
      vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
      const maxWait = vi.spyOn(rebuildTurns, 'maxWaitMs', 'get').mockReturnValue(20)
      await takeRebuildTurn('sam')
      const soon = takeRebuildTurn('noor')
      maxWait.mockReturnValue(10_000)
      const behind = takeRebuildTurn('kim')

      giveRebuildTurn('sam')
      await soon
      await new Promise(resolve => setTimeout(resolve, 40))
      giveRebuildTurn('noor')

      expect(await settled(behind)).toBe(true)
      giveRebuildTurn('kim')
    })

    it.each([
      ['got its turn', () => giveRebuildTurn('sam')],
      ['waited too long', () => new Promise(resolve => setTimeout(resolve, 40))],
    ])('listens no longer to the client of a rebuild that %s', async (_what, pass) => {
      vi.spyOn(rebuildTurns, 'atOnce', 'get').mockReturnValue(1)
      vi.spyOn(rebuildTurns, 'maxWaitMs', 'get').mockReturnValue(20)
      const client = new AbortController()
      await takeRebuildTurn('sam')
      const turn = takeRebuildTurn('noor', client.signal).then(() => 'turn', () => 'none')
      expect(getEventListeners(client.signal, 'abort')).toHaveLength(1)

      await pass()
      const outcome = await turn

      expect(getEventListeners(client.signal, 'abort')).toHaveLength(0)
      giveRebuildTurn(outcome === 'turn' ? 'noor' : 'sam')
    })
  })
})
