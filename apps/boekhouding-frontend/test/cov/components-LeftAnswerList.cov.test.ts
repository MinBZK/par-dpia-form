/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import LeftAnswerList from '../../src/components/LeftAnswerList.vue'
import { useLeftAnswers, type LeftAnswer } from '../../src/documents/leftAnswers'

const item = (id: number, more: Partial<LeftAnswer> = {}): LeftAnswer => ({
  id, assessmentId: 'a1', assessmentName: 'DPIA: Toets', address: '1.1', question: `Vraag ${id}`, why: 'Daarom.', mine: `Tekst ${id}`, stored: null, ...more,
})
const writeText = vi.fn()
const texts = (wrapper: ReturnType<typeof mount>, selector: string) => wrapper.findAll(selector).map((each) => each.text())
const headings = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('nldd-title[heading-level="3"]').map((each) => each.attributes('text'))

beforeEach(() => {
  vi.useFakeTimers()
  writeText.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('answers that are not stored', () => {
  it('shows of each the question, why, what somebody had and what stood there', () => {
    const wrapper = mount(LeftAnswerList, { props: { items: [item(1, { mine: 'Een\n\nTwee', stored: 'Van Noor' }), item(2, { mine: null })] } })
    expect(texts(wrapper, 'h2')).toEqual(['Vraag 1', 'Vraag 2'])
    expect(texts(wrapper, 'nldd-rich-text > *')).toEqual(['Daarom.', 'Een', 'Twee', 'Van Noor', 'Daarom.'])
    expect(headings(wrapper)).toEqual(['Wat jij had', 'Wat er stond'])
    expect(texts(wrapper, 'p[slot="overline"]')).toEqual(['DPIA: Toets', 'DPIA: Toets'])
    expect(wrapper.findAll('nldd-button').map((button) => button.attributes('text'))).toEqual(['Kopieer'])
  })

  it('shows what stands there now while the form is open', () => {
    const stop = useLeftAnswers().follow({ assessmentId: 'a1', storedNow: () => 'Van Noor', unsent: () => [] })
    const wrapper = mount(LeftAnswerList, { props: { items: [item(1)] } })
    expect(headings(wrapper)).toEqual(['Wat jij had', 'Wat er nu staat'])
    stop()
  })

  it('copies what somebody had, and says so', async () => {
    const wrapper = mount(LeftAnswerList, { props: { items: [item(1), item(2)] } })
    const [first, second] = wrapper.findAll('nldd-button')
    await second.trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(writeText).toHaveBeenCalledWith('Tekst 2')
    expect([first, second].map((button) => button.attributes('accessible-label'))).toEqual(['Kopieer: Vraag 1', 'Gekopieerd: Vraag 2'])
    expect(texts(wrapper, '[role="status"]')).toEqual(['', 'Je antwoord is gekopieerd naar het klembord.'])

    await vi.advanceTimersByTimeAsync(2_500)
    expect(second.attributes('text')).toBe('Kopieer')
    writeText.mockRejectedValue(new Error('no'))
    await first.trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(first.attributes('text')).toBe('Kopiëren mislukt')
    wrapper.unmount()
  })

  it('takes one off the list where that is possible', async () => {
    const wrapper = mount(LeftAnswerList, { props: { items: [item(1, { mine: null }), item(2)], removable: true } })
    await wrapper.find('nldd-button[start-icon="trash"]').trigger('click')
    expect(wrapper.emitted('remove')).toEqual([[1]])
  })
})
