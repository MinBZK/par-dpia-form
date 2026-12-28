import { onUnmounted, ref } from 'vue'
import '@nldd/design-system/text'

export const NOTE_STAYS_MS = 6000
/** Everything within this time is said at once. By then the live presence knows who is at the question. */
export const SAY_DELAY_MS = 3000
/** Shorter than the time to the next sentence: a screen reader reads the same one again only after it was gone. */
const SAID_AFTER_MS = 2000
/** Somebody who is typing is not said again until the text was left alone for this long. */
export const TEXT_REST_MS = 60_000

export interface OtherAnswersOptions {
  /** The names of the colleagues who are at a question, as far as that is known. */
  namesAt: (instanceId: string) => string[]
  /** Where a note about a question goes. Undefined when the question is not on screen. */
  placeOf: (instanceId: string) => Element | null | undefined
  questionOf: (instanceId: string) => string
  isText: (instanceId: string) => boolean
}

type Timer = ReturnType<typeof setTimeout>

function createNote(): HTMLElement {
  const note = document.createElement('nldd-text')
  note.className = 'other-answer'
  note.setAttribute('size', 'sm')
  note.setAttribute('color', 'secondary')
  const words = document.createElement('span')
  words.textContent = 'Zojuist gewijzigd'
  note.append(words)
  return note
}

/**
 * Tells that an answer on screen changed without this form doing it: a short
 * note at the question, beside the names of who is there, and now and then a
 * sentence for a screen reader. A text has no note, because it changes with
 * every letter.
 */
export function useOtherAnswers({ namesAt, placeOf, questionOf, isText }: OtherAnswersOptions) {
  const notes = new Map<string, { element: HTMLElement; timer: Timer }>()
  const announcement = ref('')
  const toSay = new Set<string>()
  const restsAt = new Map<string, number>()
  let sayTimer: Timer | undefined
  let saidTimer: Timer | undefined

  function removeNote(instanceId: string): void {
    const note = notes.get(instanceId)
    if (!note) return
    clearTimeout(note.timer)
    note.element.remove()
    notes.delete(instanceId)
  }

  function showNote(instanceId: string): void {
    const place = placeOf(instanceId)
    const held = notes.get(instanceId)
    if (place && held?.element.parentElement === place) {
      clearTimeout(held.timer)
      held.timer = setTimeout(() => removeNote(instanceId), NOTE_STAYS_MS)
      return
    }
    removeNote(instanceId)
    if (!place) return
    const element = createNote()
    place.prepend(element)
    notes.set(instanceId, { element, timer: setTimeout(() => removeNote(instanceId), NOTE_STAYS_MS) })
  }

  function say(): void {
    sayTimer = undefined
    const onScreen = [...toSay].filter((instanceId) => placeOf(instanceId))
    toSay.clear()
    if (onScreen.length === 0) return
    const [first] = onScreen
    const names = namesAt(first)
    const question = questionOf(first)
    if (onScreen.length > 1) announcement.value = `${onScreen.length} antwoorden in deze stap zijn gewijzigd.`
    else if (names.length === 1) announcement.value = `${names[0]} heeft het antwoord gewijzigd bij: ${question}`
    else announcement.value = `Het antwoord is gewijzigd bij: ${question}`
    saidTimer = setTimeout(() => { announcement.value = '' }, SAID_AFTER_MS)
  }

  function changed(instanceId: string): void {
    if (isText(instanceId)) {
      const now = Date.now()
      const isNews = now > (restsAt.get(instanceId) ?? 0)
      restsAt.set(instanceId, now + TEXT_REST_MS)
      if (!isNews) return
    } else {
      showNote(instanceId)
    }
    toSay.add(instanceId)
    sayTimer ??= setTimeout(say, SAY_DELAY_MS)
  }

  onUnmounted(() => {
    clearTimeout(sayTimer)
    clearTimeout(saidTimer)
    for (const instanceId of [...notes.keys()]) removeNote(instanceId)
  })

  return { changed, announcement }
}
