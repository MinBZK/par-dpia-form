import * as fc from 'fast-check'
import { describe, it } from 'vitest'
import { holds } from './helpers/property.js'
import { play, stepsWith } from './helpers/run.js'
import type { Weights } from './helpers/run.js'

type Scenario = [name: string, more: Weights, users?: string[]]

describe('an exchange loses nothing, doubles nothing and ends the same for everyone (T4, T8, T9)', () => {
  const scenarios: Scenario[] = [
    ['typing, pulls and changes handed on in any order', {}],
    ['requests, answers and changes that get lost', { lose: 4, dropRelay: 2, retry: 1 }],
    [
      'requests that arrive after their page gave up on them',
      { delay: 4, arriveLate: 3, reloadLate: 2, back: 1, choose: 0 },
    ],
    [
      'text that the host sets aside',
      { setAside: 3, erase: 0, lose: 3, reload: 1, kill: 1, refuse: 1, dismiss: 1, removeRow: 1 },
    ],
    ['two tabs of one person', { lose: 2 }, ['sam', 'noor', 'sam']],
    ['values that wait for a long time', { choose: 6, lose: 4, waitLong: 3, dismiss: 1 }],
    ['a row someone removes', { removeRow: 1, lose: 2, reload: 1, refuse: 2, dismiss: 1 }],
    ['updates the server refuses', { refuse: 4, lose: 2, reload: 2, dismiss: 1 }],
    ['answers and changes that are damaged', { garble: 5, lose: 1, relay: 5, reload: 1, choose: 3 }],
    ['a session that ends', { expire: 2, logIn: 4, waitLong: 1 }],
    ['a reload right after typing', { reload: 3, lose: 2 }],
    [
      'a page the browser ends without a word',
      { kill: 3, lose: 2, refuse: 2, removeRow: 1, dismiss: 1, reload: 1, keep: 1 },
    ],
    // Without choices and removed rows. One that gives way makes its tab start over, see below.
    ['a tab that is duplicated with unsent work', { duplicate: 2, lose: 3, wait: 9, choose: 0 }],
    ['a page that comes back after another one used what it kept', { back: 2, lose: 2, choose: 0 }],
    ['a machine that sleeps', { sleep: 3, choose: 3, lose: 2 }],
    ['tabs out of sight, where a timer runs once a minute', { hide: 3, keep: 2, waitLong: 2, lose: 2, choose: 2 }],
    ['all of it together', { lose: 3, waitLong: 1, removeRow: 1, reload: 1, refuse: 1, sleep: 1, hide: 1, dismiss: 1 }],
  ]
  it.each(scenarios)('%s', (_name, more, users = ['sam', 'noor']) =>
    holds(
      fc.property(stepsWith(more), async (steps) => {
        const run = await play(users, steps)
        run.expectConverged()
        run.expectNothingLost()
        run.expectNothingBack()
        run.expectNoBlindWrites()
      }),
      0.3,
    ),
  )

  // In each of these a text is written anew by someone who cannot know that it
  // is stored already, or will be. Or two people wrote in one word.
  const doubles: Scenario[] = [
    ['a document that is built anew', { rebuild: 2, refuse: 1, duplicate: 1, lose: 2, reload: 1, kill: 1 }],
    [
      'a document that is built anew after the host set text aside',
      { rebuild: 1, setAside: 2, refuse: 1, lose: 2, reload: 1, kill: 1, removeRow: 1 },
    ],
    ['a refusal and a request that arrives after it', { refuse: 2, delay: 3, arriveLate: 3, reloadLate: 1 }],
    [
      'a page that comes back after another one started over',
      { refuse: 2, lose: 2, choose: 4, waitLong: 1, back: 2, removeRow: 1, dismiss: 1 },
    ],
    [
      'a choice that gives way and a request that arrives after it',
      { choose: 4, waitLong: 2, delay: 3, arriveLate: 2 },
    ],
    ['two tabs that start over with the same work', { duplicate: 2, lose: 3, choose: 4, removeRow: 1, waitLong: 2 }],
    ['a storage that is full', { fill: 3, lose: 3, reload: 3, kill: 1, wait: 9, removeRow: 1, dismiss: 1 }],
    ['a storage nobody gets in', { block: 1, lose: 2, reload: 3, back: 1, removeRow: 1, dismiss: 1 }],
    ['a clock that is set', { setClock: 3, lose: 3, choose: 3, waitLong: 1, reload: 1 }],
  ]
  it.each(doubles)('%s: nothing is lost, and what may stand there twice is marked', (_name, more) =>
    holds(
      fc.property(stepsWith(more), async (steps) => {
        const run = await play(['sam', 'noor'], steps)
        run.expectConverged()
        run.expectNothingLost(true)
      }),
      0.3,
    ),
  )
})
