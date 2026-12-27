import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createChecks } from '../../src/documents/checks'

const marked = ({ toCheck }: ReturnType<typeof createChecks>) => [...toCheck.value]

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('keeps the marks over a reload, until somebody looked', () => {
  createChecks('sam', 'a1').add(['1.1', '1.2'])
  const again = createChecks('sam', 'a1')
  expect(marked(again)).toEqual(['1.1', '1.2'])
  expect(marked(createChecks('sam', 'a2'))).toEqual([])
  expect(marked(createChecks('noor', 'a1'))).toEqual([])
  again.checked('1.1')
  // The mark was there before this page, so an edit counts at once.
  again.edited('1.2')
  expect(marked(again)).toEqual([])
  expect(sessionStorage).toHaveLength(0)
})

it('counts an edit as a look only once the mark could be seen', () => {
  const checks = createChecks('sam', 'a1')
  checks.add(['1.1'])
  vi.advanceTimersByTime(4_999)
  checks.edited('1.1')
  expect(marked(checks)).toEqual(['1.1'])
  vi.advanceTimersByTime(1)
  checks.edited('1.2')
  checks.edited('1.1')
  expect(marked(checks)).toEqual([])
})

it.each(['no json', '{}'])('starts without marks when the storage holds something else: %s', (held) => {
  sessionStorage.setItem('to-check:sam:a1', held)
  expect(marked(createChecks('sam', 'a1'))).toEqual([])
})

it('has the marks in this page alone when the storage is full', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
  const checks = createChecks('sam', 'a1')
  checks.add(['1.1'])
  expect(marked(checks)).toEqual(['1.1'])
})
