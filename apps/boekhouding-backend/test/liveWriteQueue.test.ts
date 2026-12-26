// When the queue of an assessment is stored, and when it is given up. What
// storing does is tested in liveRoad.test.ts, with a database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWriteQueue, type Waiting } from '../src/live/writeQueue.js'

interface Part extends Waiting {
  name: string
}

interface Store {
  at: number
  assessmentId: string
  names: string
  /** How much time it gets. */
  left: number
  /** Without the parts with these names, which have to be tried again. */
  finish: (...left: string[]) => void
  fail: (error: Error) => void
}

let stores: Store[]
let givenUp: string[]
let failures: unknown[]
/** What a store throws before it does anything. */
let thrown: Error | undefined
let queue: ReturnType<typeof createWriteQueue<Part>>
let start: number
/** Whether each store waits for the test to finish it. */
let isHeld: boolean

const now = () => Math.round(performance.now() - start)
const [sam, noor] = [{}, {}]
const part = (name: string, more: Partial<Part> = {}): Part => ({ name, sender: sam, size: 10, arrivedAt: performance.now(), ...more })
const summary = () => stores.map(({ at, names }) => `${at}: ${names}`)
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  start = performance.now()
  stores = []
  givenUp = []
  failures = []
  thrown = undefined
  isHeld = false
  queue = createWriteQueue<Part>({
    intervalMs: 1000,
    giveUpMs: 4000,
    maxSize: 100,
    store: (assessmentId, parts, until) => {
      if (thrown) throw thrown
      return new Promise((resolve, reject) => {
        const finish = (...left: string[]) => resolve(parts.filter(({ name }) => left.includes(name)))
        stores.push({ at: now(), assessmentId, names: parts.map(({ name }) => name).join(' '), left: Math.round(until - performance.now()), finish, fail: reject })
        if (!isHeld) finish()
      })
    },
    onFailure: error => failures.push(error),
    onGiveUp: (assessmentId, parts) => givenUp.push(`${now()}: ${assessmentId} ${parts.map(({ name }) => name).join(' ')}`),
  })
})

afterEach(() => { vi.useRealTimers() })

describe('when the queue is stored', () => {
  it('is at once for the first part, and then once per interval with all that came in', async () => {
    for (let n = 0; n < 25; n++) {
      queue.add('a', part(`${n}`))
      await pass(100)
    }
    await pass(5000)
    expect(summary()).toEqual(['0: 0', '1000: 1 2 3 4 5 6 7 8 9', '2000: 10 11 12 13 14 15 16 17 18 19', '3000: 20 21 22 23 24'])
  })

  it('is at once again after a pause, and nothing runs while nobody types', async () => {
    queue.add('a', part('een'))
    await pass(1000)
    expect(vi.getTimerCount()).toBe(0)
    await pass(200)
    queue.add('a', part('twee'))
    expect(summary()).toEqual(['0: een', '1200: twee'])
  })

  it('never goes twice at the same time for one assessment, and goes on at once after a slow one', async () => {
    isHeld = true
    queue.add('a', part('een'))
    await pass(100)
    queue.add('a', part('twee'))
    await pass(1900)
    expect(summary()).toEqual(['0: een'])
    stores[0].finish()
    await pass(1)
    expect(summary()).toEqual(['0: een', '2000: twee'])
  })

  it('takes everything that waits, however much one sender puts in between', async () => {
    isHeld = true
    queue.add('a', part('eerst', { size: 1 }))
    for (let n = 0; n < 40; n++) queue.add('a', part(n % 10 === 9 ? 'collega' : 'onzin', { size: 1 }))
    stores[0].finish()
    await pass(1000)
    stores[1].finish()
    await pass(1000)
    expect(stores.map(({ at }) => at)).toEqual([0, 1000])
    expect(stores[1].names.match(/collega/g)).toHaveLength(4)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not wait for another assessment', async () => {
    isHeld = true
    queue.add('a', part('een'))
    queue.add('b', part('twee'))
    expect(stores.map(({ assessmentId }) => assessmentId)).toEqual(['a', 'b'])
  })
})

