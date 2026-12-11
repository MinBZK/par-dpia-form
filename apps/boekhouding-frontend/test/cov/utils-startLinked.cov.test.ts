import { describe, it, expect, vi, beforeEach } from 'vitest'

const { assessmentsApi } = vi.hoisted(() => ({
  assessmentsApi: {
    links: vi.fn(),
    create: vi.fn(),
    setLinks: vi.fn(),
    delete: vi.fn(),
  },
}))
vi.mock('../../src/api', () => ({ assessments: assessmentsApi }))

import { startLinked } from '../../src/utils/startLinked'

const link = (assessmentId: string, assessmentType: string, direction = 'outgoing') =>
  ({ assessmentId, assessmentType, name: assessmentId, updatedAt: '', direction })

beforeEach(() => {
  vi.clearAllMocks()
  assessmentsApi.create.mockResolvedValue({ id: 'new' })
  assessmentsApi.setLinks.mockResolvedValue({ links: [] })
})

describe('startLinked', () => {
  it('links the new assessment to the chosen one and to everything linked to it, either way', async () => {
    assessmentsApi.links.mockResolvedValue({ links: [link('d1', 'dpia'), link('i1', 'iama', 'incoming')] })
    const form = await startLinked('p1', 'iama', 'ps1')
    expect(form).toEqual({ id: 'new' })
    expect(assessmentsApi.links).toHaveBeenCalledWith('ps1')
    expect(assessmentsApi.create).toHaveBeenCalledWith('p1', 'iama')
    // The IAMA already in the group is of the new one's own type: never a source.
    expect(assessmentsApi.setLinks).toHaveBeenCalledWith('new', ['ps1', 'd1'])
  })

  it('names an assessment linked both ways once', async () => {
    assessmentsApi.links.mockResolvedValue({ links: [link('d1', 'dpia'), link('d1', 'dpia', 'incoming')] })
    await startLinked('p1', 'iama', 'ps1')
    expect(assessmentsApi.setLinks).toHaveBeenCalledWith('new', ['ps1', 'd1'])
  })

  it('creates nothing when the links of the chosen assessment cannot be read', async () => {
    assessmentsApi.links.mockRejectedValue(new Error('netwerk'))
    await expect(startLinked('p1', 'dpia', 'ps1')).rejects.toThrow('netwerk')
    expect(assessmentsApi.create).not.toHaveBeenCalled()
  })

  it('removes the new assessment again when it cannot be linked, so a retry leaves no stray copy', async () => {
    assessmentsApi.links.mockResolvedValue({ links: [] })
    assessmentsApi.setLinks.mockRejectedValue(new Error('te veel koppelingen'))
    assessmentsApi.delete.mockResolvedValue(undefined)
    await expect(startLinked('p1', 'dpia', 'ps1')).rejects.toThrow('te veel koppelingen')
    expect(assessmentsApi.delete).toHaveBeenCalledWith('new')
  })

  it('still reports the link failure when removing takes a role you do not have', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    assessmentsApi.links.mockResolvedValue({ links: [] })
    assessmentsApi.setLinks.mockRejectedValue(new Error('netwerk'))
    assessmentsApi.delete.mockRejectedValue(new Error('geen eigenaar'))
    await expect(startLinked('p1', 'dpia', 'ps1')).rejects.toThrow('netwerk')
    expect(warn).toHaveBeenCalledWith('Unlinked assessment not removed:', expect.any(Error))
    warn.mockRestore()
  })
})
