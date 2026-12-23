import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { commentsApi, syncApi, ApiError, SessionExpiredError, type CommentThread, type CommentReply } from '../api'
import { getConfig } from '../config'

const POLL_INTERVAL_MS = 10_000
// With a live connection a signal announces each change, so the poll is only the safety net.
const LIVE_POLL_INTERVAL_MS = 30_000
// One save signals every tab on the assessment in the same instant. Each waits its own
// moment within this before it fetches, so they do not all ask at once.
export const SIGNAL_SPREAD_MS = 1000
// Consecutive failed polls before the user is told the document may be stale. A
// single miss heals itself on the next tick and is not worth a message.
const SYNC_FAILURE_THRESHOLD = 3

export const useCollaborationStore = defineStore('collaboration', () => {
  const assessmentId = ref<string | null>(null)
  const threads = ref<CommentThread[]>([])
  const lastModifiedAt = ref<string | null>(null)
  const currentUserId = ref<string | null>(null)

  // Sync signals (populated by sync endpoint, not comments)
  const assessmentVersion = ref<number | null>(null)
  const assessmentUpdatedAt = ref<string | null>(null)
  const lastModifiedBySelf = ref<boolean>(true)

  const loading = ref(false)
  const error = ref<string | null>(null)
  const syncFailing = ref(false)
  // When the server last answered a poll.
  const polledAt = ref<number | null>(null)

  let pollTimer: ReturnType<typeof setTimeout> | null = null
  // Bumped by stopPolling(), so a loop that was waiting for its poll knows it has ended.
  let pollRun = 0
  let liveConnected = false
  // A signalled poll never runs sooner than this, so signals cannot ask more often than the poll did.
  // On performance.now(), like pollBlockedUntil: both measure time that has passed, and the
  // clock of the system can be set back.
  let nextPollAllowedAt = 0
  // A signal came while a poll was out. That poll may have read the old state, so one more has to follow.
  let pollWanted = false
  // The timer is set for a poll that a signal brought forward. More signals change nothing about it.
  let pollBroughtForward = false
  // The last poll failed, or its comment data was dropped. What it missed is not announced
  // again, so the next poll comes after the short interval, live connection or not.
  let pollMissed = false
  let visibilityHandler: (() => void) | null = null
  let isPolling = false
  let consecutiveFailures = 0
  let pollBlockedUntil = 0

  // Bumped when a local mutation starts and again when it settles, so any change across a
  // poll means a mutation overlapped it. A poll response reflects the server as it was when
  // the request went out, which may predate an overlapping mutation; applying it would revert
  // that mutation. Such a response is dropped without moving the watermark, so the next poll
  // fetches the same delta again.
  let mutationSeq = 0

  // Set when a comment action fails, so the failure can be reported instead of the button
  // appearing to do nothing. Only transient failures are worth another attempt; a 403 or 404
  // says the attempt itself was wrong, and retrying it changes nothing.
  const commentActionError = ref<{ message: string; retryable: boolean } | null>(null)
  let lastFailedAction: (() => Promise<unknown>) | null = null

  function describeActionFailure(cause: unknown): { message: string; retryable: boolean } {
    const status = cause instanceof ApiError ? cause.status : 0

    if (status === 403) {
      return { message: 'Je hebt geen rechten meer om dit te doen. Ververs de pagina.', retryable: false }
    }
    if (status === 404) {
      return { message: 'Deze opmerking bestaat niet meer. Ververs de pagina.', retryable: false }
    }
    if (status === 429) {
      return { message: 'Te veel verzoeken achter elkaar. Probeer het zo nog eens.', retryable: true }
    }
    return { message: 'Geen verbinding met de server. De opmerking is niet bijgewerkt.', retryable: true }
  }

  async function mutate<T>(action: () => Promise<T>): Promise<T> {
    mutationSeq++
    try {
      const result = await action()
      commentActionError.value = null
      lastFailedAction = null
      return result
    } catch (cause) {
      commentActionError.value = describeActionFailure(cause)
      lastFailedAction = action
      throw cause
    } finally {
      mutationSeq++
    }
  }

  async function retryCommentAction() {
    const action = lastFailedAction
    if (!action) return
    return mutate(action)
  }

  // — Computed getters —

  const threadsByField = computed(() => {
    const map = new Map<string, CommentThread[]>()
    for (const thread of threads.value) {
      const list = map.get(thread.fieldId) || []
      list.push(thread)
      map.set(thread.fieldId, list)
    }
    return map
  })

  const unresolvedCountByField = computed(() => {
    const map = new Map<string, number>()
    for (const thread of threads.value) {
      if (!thread.resolvedAt) {
        map.set(thread.fieldId, (map.get(thread.fieldId) || 0) + 1)
      }
    }
    return map
  })

  // — Actions —

  async function load(id: string) {
    assessmentId.value = id
    loading.value = true
    error.value = null

    try {
      const [commentsResponse, syncResponse] = await Promise.all([
        commentsApi.list(id),
        syncApi.get(id),
      ])
      threads.value = commentsResponse.comments
      lastModifiedAt.value = commentsResponse.lastModifiedAt
      currentUserId.value = commentsResponse.currentUserId
      assessmentVersion.value = syncResponse.version
      assessmentUpdatedAt.value = syncResponse.updatedAt
      lastModifiedBySelf.value = syncResponse.lastModifiedBySelf
    } catch (e: any) {
      error.value = e.message
    } finally {
      loading.value = false
    }
  }

  function localCommentCount(): number {
    let n = 0
    for (const t of threads.value) n += 1 + t.replies.length
    return n
  }

  async function pollForUpdates() {
    const id = assessmentId.value
    if (isPolling || !id) return
    // Respect a 429's Retry-After instead of knocking every POLL_INTERVAL_MS,
    // which would keep the bucket empty for the whole window.
    if (performance.now() < pollBlockedUntil) return
    isPolling = true
    const seenMutationSeq = mutationSeq

    try {
      // Marks the poll for whoever counts in the request log of the backend how
      // often a tab that wants the live connection polls without one.
      const live = getConfig().liveEnabled ? (liveConnected ? 'connected' : 'wanted') : undefined
      const syncResponse = await syncApi.get(id, live)

      // Detect deletions: when a comment is removed, the /comments?since=... query can't report it
      // (the row is gone). A count mismatch is our signal to do a full refresh instead of incremental.
      const needsFullRefresh = syncResponse.commentCount !== localCommentCount()

      const commentsResponse = needsFullRefresh
        ? await commentsApi.list(id)
        : await commentsApi.list(id, lastModifiedAt.value ?? undefined)

      // Nothing from this poll applies once the store moved to another assessment.
      if (assessmentId.value !== id) return

      // The sync signals describe the document, which a comment mutation cannot touch, so
      // they land even when the comment data below is dropped. Both round trips succeeded,
      // so the failure state clears either way.
      assessmentVersion.value = syncResponse.version
      assessmentUpdatedAt.value = syncResponse.updatedAt
      lastModifiedBySelf.value = syncResponse.lastModifiedBySelf
      consecutiveFailures = 0
      syncFailing.value = false
      polledAt.value = Date.now()

      // Drop the comment data when a mutation overlapped the poll: this response predates it
      // and would revert it. The watermark stays put, so the next poll refetches the delta.
      pollMissed = mutationSeq !== seenMutationSeq
      if (pollMissed) return

      if (needsFullRefresh) {
        threads.value = commentsResponse.comments
      } else if (commentsResponse.comments.length > 0) {
        for (const updated of commentsResponse.comments) {
          if (updated.parentId === null) {
            const idx = threads.value.findIndex(t => t.id === updated.id)
            if (idx >= 0) {
              threads.value[idx] = {
                ...threads.value[idx],
                ...updated,
                replies: threads.value[idx].replies,
              }
            } else {
              threads.value.push({ ...updated as CommentThread, replies: (updated as CommentThread).replies || [] })
            }
          } else {
            const parent = threads.value.find(t => t.id === updated.parentId)
            if (parent) {
              const replyIdx = parent.replies.findIndex(r => r.id === updated.id)
              if (replyIdx >= 0) {
                parent.replies[replyIdx] = updated as unknown as CommentReply
              } else {
                parent.replies.push(updated as unknown as CommentReply)
              }
            }
          }
        }
      }

      lastModifiedAt.value = commentsResponse.lastModifiedAt
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        stopPolling()
        return
      }
      // A single failed poll heals itself on the next tick; only a run of them is
      // reported, so the user knows they may be looking at a stale document.
      pollMissed = true
      consecutiveFailures++
      syncFailing.value = consecutiveFailures >= SYNC_FAILURE_THRESHOLD
      if (error instanceof ApiError && error.retryAfterSeconds !== undefined) {
        pollBlockedUntil = performance.now() + error.retryAfterSeconds * 1000
      }
    } finally {
      isPolling = false
      nextPollAllowedAt = performance.now() + POLL_INTERVAL_MS
      // Without a timer this was the loop's own poll, which re-arms itself, or polling has stopped.
      // With one, a miss must not wait for the long interval the timer may be set for.
      if (pollTimer !== null && (pollWanted || (pollMissed && liveConnected))) pollSoon()
    }
  }

  function armPoll(soon: boolean) {
    const delay = soon
      ? Math.max(0, nextPollAllowedAt - performance.now()) + Math.random() * SIGNAL_SPREAD_MS
      : liveConnected && !pollMissed ? LIVE_POLL_INTERVAL_MS : POLL_INTERVAL_MS
    if (soon) pollWanted = false
    pollBroughtForward = soon
    pollTimer = setTimeout(schedulePoll, delay)
  }

  // Recursive setTimeout — guarantees POLL_INTERVAL_MS between end of one poll and start of the next, preventing
  // cascading delays when polls are slow.
  async function schedulePoll() {
    const run = pollRun
    pollTimer = null
    if (document.visibilityState === 'visible') {
      await pollForUpdates()
      if (run !== pollRun) return
    }
    // A poll from the tab's return into view can still be out here. It brings the timer forward when it ends.
    armPoll(pollWanted && !isPolling)
  }

  // Brings the next poll forward to the first moment that keeps two polls POLL_INTERVAL_MS apart,
  // plus this tab's share of SIGNAL_SPREAD_MS.
  function pollSoon() {
    if (isPolling || pollTimer === null) {
      pollWanted = true
      return
    }
    if (pollBroughtForward) return
    clearTimeout(pollTimer)
    armPoll(true)
  }

  function setLiveConnected(connected: boolean) {
    if (connected === liveConnected) return
    liveConnected = connected
    // Up: catch up on what was missed without a connection. Down: the short interval counts from the last poll.
    pollSoon()
  }

  function startPolling() {
    stopPolling()

    nextPollAllowedAt = performance.now() + POLL_INTERVAL_MS
    pollWanted = false
    // A Retry-After outlasts the assessment it came with, and a poll it holds back is a miss.
    pollMissed = performance.now() < pollBlockedUntil
    armPoll(false)

    // Pause/resume on visibility change — immediate check on tab focus
    visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        pollForUpdates()
      }
    }
    document.addEventListener('visibilitychange', visibilityHandler)
  }

  function stopPolling() {
    pollRun++
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
    if (visibilityHandler) {
      document.removeEventListener('visibilitychange', visibilityHandler)
      visibilityHandler = null
    }
  }

  async function createComment(fieldId: string, body: string) {
    const id = assessmentId.value
    if (!id) return

    return mutate(async () => {
      const created = await commentsApi.create(id, fieldId, body)
      // A poll can have fetched it before this answer came.
      if (!threads.value.some(t => t.id === created.id)) {
        threads.value.push({ ...created, replies: created.replies || [] })
      }
      return created
    })
  }

  async function createReply(parentId: string, fieldId: string, body: string) {
    const id = assessmentId.value
    if (!id) return

    return mutate(async () => {
      const created = await commentsApi.create(id, fieldId, body, parentId)
      const thread = threads.value.find(t => t.id === parentId)
      if (thread && !thread.replies.some(r => r.id === created.id)) {
        thread.replies.push({
          id: created.id,
          parentId,
          authorId: created.authorId,
          authorName: created.authorName,
          body: created.body,
          createdAt: created.createdAt,
          updatedAt: created.updatedAt,
        })
      }
      return created
    })
  }

  async function updateComment(commentId: string, body: string) {
    const id = assessmentId.value
    if (!id) return

    return mutate(async () => {
      await commentsApi.update(id, commentId, body)

      for (const thread of threads.value) {
        if (thread.id === commentId) {
          thread.body = body
          thread.updatedAt = new Date().toISOString()
          return
        }
        for (const reply of thread.replies) {
          if (reply.id === commentId) {
            reply.body = body
            reply.updatedAt = new Date().toISOString()
            return
          }
        }
      }
    })
  }

  async function deleteComment(commentId: string) {
    const id = assessmentId.value
    if (!id) return

    return mutate(async () => {
      await commentsApi.delete(id, commentId)

      const threadIdx = threads.value.findIndex(t => t.id === commentId)
      if (threadIdx >= 0) {
        threads.value.splice(threadIdx, 1)
        return
      }

      for (const thread of threads.value) {
        const replyIdx = thread.replies.findIndex(r => r.id === commentId)
        if (replyIdx >= 0) {
          thread.replies.splice(replyIdx, 1)
          return
        }
      }
    })
  }

  async function resolveThread(commentId: string) {
    const id = assessmentId.value
    if (!id) return

    return mutate(async () => {
      const updated = await commentsApi.resolve(id, commentId)
      const thread = threads.value.find(t => t.id === commentId)
      if (thread) {
        thread.resolvedAt = updated.resolvedAt
        thread.resolvedBy = updated.resolvedBy
      }
    })
  }

  async function reopenThread(commentId: string) {
    const id = assessmentId.value
    if (!id) return

    return mutate(async () => {
      await commentsApi.reopen(id, commentId)
      const thread = threads.value.find(t => t.id === commentId)
      if (thread) {
        thread.resolvedAt = null
        thread.resolvedBy = null
      }
    })
  }

  function reset() {
    stopPolling()
    liveConnected = false
    assessmentId.value = null
    threads.value = []
    lastModifiedAt.value = null
    assessmentVersion.value = null
    assessmentUpdatedAt.value = null
    lastModifiedBySelf.value = true
    currentUserId.value = null
    loading.value = false
    error.value = null
    polledAt.value = null
  }

  return {
    // State
    assessmentId,
    threads,
    lastModifiedAt,
    assessmentVersion,
    assessmentUpdatedAt,
    lastModifiedBySelf,
    currentUserId,
    loading,
    error,
    syncFailing,
    polledAt,
    commentActionError,
    // Computed
    threadsByField,
    unresolvedCountByField,
    // Actions
    load,
    startPolling,
    stopPolling,
    pollSoon,
    setLiveConnected,
    createComment,
    createReply,
    updateComment,
    deleteComment,
    resolveThread,
    reopenThread,
    retryCommentAction,
    reset,
  }
})