describe('what is not stored', () => {
  it('is tried again with what came in meanwhile, and gets the time that is left', async () => {
    isHeld = true
    queue.add('a', part('een'))
    await pass(300)
    queue.add('a', part('twee'))
    stores[0].finish('een')
    await pass(700)
    stores[1].finish()
    await pass(5000)
    expect(summary()).toEqual(['0: een', '1000: een twee'])
    expect(stores.map(({ left }) => left)).toEqual([4000, 3000])
    expect(givenUp).toEqual([])
  })

  it('is given up when it has waited too long, with all that came after it from the same sender', async () => {
    isHeld = true
    queue.add('a', part('een', { arrivedAt: performance.now() - 500 }))
    queue.add('a', part('van noor', { sender: noor }))
    for (let n = 1; n < 4; n++) {
      stores[n - 1].finish('een', 'nog 1', 'nog 2')
      await pass(1000)
      queue.add('a', part(`nog ${n}`))
    }
    await pass(1000)
    expect(givenUp).toEqual(['3500: a een nog 1 nog 2 nog 3'])
    expect(summary()).toEqual(['0: een', '1000: een van noor', '2000: een nog 1', '3000: een nog 1 nog 2'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts from when it came in, also behind what came in later', async () => {
    isHeld = true
    queue.add('a', part('van noor', { sender: noor }))
    // Something had to be looked up first for this one.
    queue.add('a', part('eerder', { arrivedAt: start - 3500 }))
    await pass(500)
    expect(givenUp).toEqual(['500: a eerder'])
    // It was not in the store that is under way, so that one goes on.
    await pass(1000)
    expect(stores).toHaveLength(1)
    stores[0].finish()
    await pass(1000)
    expect(vi.getTimerCount()).toBe(0)

    queue.add('a', part('een', { sender: noor }))
    queue.add('a', part('twee', { sender: noor }))
    queue.add('a', part('weer eerder', { arrivedAt: performance.now() - 2000 }))
    stores[1].finish()
    await pass(1000)
    expect(stores[2]).toMatchObject({ names: 'twee weer eerder', left: 1000 })
    stores[2].finish()
    await pass(5000)
    expect(givenUp).toHaveLength(1)
  })

  it('is given up at once when its time was up before it came in the queue', async () => {
    isHeld = true
    const delays = vi.spyOn(globalThis, 'setTimeout')
    queue.add('a', part('te laat', { arrivedAt: performance.now() - 5000 }))
    await pass(0)
    expect(givenUp).toEqual(['0: a te laat'])
    await pass(2000)
    queue.add('a', part('een'))
    await pass(2000)
    stores[1].finish()
    await pass(1000)
    for (const [, delay] of delays.mock.calls) expect(delay).toBeGreaterThanOrEqual(0)
  })

  it('does not take the text of a colleague along when it is given up', async () => {
    isHeld = true
    queue.add('a', part('een'))
    await pass(2000)
    queue.add('a', part('van noor', { sender: noor }))
    // The first store hangs until its time is up.
    await pass(2001)
    expect(givenUp).toEqual(['4000: a een'])
    expect(stores[1]).toMatchObject({ at: 4001, names: 'van noor', left: 1999 })
    // It comes back after all, with a colleague waiting.
    stores[0].finish()
    await pass(500)
    stores[1].finish()
    await pass(1000)
    expect(givenUp).toHaveLength(1)
    expect(stores).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is everything when the store rejects', async () => {
    isHeld = true
    queue.add('a', part('een'))
    stores[0].fail(new Error('kapot'))
    await pass(500)
    queue.add('a', part('twee'))
    await pass(500)
    stores[1].finish()
    await pass(1000)
    expect(summary()).toEqual(['0: een', '1000: een twee'])
    expect(failures).toEqual([new Error('kapot')])
    expect(givenUp).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is everything when the store throws right away, also for who waits for it', async () => {
    thrown = new Error('meteen kapot')
    queue.add('a', part('een'))
    await queue.settle('a')
    expect(failures).toEqual([thrown, thrown])
    thrown = undefined
    await pass(1000)
    expect(summary()).toEqual(['1000: een'])
    await pass(1000)
    expect(givenUp).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves no error behind of a store that fails after its time was up', async () => {
    isHeld = true
    queue.add('a', part('een'))
    await pass(4000)
    stores[0].fail(new Error('te laat'))
    await pass(1000)
    expect(givenUp).toEqual(['4000: a een'])
    expect(failures).toEqual([new Error('te laat')])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('holds up nothing of another assessment', async () => {
    isHeld = true
    queue.add('a', part('een'))
    queue.add('b', part('elders'))
    stores[1].finish()
    await pass(1000)
    queue.add('b', part('weer elders'))
    expect(summary()).toEqual(['0: een', '0: elders', '1000: weer elders'])
  })
})

describe('the room there is', () => {
  it('is per assessment, and comes back when parts are stored', async () => {
    isHeld = true
    expect(queue.add('a', part('een', { size: 60 }))).toBe(true)
    expect(queue.add('a', part('te veel', { size: 41 }))).toBe(false)
    expect(queue.add('b', part('elders', { size: 100 }))).toBe(true)
    expect(queue.add('a', part('twee', { size: 40 }))).toBe(true)
    stores[0].finish()
    await pass(1000)
    expect(stores.at(-1)).toMatchObject({ names: 'twee' })
    expect(queue.add('a', part('drie', { size: 60 }))).toBe(true)
  })

  it('leaves nothing behind of a part that never fits', () => {
    expect(queue.add('a', part('reus', { size: 101 }))).toBe(false)
    expect(stores).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('settle', () => {
  it('stores what waits without waiting for its turn, and keeps the pause after it', async () => {
    queue.add('a', part('een'))
    await pass(100)
    queue.add('a', part('twee'))
    await queue.settle('a')
    expect(summary()).toEqual(['0: een', '100: twee'])
    queue.add('a', part('drie'))
    await pass(999)
    expect(stores).toHaveLength(2)
    await pass(1)
    expect(summary()[2]).toBe('1100: drie')
  })

  it('waits for a store that is under way, and then for the rest', async () => {
    isHeld = true
    for (const name of ['een', 'twee', 'drie']) queue.add('a', part(name))
    let isSettled = false
    const settled = queue.settle('a').then(() => { isSettled = true })
    for (const names of ['een', 'twee drie']) {
      expect(isSettled).toBe(false)
      expect(stores.at(-1)!.names).toBe(names)
      stores.at(-1)!.finish()
      await pass(0)
    }
    await settled
    expect(stores.every(({ at }) => at === 0)).toBe(true)
  })

  it('does not wait for what comes in after it', async () => {
    isHeld = true
    queue.add('a', part('een'))
    const settled = queue.settle('a')
    queue.add('a', part('twee'))
    stores[0].finish()
    await settled
    expect(stores).toHaveLength(1)
  })

  it('tries once when that fails, and never waits longer than the time there is', async () => {
    isHeld = true
    queue.add('a', part('een'))
    stores[0].finish('een')
    await pass(100)
    const first = queue.settle('a')
    await pass(0)
    stores[1].finish('een')
    await first
    expect(stores).toHaveLength(2)

    const second = queue.settle('a')
    await pass(3900)
    await second
    expect(givenUp).toEqual(['4000: a een'])
    expect(stores).toHaveLength(3)
  })

  it('does try what came in after a store that fails had begun', async () => {
    isHeld = true
    queue.add('a', part('een'))
    queue.add('a', part('van noor', { sender: noor }))
    const settled = queue.settle('a')
    stores[0].finish('een')
    await pass(0)
    expect(stores[1].names).toBe('een van noor')
    stores[1].finish('een')
    await settled
  })

  it('has nothing to do where nothing waits', async () => {
    await queue.settle('a')
    queue.add('a', part('een'))
    await pass(10)
    await queue.settle('a')
    expect(stores).toHaveLength(1)
  })
})

it('stores everything when it closes, and leaves no timer behind', async () => {
  isHeld = true
  for (const [assessmentId, name] of [['a', 'een'], ['a', 'twee'], ['b', 'drie']]) queue.add(assessmentId, part(name))
  const closed = queue.close()
  stores[1].finish('drie')
  stores[0].finish()
  await pass(0)
  expect(summary()).toEqual(['0: een', '0: drie', '0: drie', '0: twee'])
  stores[2].finish('drie')
  stores[3].finish()
  await closed
  expect(vi.getTimerCount()).toBe(0)
})

it('lets go of what failed when it closes, also when that is being tried again', async () => {
  isHeld = true
  queue.add('a', part('een'))
  queue.add('b', part('twee'))
  const closed = queue.close()
  stores[0].finish('een')
  await pass(0)
  stores[2].finish('een')
  await pass(1000)
  expect(summary()).toEqual(['0: een', '0: twee', '0: een', '1000: een'])
  stores[1].finish()
  await closed
  stores[3].finish('een')
  await pass(5000)
  expect(stores).toHaveLength(4)
  expect(givenUp).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})
