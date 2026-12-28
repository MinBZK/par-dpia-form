import { afterEach, beforeEach, expect, it, vi } from 'vitest'

let page: typeof import('../../src/leavingPage')
let release: () => void
const reload = vi.fn()

beforeEach(async () => {
  vi.resetModules()
  page = await import('../../src/leavingPage')
  // jsdom does not let a test replace `reload` itself.
  vi.stubGlobal('location', { reload })
  reload.mockReset()
  release = page.holdPage(() => true)
})
afterEach(() => {
  release()
  vi.unstubAllGlobals()
})

/** Whether the browser asks before the page goes. */
function isAsked(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

it('loads the page again without a question when the text is kept', () => {
  expect(isAsked()).toBe(true)
  page.reloadPage(true)
  expect(reload).toHaveBeenCalledOnce()
  expect(isAsked()).toBe(false)
})

it('leaves the question to the browser when it is not', () => {
  page.reloadPage(false)
  expect(reload).toHaveBeenCalledOnce()
  expect(isAsked()).toBe(true)
})
