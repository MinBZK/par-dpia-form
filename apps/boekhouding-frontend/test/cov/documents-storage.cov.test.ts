import { beforeEach, describe, expect, it } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import { assessmentIn, createStorage } from '../../src/documents/storage'
import { isUnsentWork } from '../../src/storageKeys'

const form = FormType.PRE_SCAN

beforeEach(() => sessionStorage.clear())

describe('the storage of a document', () => {
  it('reads back what it wrote, until that is cleared', () => {
    const storage = createStorage('sam', { id: 'a1', name: 'Toets', form })
    expect(storage.read()).toBeNull()
    storage.write('werk')
    expect(storage.read()).toBe('werk')
    storage.clear()
    expect(storage.read()).toBeNull()
  })

  it('has the form and the name of the assessment for whoever has not loaded that', () => {
    const storage = createStorage('sam', { id: 'a1', name: 'DPIA:\nToets', form })
    storage.write('werk\nen meer')
    expect(storage.read()).toBe('werk\nen meer')
    expect(assessmentIn(sessionStorage.getItem('document:sam:a1')!)).toEqual({ form, name: 'DPIA: Toets' })
  })

  it('is a place of its own for each person and each assessment', () => {
    createStorage('sam', { id: 'a1', name: 'Toets', form }).write('van Sam')
    createStorage('noor', { id: 'a1', name: 'Toets', form }).write('van Noor')
    createStorage('sam', { id: 'a2', name: 'Toets', form }).write('in een ander assessment')

    expect(createStorage('sam', { id: 'a1', name: 'Toets', form }).read()).toBe('van Sam')
    expect(sessionStorage.length).toBe(3)
  })

  it('is cleaned up as unsent work', () => {
    createStorage('sam', { id: 'a1', name: 'Toets', form }).write('werk')
    expect(isUnsentWork(sessionStorage.key(0)!)).toBe(true)
    expect(isUnsentWork('pending:a1')).toBe(true)
    expect(isUnsentWork('auth:relogin')).toBe(false)
  })
})
