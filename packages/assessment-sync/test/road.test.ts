import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { holds } from './helpers/property.js'
import { play, playFailing, playStop, stepsWith } from './helpers/run.js'
import type { Beat, Turn, Weights } from './helpers/run.js'

const road: Weights = { type: 6, together: 6, choose: 1, carry: 6, hear: 6, flush: 3, wait: 6, deliver: 5, relay: 2 }

type Scenario = [name: string, more: Weights, rooms?: number, users?: string[]]
const three = ['sam', 'noor', 'kim']

describe('on the road nothing is lost or doubled either, and everyone ends the same', () => {
  const scenarios: Scenario[] = [
    ['typing over one server', {}],
    ['typing over two servers', {}, 2, ['sam', 'noor', 'kim', 'bo']],
    ['roads that break and come back', { cut: 3, connect: 3, lose: 2 }],
    ['a server that stops, with nothing or a part of it stored', { crash: 2, connect: 4 }],
    ['a server that stops, and tabs that are closed', { crash: 2, connect: 4, close: 1 }, 1, three],
    [
      'connections that are left behind while the server still reads them',
      { leaveBehind: 3, haunt: 4, connect: 4, crash: 1, close: 1 },
      1,
      three,
    ],
    [
      'the same with refusals and reloads',
      { leaveBehind: 4, haunt: 5, connect: 6, crash: 2, reload: 2, reject: 2, erase: 4 },
      2,
      three,
    ],
    ['values that wait for a long time', { choose: 6, cut: 2, connect: 2, waitLong: 2, lose: 2 }],
    ['a row someone removes', { removeRow: 1, reject: 2, refuse: 2, dismiss: 1, reload: 1, cut: 1, connect: 2 }, 2],
    [
      'a row someone removes, which the server refuses while others type in it',
      { refuseRemoval: 2, reject: 1, dismiss: 1, reload: 1, connect: 3 },
      1,
      three,
    ],
    [
      'a row that is gone, which a colleague hears first',
      { clearAfter: 3, dismiss: 1, reload: 1, cut: 1, connect: 3 },
      1,
      three,
    ],
    [
      'text that the host sets aside',
      { setAside: 3, erase: 0, removeRow: 1, dismiss: 1, reload: 1, kill: 1, cut: 2, connect: 3, crash: 1, reject: 1 },
      2,
      three,
    ],
    ['reloads', { reload: 2, connect: 3, cut: 1 }],
    [
      'pages the browser ends without a word',
      { kill: 3, reject: 2, removeRow: 1, dismiss: 1, connect: 3, cut: 1, crash: 1, leaveBehind: 1, haunt: 2 },
      2,
      three,
    ],
    ['requests the server refuses, and reloads', { refuse: 4, cut: 3, lose: 2, connect: 3, reload: 3 }, 2, three],
    [
      'pulls that are faster than the road',
      { overtake: 3, cut: 3, connect: 4, reject: 1, reload: 1, erase: 3, crash: 1 },
      1,
      three,
    ],
    ['requests that arrive after a reload', { reloadLate: 2, arriveLate: 3, connect: 3, cut: 1, crash: 1 }, 1, three],
    ['a page that comes back', { back: 2, connect: 3, cut: 1, crash: 1 }, 1, three],
    ['messages the server refuses', { reject: 3, reload: 1, dismiss: 1, connect: 1 }, 1, three],
    ['relays, changes and answers that are damaged', { garble: 5, cut: 1, connect: 2, lose: 1, reload: 1 }],
    ['updates that say they come from this tab', { impostor: 3, cut: 1, connect: 2 }],
    ['a session that ends', { expire: 1, logIn: 3, connect: 2, lose: 1 }],
    ['two tabs of one person', { duplicate: 1, cut: 1, connect: 2, crash: 1 }, 2, ['sam', 'noor', 'sam']],
    ['a machine that sleeps', { sleep: 3, connect: 3, cut: 1, crash: 1, leaveBehind: 1, haunt: 2 }],
    ['tabs out of sight, where a timer runs once a minute', { hide: 3, waitLong: 2, connect: 2, cut: 1, crash: 1 }],
    [
      'all of it together',
      {
        cut: 1,
        crash: 1,
        connect: 4,
        close: 1,
        reload: 1,
        removeRow: 1,
        reject: 1,
        lose: 2,
        sleep: 1,
        hide: 1,
        dismiss: 1,
      },
      2,
      three,
    ],
  ]
  it.each(scenarios)('%s', (_name, more, rooms = 1, users = ['sam', 'noor']) =>
    holds(
      fc.property(stepsWith({ ...road, ...more }), async (steps) => {
        const run = await play(users, steps, rooms)
        run.expectConverged()
        run.expectNothingLost()
        run.expectNothingBack()
        run.expectNoBlindWrites()
      }),
      0.3,
    ),
  )

  const doubles: Scenario[] = [
    ['a document that is built anew', { rebuild: 2, cut: 1, connect: 2, crash: 1, reload: 1 }, 2, three],
    [
      'a document that is built anew after the host set text aside',
      { rebuild: 1, setAside: 3, erase: 0, removeRow: 1, reload: 1, kill: 1, cut: 2, connect: 3, reject: 1 },
      1,
      three,
    ],
    [
      'refusals, and what arrives after them',
      { reject: 2, refuse: 2, delay: 2, arriveLate: 2, leaveBehind: 2, haunt: 2, connect: 3, removeRow: 1, dismiss: 1 },
      2,
      three,
    ],
    [
      'a storage without room',
      { fill: 2, block: 1, reload: 2, connect: 3, cut: 1, crash: 1, removeRow: 1, reject: 1, dismiss: 1 },
      1,
      three,
    ],
    ['a clock that is set', { setClock: 2, choose: 3, cut: 2, connect: 3, crash: 1 }, 1, three],
  ]
  it.each(doubles)('%s: nothing is lost, and what may stand there twice is marked', (_name, more, rooms, users) =>
    holds(
      fc.property(stepsWith({ ...road, ...more }), async (steps) => {
        const run = await play(users as string[], steps, rooms)
        run.expectConverged()
        run.expectNothingLost(true)
      }),
      0.3,
    ),
  )

  it('nobody waits for work of someone else that waits as well, after a server stopped', () => {
    const turn: fc.Arbitrary<Turn> = fc.tuple(fc.nat({ max: 2 }), fc.nat({ max: 8 }), fc.nat({ max: 7 }))
    return holds(
      fc.property(fc.array(turn, { minLength: 2, maxLength: 12 }), fc.nat({ max: 4 }), async (turns, stored) => {
        const run = await playStop(three, turns, stored, 25)
        expect(run.alive.map(({ client }) => client.status.saved)).toEqual([true, true, true])
        expect(run.alive.map(({ replacements }) => replacements)).toEqual([1, 1, 1])
        run.watch()
        run.expectNothingLost(false)
      }),
      0.3,
    )
  })

  it('everything gets stored a while after a server can store again, also when nobody stops typing', () => {
    const beat: fc.Arbitrary<Beat> = fc.tuple(fc.nat({ max: 3 }), fc.nat({ max: 11 }), fc.nat({ max: 99 }))
    return holds(
      fc.property(fc.noShrink(fc.array(beat, { minLength: 400, maxLength: 400 })), async (beats) => {
        expect(await playFailing(['sam', 'noor', 'kim', 'bo'], beats, 15_000)).toBeLessThanOrEqual(30_000)
      }),
      0.05,
    )
  })
})
