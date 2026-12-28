/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { NOTE_STAYS_MS, SAY_DELAY_MS, TEXT_REST_MS, useOtherAnswers } from '../../src/composables/useOtherAnswers'

const [CHOICE, DATE, TEXT, ELSEWHERE] = ['1.1', '1.2', '1.3', '9.1']
let names: string[]
let places: Map<string, HTMLElement>

function begin() {
  let used!: ReturnType<typeof useOtherAnswers>
  const wrapper = mount(defineComponent({
    setup() {
      used = useOtherAnswers({
        namesAt: () => names,
        placeOf: (instanceId) => places.get(instanceId),
        questionOf: (instanceId) => `Vraag ${instanceId}`,
        isText: (instanceId) => instanceId === TEXT,
      })
      return () => null
    },
  }))
  return { ...used, wrapper }
}
const notesAt = (instanceId: string) => [...places.get(instanceId)!.querySelectorAll('.other-answer')]

beforeEach(() => {
  vi.useFakeTimers()
  names = []
  places = new Map([CHOICE, DATE, TEXT].map((id) => [id, document.createElement('div')]))
})
afterEach(() => vi.useRealTimers())

describe('the note at a question', () => {
  it('stands there at once, and goes after a while without a change', () => {
    const { changed } = begin()
    places.get(CHOICE)!.append('knop')
    changed(CHOICE)
    const [note] = notesAt(CHOICE)
    expect(places.get(CHOICE)!.textContent).toBe('Zojuist gewijzigdknop')
    vi.advanceTimersByTime(NOTE_STAYS_MS - 1)
    changed(CHOICE)
    vi.advanceTimersByTime(NOTE_STAYS_MS - 1)
    expect(notesAt(CHOICE)).toEqual([note])
    vi.advanceTimersByTime(1)
    expect(notesAt(CHOICE)).toEqual([])
    changed(CHOICE)
    vi.advanceTimersByTime(NOTE_STAYS_MS)
    expect(notesAt(CHOICE)).toEqual([])
  })

  it('goes along when the question is drawn again, and away with the form', () => {
    const { changed, wrapper } = begin()
    changed(CHOICE)
    const before = places.get(CHOICE)!
    places.set(CHOICE, document.createElement('div'))
    changed(CHOICE)
    expect(before.childElementCount).toBe(0)
    expect(notesAt(CHOICE)).toHaveLength(1)
    changed(DATE)
    wrapper.unmount()
    expect([...notesAt(CHOICE), ...notesAt(DATE)]).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is not there for a text, nor for a question that is not on screen', () => {
    const { changed } = begin()
    changed(TEXT)
    changed(ELSEWHERE)
    expect(notesAt(TEXT)).toEqual([])
  })
})

describe('what a screen reader hears', () => {
  it('names who did it once that is known', () => {
    const { changed, announcement } = begin()
    changed(CHOICE)
    names = ['Noor de Vries']
    vi.advanceTimersByTime(SAY_DELAY_MS - 1)
    expect(announcement.value).toBe('')
    vi.advanceTimersByTime(1)
    expect(announcement.value).toBe('Noor de Vries heeft het antwoord gewijzigd bij: Vraag 1.1')
  })

  it.each([[[]], [['Noor de Vries', 'Ali Yılmaz']]])('names nobody when it can be anybody: %j', (present) => {
    const { changed, announcement } = begin()
    names = present
    changed(DATE)
    vi.advanceTimersByTime(SAY_DELAY_MS)
    expect(announcement.value).toBe('Het antwoord is gewijzigd bij: Vraag 1.2')
  })

  it('is one sentence for everything that changes together, and nothing for what is elsewhere', () => {
    const { changed, announcement } = begin()
    changed(ELSEWHERE)
    vi.advanceTimersByTime(SAY_DELAY_MS)
    expect(announcement.value).toBe('')
    for (const id of [CHOICE, CHOICE, DATE, TEXT, ELSEWHERE]) changed(id)
    vi.advanceTimersByTime(SAY_DELAY_MS)
    expect(announcement.value).toBe('3 antwoorden in deze stap zijn gewijzigd.')
  })

  it('is said again for the next change of the same answer', () => {
    const { changed, announcement, wrapper } = begin()
    changed(CHOICE)
    vi.advanceTimersByTime(SAY_DELAY_MS)
    const sentence = announcement.value
    changed(CHOICE)
    vi.advanceTimersByTime(SAY_DELAY_MS - 1)
    // A sentence that is already there is not read once more.
    expect(announcement.value).toBe('')
    vi.advanceTimersByTime(1)
    expect(announcement.value).toBe(sentence)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not say again that somebody is typing until the text was left alone', () => {
    const { changed, announcement } = begin()
    changed(TEXT)
    vi.advanceTimersByTime(SAY_DELAY_MS)
    expect(announcement.value).toContain('Vraag 1.3')
    changed(TEXT)
    vi.advanceTimersByTime(TEXT_REST_MS)
    expect(announcement.value).toBe('')
    changed(TEXT)
    vi.advanceTimersByTime(TEXT_REST_MS + 1)
    changed(TEXT)
    vi.advanceTimersByTime(SAY_DELAY_MS)
    expect(announcement.value).toContain('Vraag 1.3')
  })
})
