import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import { openDocument } from '../../src/documents'
import type { DocumentOptions } from '../../src/documents'
import { PENDING_STORAGE_PREFIX } from '../../src/storageKeys'

const config = vi.hoisted(() => ({ liveTyping: true }))
vi.mock('../../src/config', () => ({ getConfig: () => config }))
const auth = vi.hoisted(() => ({ user: { value: { id: 'sam' } as { id: string } | null } }))
vi.mock('../../src/composables/useAuth', () => ({ useAuth: () => auth }))

const loaded = { load: vi.fn(), create: vi.fn(), open: vi.fn(), close: vi.fn() }

const OPTIONS = { assessmentId: 'a1', form: FormType.IAMA, live: {}, loaded: {} } as unknown as DocumentOptions

beforeEach(() => {
  config.liveTyping = true
  auth.user.value = { id: 'sam' }
  sessionStorage.clear()
  loaded.load.mockReset()
  loaded.open.mockReset().mockResolvedValue(null)
  loaded.close.mockReset()
  vi.doMock('../../src/documents/docPersistence', () => {
    loaded.load()
    return { createDocPersistence: loaded.create.mockReturnValue({ open: loaded.open, close: loaded.close }) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

it('loads and asks nothing when typing together is off', async () => {
  config.liveTyping = false
  const request = vi.spyOn(globalThis, 'fetch')
  expect(await openDocument(OPTIONS)).toBeNull()
  expect(loaded.load).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

it('is for somebody who is logged in', async () => {
  auth.user.value = null
  expect(await openDocument(OPTIONS)).toBeNull()
  expect(loaded.load).not.toHaveBeenCalled()
})

it('leaves an assessment alone for which the ordinary save still has answers', async () => {
  sessionStorage.setItem(`${PENDING_STORAGE_PREFIX}a1`, '{}')
  expect(await openDocument(OPTIONS)).toBeNull()
  sessionStorage.setItem(`${PENDING_STORAGE_PREFIX}a2`, '{}')
  sessionStorage.removeItem(`${PENDING_STORAGE_PREFIX}a1`)
  expect(await openDocument(OPTIONS)).not.toBeNull()
})

it('goes on without the document when the module does not load', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  loaded.load.mockImplementation(() => { throw new Error('a new version was deployed') })
  expect(await openDocument(OPTIONS)).toBeNull()
  expect(console.error).toHaveBeenCalledOnce()
})

it('gives what saves the form', async () => {
  const opened = await openDocument(OPTIONS)
  expect(opened).toEqual({ persistence: expect.objectContaining({ open: loaded.open }) })
  expect(loaded.create).toHaveBeenCalledWith({ ...OPTIONS, userId: 'sam' })
  expect(loaded.close).not.toHaveBeenCalled()
})

it('says why there is no document, and leaves what this tab did not get stored', async () => {
  loaded.open.mockResolvedValue('no-answer')
  expect(await openDocument(OPTIONS)).toEqual({ persistence: null, reason: 'no-answer', left: expect.objectContaining({ close: loaded.close }) })
  expect(loaded.close).toHaveBeenCalledOnce()
})
