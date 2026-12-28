/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'

const { get, ApiError } = vi.hoisted(() => ({
  get: vi.fn(),
  ApiError: class extends Error {
    constructor(readonly status: number) { super(String(status)) }
  },
}))
vi.mock('../../src/api', () => ({ assessments: { get }, ApiError }))

import { useAssessmentAccess } from '../../src/composables/useAssessmentAccess'

const [tell, onAllowed, onClosed] = [vi.fn(), vi.fn(), vi.fn()]
let isFollowed: boolean

function begin(role = 'editor') {
  const assessment = ref<any>({ id: 'a1', name: 'Toets', role })
  const isFailing = ref(false)
  const live = { state: ref<any>('connected'), session: ref<any>(null) }
  let access!: ReturnType<typeof useAssessmentAccess>
  const wrapper = mount({
    template: '<i />',
    setup() {
      access = useAssessmentAccess({ assessmentId: 'a1', assessment, live, isPollFailing: () => isFailing.value, isFollowed: () => isFollowed, tell, onAllowed, onClosed })
    },
  })
  const hearRole = async (now: string | null) => {
    live.session.value = { userId: 'sam', role: now, maxUpdateBytes: null }
    await nextTick()
  }
  return { assessment, live, isFailing, wrapper, hearRole, ...access }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  isFollowed = true
})
afterEach(() => { vi.useRealTimers() })

it.each([
  ['viewer', 'Je rechten in dit project zijn gewijzigd. Je kunt dit assessment alleen nog lezen.'],
  ['commenter', 'Je rechten in dit project zijn gewijzigd. Je kunt dit assessment niet meer bewerken. Opmerkingen plaatsen kan nog wel.'],
])('stops at once for a %s, says so, and starts again', async (role, message) => {
  const { assessment, mayWrite, hearRole } = begin()
  await hearRole('editor')
  expect(get).not.toHaveBeenCalled()
  get.mockResolvedValue({ role })
  await hearRole(role)
  expect(mayWrite.value).toBe(false)
  await settle()
  expect(assessment.value).toEqual({ id: 'a1', name: 'Toets', role })
  expect(tell).toHaveBeenLastCalledWith(message)

  get.mockResolvedValue({ role: 'owner' })
  await hearRole('owner')
  await settle()
  expect(mayWrite.value).toBe(true)
  expect(tell).toHaveBeenLastCalledWith('Je rechten in dit project zijn gewijzigd. Je kunt dit assessment weer bewerken.')
})

it('stops when the server refuses something, until it is clear what this person may do', async () => {
  const { mayWrite, refused } = begin()
  get.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new ApiError(500))
  refused()
  expect(mayWrite.value).toBe(false)
  await vi.advanceTimersByTimeAsync(19_000)
  expect(get).toHaveBeenCalledTimes(2)
  expect(mayWrite.value).toBe(false)

  get.mockResolvedValue({ role: 'editor' })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(mayWrite.value).toBe(true)
  expect(onAllowed).toHaveBeenCalledOnce()
  expect(tell).not.toHaveBeenCalled()
})

it.each([
  [403, 'Je hebt geen toegang meer tot dit assessment', false],
  [404, 'Dit assessment is er niet meer', true],
])('closes when the server answers %i, once', async (status, title, isDeleted) => {
  const { closed, live } = begin()
  get.mockRejectedValue(new ApiError(status))
  live.state.value = 'refused'
  await settle()
  expect(closed.value!.title).toBe(title)
  expect(onClosed.mock.calls).toEqual([[isDeleted]])
  live.state.value = 'connecting'
  await nextTick()
  live.state.value = 'refused'
  await settle()
  expect(get).toHaveBeenCalledOnce()
})

it('looks when the polls fail', async () => {
  const { isFailing, closed } = begin()
  get.mockRejectedValue(new ApiError(403))
  isFailing.value = true
  await settle()
  expect(closed.value).not.toBeNull()
})

it('asks nothing for a form that is saved the ordinary way', async () => {
  isFollowed = false
  const { hearRole } = begin()
  await hearRole('viewer')
  expect(get).not.toHaveBeenCalled()
})

it('takes only the last answer, and none after the page is gone', async () => {
  const { assessment, refused, wrapper } = begin()
  const answers: { give: (value: unknown) => void; fail: (error: unknown) => void }[] = []
  get.mockImplementation(() => new Promise((give, fail) => { answers.push({ give, fail }) }))
  refused()
  refused()
  answers[0]!.give({ role: 'viewer' })
  await settle()
  expect(assessment.value.role).toBe('editor')
  refused()
  wrapper.unmount()
  answers[2]!.fail(new ApiError(403))
  await settle()
  expect(onClosed).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
