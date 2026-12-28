import { shallowReadonly, shallowRef } from 'vue'
import { CHECK_STORAGE_PREFIX } from '../storageKeys'

/** Somebody in the middle of a word goes on typing, and has not seen the mark by then. */
const SEEN_AFTER_MS = 5_000

function readKept(key: string): string[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

/** The answers in a form that were changed by an interruption, and that this person did not look at since. */
export function createChecks(userId: string, assessmentId: string) {
  const storageKey = `${CHECK_STORAGE_PREFIX}${userId}:${assessmentId}`
  const toCheck = shallowRef<ReadonlySet<string>>(new Set(readKept(storageKey)))
  const markedAt = new Map<string, number>()

  function change(to: Set<string>): void {
    toCheck.value = to
    try {
      if (to.size === 0) sessionStorage.removeItem(storageKey)
      else sessionStorage.setItem(storageKey, JSON.stringify([...to]))
    } catch { /* The marks are then only in this page. */ }
  }

  /** Somebody says that this answer is right. */
  function checked(instanceId: string): void {
    change(new Set([...toCheck.value].filter((other) => other !== instanceId)))
  }

  return {
    toCheck: shallowReadonly(toCheck),
    checked,

    add(instanceIds: string[]): void {
      for (const instanceId of instanceIds) markedAt.set(instanceId, Date.now())
      change(new Set([...toCheck.value, ...instanceIds]))
    },

    /** Somebody changed this answer here, which is as good as a look. */
    edited(instanceId: string): void {
      if (toCheck.value.has(instanceId) && Date.now() - (markedAt.get(instanceId) ?? 0) >= SEEN_AFTER_MS) checked(instanceId)
    },
  }
}
