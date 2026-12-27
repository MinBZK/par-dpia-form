import { shallowReadonly, shallowRef } from 'vue'
import { useAuth } from '../composables/useAuth'
import { LEFT_ANSWERS_STORAGE_PREFIX } from '../storageKeys'
import { registerForm } from './inUse'

/** Something that a person typed or chose and that did not get into the document, in the words of the screen. */
export interface LeftAnswer {
  id: number
  assessmentId: string
  assessmentName: string
  /** Where the answer was in the document. Null for a row or the mark of a step. */
  address: string | null
  question: string
  /** Why it is here. */
  why: string
  /** What this person had. Null when that is nothing to copy. */
  mine: string | null
  /** What stood there the last time that the form was open. Null when that says nothing. */
  stored: string | null
}

/** A form that is open. */
export interface OpenForm {
  assessmentId: string
  /** What it has now for something on the list. */
  storedNow: (item: LeftAnswer) => string | null
  /** What the server does not have yet. */
  unsent: () => LeftAnswer[]
}

// One list for the whole tab: it stays when the form closes, and on the pages after it.
let owner: string | undefined
const items = shallowRef<readonly LeftAnswer[]>([])
const openForm = shallowRef<OpenForm | null>(null)
/** Whether the person looks at the list. */
const isShown = shallowRef(false)
/**
 * What somebody else did to the question that the person was in, and what the
 * version history still has of it. Null once it was read.
 */
const happened = shallowRef<{ text: string; inHistory: string | null } | null>(null)
/** What the person is done with. Whoever could not keep it elsewhere offers it again. */
const done = new Set<number>()

/** After logging out the storage is cleared, and a form that closes later must not write in it. */
let isOver = false
let stopKeeping: (() => void) | undefined

const storageKey = () => LEFT_ANSWERS_STORAGE_PREFIX + owner

function readKept(): LeftAnswer[] {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(storageKey()) ?? '[]')
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

const isSamePlace = (one: LeftAnswer, other: LeftAnswer): boolean =>
  one.address !== null && one.address === other.address && one.assessmentId === other.assessmentId
const isSame = (one: LeftAnswer, other: LeftAnswer): boolean =>
  isSamePlace(one, other) && one.mine === other.mine && (one.mine !== null || one.why === other.why)
const isBeginOf = (one: LeftAnswer, other: LeftAnswer): boolean =>
  isSamePlace(one, other) && one.mine !== null && other.mine !== null && other.mine.startsWith(one.mine)

/** Gives false when the storage of the tab does not take it. The list is then only in this page. */
function change(to: readonly LeftAnswer[]): boolean {
  if (isOver) return false
  items.value = to
  try {
    if (to.length === 0) sessionStorage.removeItem(storageKey())
    else sessionStorage.setItem(storageKey(), JSON.stringify(to))
    return true
  } catch {
    return false
  }
}

/** The answers of this person in this tab that are not stored and that no form shows any more. */
export function useLeftAnswers() {
  const userId = useAuth().user.value?.id
  if (userId !== owner) {
    owner = userId
    done.clear()
    items.value = userId === undefined ? [] : readKept()
    stopKeeping?.()
    stopKeeping = registerForm({
      isSaved: () => items.value.length === 0,
      close() {
        isOver = true
        items.value = []
      },
    })
  }

  const storedNow = (item: LeftAnswer): string | null =>
    openForm.value?.assessmentId === item.assessmentId ? openForm.value.storedNow(item) : item.stored

  return {
    items: shallowReadonly(items),
    openForm: shallowReadonly(openForm),
    isShown,
    happened,
    storedNow,
    /** What the server does not have yet of the form that is open. */
    unsent: () => openForm.value?.unsent() ?? [],

    /**
     * Says whether they also outlive this page. What is on the list already, or
     * was, does not come on it again: the form and its document can both tell
     * about the same text. One that somebody typed on in takes the place of the
     * text it began with.
     */
    add(more: readonly LeftAnswer[]): boolean {
      let list = [...items.value]
      for (const item of more) {
        if (done.has(item.id) || list.some((other) => other.id === item.id || isSame(other, item))) continue
        list = [...list.filter((other) => !isBeginOf(other, item)), item]
      }
      return change(list)
    },

    /** Give what is on the list of an assessment for one reason another one, once more is known. */
    explain(assessmentId: string, why: string, instead: string): void {
      change(items.value.map((item) => (item.assessmentId === assessmentId ? { ...item, why: item.why.replace(why, instead) } : item)))
    },

    remove(id: number): void {
      done.add(id)
      change(items.value.filter((item) => item.id !== id))
    },

    /** Follow a form for what it has now, until the function it returns is called. */
    follow(form: OpenForm): () => void {
      openForm.value = form
      return () => {
        if (openForm.value !== form) return
        change(items.value.map((item) => ({ ...item, stored: storedNow(item) })))
        openForm.value = null
      }
    },
  }
}
