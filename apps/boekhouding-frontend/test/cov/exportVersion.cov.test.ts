import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClosedVersion } from '../../src/api'
import { findVersion } from '../../src/exportVersion'

const { closeVersion } = vi.hoisted(() => ({ closeVersion: vi.fn() }))
vi.mock('../../src/api', () => ({ assessments: { closeVersion } }))

const none = { version: null, contentHash: null, closedAt: null, urn: null, currentVersion: 4, stateMatches: null } as const
const nothing = () => null

beforeEach(() => closeVersion.mockReset())

describe('findVersion', () => {
  it('names the version that holds the content', async () => {
    const closed = { ...none, version: 3, contentHash: 'abc', closedAt: '2026-12-23T10:00:00.000Z' } as ClosedVersion
    closeVersion.mockResolvedValue(closed)
    await expect(findVersion('a1', { answers: {} }, nothing))
      .resolves.toEqual({ stamp: { version: 3, versionHash: 'abc' } })
    expect(closeVersion).toHaveBeenCalledExactlyOnceWith('a1', { answers: {} })
  })

  it.each([[null, 'none'], [true, 'none'], [false, 'reload']] as const)(
    'says why there is none when the content matches: %s', async (stateMatches, reason) => {
      closeVersion.mockResolvedValue({ ...none, stateMatches })
      await expect(findVersion('a1', undefined, nothing)).resolves.toEqual({ reason })
    },
  )

  it('leaves the answer for what it is when something came in between', async () => {
    closeVersion.mockResolvedValue(none)
    const overtaken = vi.fn(() => 'unsaved' as const)
    await expect(findVersion('a1', undefined, overtaken)).resolves.toEqual({ overtaken: 'unsaved' })
    expect(overtaken).toHaveBeenCalledExactlyOnceWith(none)
  })

  it('tells no answer from an answer with an error', async () => {
    closeVersion.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new Error('500'))
    await expect(findVersion('a1', undefined, nothing)).resolves.toEqual({ reason: 'unanswered' })
    await expect(findVersion('a1', undefined, nothing)).resolves.toEqual({ reason: 'failed' })
  })
})
