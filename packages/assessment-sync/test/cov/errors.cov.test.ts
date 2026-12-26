import { describe, expect, it } from 'vitest'
import { InvalidAddressError, InvalidStateError, MalformedDocError } from '../../src/errors.js'

describe('the errors', () => {
  it('carry their own name, so a log line tells them apart', () => {
    const address = new InvalidAddressError('a')
    const state = new InvalidStateError('s')
    expect(address).toBeInstanceOf(Error)
    expect(state).toBeInstanceOf(Error)
    expect([address.name, address.message]).toEqual(['InvalidAddressError', 'a'])
    expect([state.name, state.message]).toEqual(['InvalidStateError', 's'])
  })

  it('MalformedDocError lists what is wrong and where', () => {
    const problems = [
      { kind: 'entry', where: 'answers#0.1' },
      { kind: 'foreign-root', where: 'extra' },
    ] as const
    const error = new MalformedDocError(problems)
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('MalformedDocError')
    expect(error.problems).toBe(problems)
    expect(error.message).toBe('the document does not follow the layout: entry at answers#0.1, foreign-root at extra')
  })
})
