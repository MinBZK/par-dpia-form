import type { FormType } from '@overheid-assessment/core'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const account = vi.hoisted(() => ({ id: 'sam' }))
vi.mock('keycloak-js', () => ({
  default: class {
    tokenParsed = { sub: account.id }
    init = () => Promise.resolve(true)
    logout = () => Promise.resolve()
  },
}))
vi.mock('../../src/config', () => ({ getConfig: () => ({}) }))

/** A page of its own in this tab: a reload keeps only the storage. */
async function load(id = 'sam') {
  account.id = id
  vi.resetModules()
  const auth = (await import('../../src/composables/useAuth')).useAuth()
  await auth.init()
  const { holdKeptWork, useKeptWork } = await import('../../src/documents/keptWork')
  const { createStorage } = await import('../../src/documents/storage')
  const { hasUnsavedForm } = await import('../../src/documents/inUse')
  const storageOf = (assessmentId: string, userId = id) => createStorage(userId, { id: assessmentId, name: `Toets ${assessmentId}`, form: 'dpia' as FormType })
  return { auth, holdKeptWork, useKeptWork, storageOf, hasUnsavedForm, works: useKeptWork().works }
}
const waiting = (assessmentId: string, isSending = false) => ({ assessmentId, assessmentName: `Toets ${assessmentId}`, isSending })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(async () => new Response()))
  sessionStorage.clear()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('is there for this person alone, also after a reload', async () => {
  const { storageOf } = await load()
  storageOf('a1').write('werk')
  storageOf('a2', 'noor').write('werk')
  sessionStorage.setItem('left-answers:sam', '[]')
  const page = await load()
  expect(page.works.value).toEqual([waiting('a1')])
  expect(page.hasUnsavedForm()).toBe(true)
  page.auth.user.value = null
  page.useKeptWork()
  expect(page.works.value).toEqual([])
  expect(page.hasUnsavedForm()).toBe(false)
})

it('begins when a form closes, and ends when the assessment is opened again', async () => {
  const { holdKeptWork, storageOf, works } = await load()
  const letGo = holdKeptWork('a1', storageOf('a1'))
  storageOf('a1').write('werk')
  expect(works.value).toEqual([])
  const closed = letGo(Promise.resolve(false))
  expect(works.value).toEqual([waiting('a1', true)])
  await closed
  expect(works.value).toEqual([waiting('a1')])
  holdKeptWork('a1', storageOf('a1'))
  expect(works.value).toEqual([])
})

it('is gone once the last request stored it, unless there is newer work by then', async () => {
  const { holdKeptWork, storageOf, works } = await load()
  const close = (assessmentId: string) => {
    const letGo = holdKeptWork(assessmentId, storageOf(assessmentId))
    storageOf(assessmentId).write('werk')
    return letGo(Promise.resolve(true))
  }
  await close('a1')
  expect(storageOf('a1').read()).toBeNull()
  const closed = close('a2')
  storageOf('a2').write('nieuwer werk')
  await closed
  expect(storageOf('a2').read()).toBe('nieuwer werk')
  expect(works.value).toEqual([waiting('a2')])
  // Nothing was kept, so there is nothing to forget.
  await holdKeptWork('a3', storageOf('a3'))(Promise.resolve(true))
  expect(works.value).toEqual([waiting('a2')])
})

it('is nothing where the tab has no storage', async () => {
  const { holdKeptWork, storageOf, works } = await load()
  const letGo = holdKeptWork('a1', storageOf('a1'))
  vi.stubGlobal('sessionStorage', new Proxy({}, {
    get() { throw new Error('denied') },
    ownKeys() { throw new Error('denied') },
  }))
  await letGo(Promise.resolve(true))
  expect(works.value).toEqual([])
})

it('ends with logging out', async () => {
  const { auth, holdKeptWork, storageOf, works } = await load()
  const letGo = holdKeptWork('a1', storageOf('a1'))
  storageOf('a1').write('werk')
  await letGo(Promise.resolve(false))
  await auth.logout()
  expect(works.value).toEqual([])
  expect(sessionStorage).toHaveLength(0)
})
