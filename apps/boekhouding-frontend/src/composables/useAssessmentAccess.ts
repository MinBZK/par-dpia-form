import { computed, onUnmounted, ref, watch, type Ref } from 'vue'
import { ApiError, assessments, type AssessmentInstance } from '../api'
import type { LiveConnection } from '../live/connection'

const RETRY_MS = 10_000
const WRITERS: unknown[] = ['editor', 'owner']

export interface AssessmentAccessOptions {
  assessmentId: string
  assessment: Ref<(AssessmentInstance & { role?: string }) | null>
  live: Pick<LiveConnection, 'state' | 'session'>
  /** Whether the server no longer answers a poll the way it should, which it also does to somebody who may not ask. */
  isPollFailing: () => boolean
  /** Whether the form works in the document. The ordinary save finds out about the rights by itself. */
  isFollowed: () => boolean
  /** Says that the rights changed. */
  tell: (message: string) => void
  /** This person still has access, whatever the server said before. */
  onAllowed: () => void
  /** This person has no access any more. */
  onClosed: (isDeleted: boolean) => void
}

const CLOSED = {
  403: {
    title: 'Je hebt geen toegang meer tot dit assessment',
    text: 'Je bent geen lid meer van dit project. Denk je dat dit niet klopt? Neem dan contact op met de eigenaar van het project.',
  },
  404: { title: 'Dit assessment is er niet meer', text: 'Het assessment is verwijderd.' },
}

const NEW_RIGHTS: Record<string, string> = {
  viewer: 'Je kunt dit assessment alleen nog lezen.',
  commenter: 'Je kunt dit assessment niet meer bewerken. Opmerkingen plaatsen kan nog wel.',
}

/**
 * Follows what somebody may do in an assessment that they have open. Typing
 * stops as soon as the server says no, and the assessment says why.
 */
export function useAssessmentAccess({ assessmentId, assessment, live, isPollFailing, isFollowed, tell, onAllowed, onClosed }: AssessmentAccessOptions) {
  const isRefused = ref(false)
  const closed = ref<{ title: string; text: string } | null>(null)
  const liveRole = computed(() => live.session.value?.role ?? null)
  const canWrite = computed(() => WRITERS.includes(assessment.value?.role))
  const mayWrite = computed(() =>
    canWrite.value && !isRefused.value && (liveRole.value === null || WRITERS.includes(liveRole.value)))

  let isOver = false
  let run = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  async function check(): Promise<void> {
    const current = ++run
    clearTimeout(timer)
    const isLate = () => isOver || current !== run
    try {
      const { role }: AssessmentInstance & { role?: string } = await assessments.get(assessmentId)
      if (isLate()) return
      const couldWrite = canWrite.value
      assessment.value = { ...assessment.value!, role }
      isRefused.value = false
      if (couldWrite !== canWrite.value) {
        tell(`Je rechten in dit project zijn gewijzigd. ${NEW_RIGHTS[role!] ?? 'Je kunt dit assessment weer bewerken.'}`)
      }
      onAllowed()
    } catch (error) {
      if (isLate()) return
      const status = error instanceof ApiError ? error.status : undefined
      if (status === 403 || status === 404) {
        closed.value = CLOSED[status]
        onClosed(status === 404)
      } else {
        timer = setTimeout(check, RETRY_MS)
      }
    }
  }

  watch([liveRole, live.state, isPollFailing], ([role, state, isFailing]) => {
    if (!isFollowed() || closed.value) return
    if (state === 'refused' || isFailing || (role !== null && role !== assessment.value?.role)) void check()
  })

  onUnmounted(() => {
    isOver = true
    clearTimeout(timer)
  })

  return {
    /** Whether this person may change answers now. */
    mayWrite,
    /** Why this person has no access any more. */
    closed,
    /** The server did not give the assessment in the first place, and this tab has work of it. */
    close(status: 403 | 404): void { closed.value = CLOSED[status] },
    /** The server refused something that this person may do as far as the page knows. */
    refused(): void {
      isRefused.value = true
      void check()
    },
  }
}
