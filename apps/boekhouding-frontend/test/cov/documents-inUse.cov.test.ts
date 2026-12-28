import { describe, expect, it, vi } from 'vitest'
import { closeForms, hasUnsavedForm, registerForm } from '../../src/documents/inUse'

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
