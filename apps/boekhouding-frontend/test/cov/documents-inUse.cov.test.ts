import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { becomesSaved, closeForms, hasUnsavedForm, registerForm } from '../../src/documents/inUse'

describe('the forms that use the storage of this tab', () => {
  it('says whether one of them holds something the server does not have', () => {
    expect(hasUnsavedForm()).toBe(false)
    let isSaved = true
    const release = [
      registerForm({ isSaved: () => true, close: vi.fn() }),
      registerForm({ isSaved: () => isSaved, close: vi.fn() }),
    ]
    expect(hasUnsavedForm()).toBe(false)
    isSaved = false
    expect(hasUnsavedForm()).toBe(true)
    release.forEach((run) => run())
    expect(hasUnsavedForm()).toBe(false)
  })

  it('waits a moment for what is on its way', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    expect(await becomesSaved()).toBe(true)
    let isSaved = false
    const release = registerForm({ isSaved: () => isSaved, close: vi.fn() })
    onTestFinished(release)
    const [soon, never] = [becomesSaved(2_000), becomesSaved(300)]
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await never).toBe(false)
    isSaved = true
    await vi.advanceTimersByTimeAsync(100)
    expect(await soon).toBe(true)
  })

  it('closes every one of them, also when that takes it off the list', () => {
    const closed: string[] = []
    for (const name of ['one', 'two']) {
      const release = registerForm({ isSaved: () => true, close: () => { closed.push(name); release() } })
    }
    closeForms()
    closeForms()
    expect(closed).toEqual(['one', 'two'])
  })
})
