import * as Y from 'yjs'
import { answerText } from '../../src/layout.js'

const someone = new Y.Doc()
someone.clientID = 900_000
answerText(someone, '9.1').insert(0, 'abc')
const whole = Y.encodeStateAsUpdate(someone)
const before = Y.encodeStateVector(someone)
answerText(someone, '9.1').insert(3, 'def')

/** One character of client 900,000 behind a later one of itself. It can be decoded, and not be put anywhere. */
export const UNPLACEABLE = Uint8Array.of(1, 1, 0xa0, 0xf7, 0x36, 0, 0x84, 0xa0, 0xf7, 0x36, 5, 1, 120, 0)

/** Updates that cannot be taken in, and what is wrong with them. */
export const DAMAGED: readonly [what: string, update: Uint8Array][] = [
  ['is no update', Uint8Array.of(9, 9, 9)],
  // The state vector can still be read from this one.
  ['is cut short', whole.slice(0, -1)],
  ['has no place', UNPLACEABLE],
]

/** What someone typed behind something that is stored nowhere. */
export const MISFIT = Y.encodeStateAsUpdate(someone, before)
