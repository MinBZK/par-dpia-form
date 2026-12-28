import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import { leaveKeptWork, openDocument } from '../../src/documents'
import type { DocumentOptions } from '../../src/documents'
import { DOCUMENT_STORAGE_PREFIX, PENDING_STORAGE_PREFIX } from '../../src/storageKeys'

const config = vi.hoisted(() => ({ liveTyping: true }))
vi.mock('../../src/config', () => ({ getConfig: () => config }))
const auth = vi.hoisted(() => ({ user: { value: { id: 'sam' } as { id: string } | null } }))
vi.mock('../../src/composables/useAuth', () => ({ useAuth: () => auth }))

const loaded = { load: vi.fn(), create: vi.fn(), open: vi.fn(), close: vi.fn(), handOver: vi.fn(), leaveKept: vi.fn() }

let mayWrite = true
const OPTIONS = { assessmentId: 'a1', form: FormType.IAMA, live: {}, loaded: {}, mayWrite: () => mayWrite } as unknown as DocumentOptions
const KEPT = `${DOCUMENT_STORAGE_PREFIX}sam:a1`

beforeEach(() => {
  config.liveTyping = true
  mayWrite = true
  auth.user.value = { id: 'sam' }
  sessionStorage.clear()
  loaded.load.mockReset()
  loaded.open.mockReset().mockResolvedValue(null)
  loaded.close.mockReset()
  loaded.leaveKept.mockReset()
  vi.doMock('../../src/documents/docPersistence', () => {
    loaded.load()
    return { leaveKept: loaded.leaveKept, createDocPersistence: loaded.create.mockReturnValue({ open: loaded.open, close: loaded.close, handOver: loaded.handOver }) }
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

it('says why there is no document, and gives what the ordinary save needs then', async () => {
  loaded.open.mockResolvedValue('no-answer')
  expect(await openDocument(OPTIONS)).toEqual({ persistence: null, reason: 'no-answer', handOver: loaded.handOver })
  expect(loaded.close).toHaveBeenCalledOnce()
})

it('is not for somebody who may only read', async () => {
  mayWrite = false
  expect(await openDocument(OPTIONS)).toBeNull()
  expect(loaded.load).not.toHaveBeenCalled()
})

it.each([
  ['typing together is off', () => { config.liveTyping = false }],
  ['the person may only read', () => { mayWrite = false }],
])('still finds what an earlier page of the tab kept when %s', async (_when, arrange) => {
  arrange()
  sessionStorage.setItem(KEPT, '{}')
  expect(await openDocument(OPTIONS)).toEqual({ persistence: null, reason: null, handOver: loaded.handOver })
  expect(loaded.open).not.toHaveBeenCalled()
  expect(loaded.close).toHaveBeenCalledOnce()
})

describe('an assessment that the server refuses', () => {
  const { form: _form, loaded: _loaded, mayWrite: _mayWrite, ...options } = OPTIONS
  const prepare = vi.fn()
  beforeEach(() => { prepare.mockReset().mockResolvedValue(true) })

  it('leaves what an earlier page of the tab kept, with the questions of its form', async () => {
    sessionStorage.setItem(KEPT, 'iama Mijn toets\n{}')
    expect(await leaveKeptWork(options, 'deleted', prepare)).toBe(true)
    expect(prepare).toHaveBeenCalledBefore(loaded.leaveKept)
    expect(loaded.leaveKept).toHaveBeenCalledWith({ ...options, userId: 'sam', form: FormType.IAMA, loaded: { name: 'Mijn toets' } }, 'deleted')
  })

  it.each([
    ['nothing was kept', () => {}],
    ['it is of somebody else', () => { sessionStorage.setItem(`${DOCUMENT_STORAGE_PREFIX}noor:a1`, 'iama Toets\n{}') }],
    ['nobody is logged in', () => { auth.user.value = null }],
  ])('loads nothing when %s', async (_when, arrange) => {
    arrange()
    expect(await leaveKeptWork(options, 'forbidden', prepare)).toBe(false)
    expect(prepare).not.toHaveBeenCalled()
    expect(loaded.load).not.toHaveBeenCalled()
  })

  it('leaves the stores alone when the page is gone meanwhile', async () => {
    sessionStorage.setItem(KEPT, 'iama Toets\n{}')
    prepare.mockResolvedValue(false)
    expect(await leaveKeptWork(options, 'forbidden', prepare)).toBe(false)
    expect(loaded.leaveKept).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(KEPT)).not.toBeNull()
  })
})
