import { beforeEach, describe, expect, it } from 'vitest'
import { createStorage } from '../../src/documents/storage'
import { isUnsentWork } from '../../src/storageKeys'

beforeEach(() => sessionStorage.clear())

describe('the storage of a document', () => {
  it('reads back what it wrote, until that is cleared', () => {
    const storage = createStorage('sam', 'a1')
    expect(storage.read()).toBeNull()
    storage.write('werk')
    expect(storage.read()).toBe('werk')
    storage.clear()
    expect(storage.read()).toBeNull()
  })

  it('is a place of its own for each person and each assessment', () => {
    createStorage('sam', 'a1').write('van Sam')
    createStorage('noor', 'a1').write('van Noor')
    createStorage('sam', 'a2').write('in een ander assessment')

    expect(createStorage('sam', 'a1').read()).toBe('van Sam')
    expect(sessionStorage.length).toBe(3)
  })

  it('is cleaned up as unsent work', () => {
    createStorage('sam', 'a1').write('werk')
    expect(isUnsentWork(sessionStorage.key(0)!)).toBe(true)
    expect(isUnsentWork('pending:a1')).toBe(true)
    expect(isUnsentWork('auth:relogin')).toBe(false)
  })
})
