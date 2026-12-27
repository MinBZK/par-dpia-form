import { beforeEach, describe, expect, it } from 'vitest'
import { createStorage, nameIn } from '../../src/documents/storage'
import { isUnsentWork } from '../../src/storageKeys'

beforeEach(() => sessionStorage.clear())

describe('the storage of a document', () => {
  it('reads back what it wrote, until that is cleared', () => {
    const storage = createStorage('sam', { id: 'a1', name: 'Toets' })
    expect(storage.read()).toBeNull()
    storage.write('werk')
    expect(storage.read()).toBe('werk')
    storage.clear()
    expect(storage.read()).toBeNull()
  })

  it('has the name of the assessment for whoever has not loaded that', () => {
    const storage = createStorage('sam', { id: 'a1', name: 'DPIA:\nToets' })
    storage.write('werk\nen meer')
    expect(storage.read()).toBe('werk\nen meer')
    expect(nameIn(sessionStorage.getItem('document:sam:a1')!)).toBe('DPIA: Toets')
  })

  it('is a place of its own for each person and each assessment', () => {
    createStorage('sam', { id: 'a1', name: 'Toets' }).write('van Sam')
    createStorage('noor', { id: 'a1', name: 'Toets' }).write('van Noor')
    createStorage('sam', { id: 'a2', name: 'Toets' }).write('in een ander assessment')

    expect(createStorage('sam', { id: 'a1', name: 'Toets' }).read()).toBe('van Sam')
    expect(sessionStorage.length).toBe(3)
  })

  it('is cleaned up as unsent work', () => {
    createStorage('sam', { id: 'a1', name: 'Toets' }).write('werk')
    expect(isUnsentWork(sessionStorage.key(0)!)).toBe(true)
    expect(isUnsentWork('pending:a1')).toBe(true)
    expect(isUnsentWork('auth:relogin')).toBe(false)
  })
})
