import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import SaveStatusIndicator from '../../src/components/SaveStatusIndicator.vue'
import type { SaveState, SaveStatus } from '../../src/persistence'

function mountStatus(status: SaveStatus) {
  const wrapper = mount(SaveStatusIndicator, { props: { status } })
  return {
    wrapper,
    label: () => wrapper.find('nldd-text p').text(),
    dotColor: () => wrapper.find('nldd-badge').attributes('color'),
    announcement: () => wrapper.find('[role="status"]').text(),
    set: (next: SaveStatus) => wrapper.setProps({ status: next }),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 2, 20, 14, 30))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SaveStatusIndicator: what it says', () => {
  it.each<[SaveState, string, string]>([
    ['saved', 'Opgeslagen', 'success'],
    ['saving', 'Wordt opgeslagen...', 'neutral'],
    ['unsaved', 'Nog niet opgeslagen', 'critical'],
  ])('%s reads "%s" next to a %s dot', (state, text, color) => {
    const status = mountStatus({ state })

    expect(status.label()).toBe(text)
    expect(status.dotColor()).toBe(color)
  })

  it('adds the time of the last save to "Opgeslagen"', () => {
    const status = mountStatus({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 32, 59) })

    expect(status.label()).toBe('Opgeslagen om 14:32')
  })

  it('leaves the time out of the other states', () => {
    const status = mountStatus({ state: 'unsaved', savedAt: new Date(2026, 2, 20, 9, 5) })

    expect(status.label()).toBe('Nog niet opgeslagen')
  })

  it('carries the meaning in the word: the dot is hidden from assistive technology', () => {
    const { wrapper } = mountStatus({ state: 'unsaved' })

    expect(wrapper.find('nldd-badge').attributes('decorative')).toBeDefined()
    expect(wrapper.find('nldd-badge').attributes('text')).toBeUndefined()
    expect(wrapper.find('nldd-text p').exists()).toBe(true)
  })

  it('sets only "Nog niet opgeslagen" in bold', async () => {
    const status = mountStatus({ state: 'saved' })
    expect(status.wrapper.get('nldd-text').attributes('weight')).toBe('regular')

    await status.set({ state: 'unsaved' })
    expect(status.wrapper.get('nldd-text').attributes('weight')).toBe('bold')
  })
})

describe('SaveStatusIndicator: no flicker', () => {
  it('does not mention a save that is over within a second', async () => {
    const status = mountStatus({ state: 'saved' })

    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(600)
    expect(status.label()).toBe('Opgeslagen')

    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })
    expect(status.label()).toBe('Opgeslagen om 14:30')

    await vi.advanceTimersByTimeAsync(5000)
    expect(status.label()).toBe('Opgeslagen om 14:30')
  })

  it('says "Wordt opgeslagen..." once saving has gone on for a second', async () => {
    const status = mountStatus({ state: 'saved' })

    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(999)
    expect(status.label()).toBe('Opgeslagen')

    await vi.advanceTimersByTimeAsync(1)
    expect(status.label()).toBe('Wordt opgeslagen...')
    expect(status.dotColor()).toBe('neutral')
  })

  it('keeps "Wordt opgeslagen..." up for a second when the save ends right after it appeared', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(1000)

    await vi.advanceTimersByTimeAsync(150)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })
    expect(status.label()).toBe('Wordt opgeslagen...')

    await vi.advanceTimersByTimeAsync(849)
    expect(status.label()).toBe('Wordt opgeslagen...')
    await vi.advanceTimersByTimeAsync(1)
    expect(status.label()).toBe('Opgeslagen om 14:30')
  })

  it('stays on "Wordt opgeslagen..." when the next edit comes before it would have left', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(1100)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })

    await vi.advanceTimersByTimeAsync(300)
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(5000)

    expect(status.label()).toBe('Wordt opgeslagen...')
  })

  it('leaves "Wordt opgeslagen..." at once when it has been up long enough', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(3000)

    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })

    expect(status.label()).toBe('Opgeslagen om 14:30')
  })

  it('counts a full second again for a save that starts right after a quick one', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(600)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })
    await vi.advanceTimersByTimeAsync(200)

    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(999)
    expect(status.label()).toBe('Opgeslagen om 14:30')

    await vi.advanceTimersByTimeAsync(1)
    expect(status.label()).toBe('Wordt opgeslagen...')
  })

  it('shows a state it was mounted with right away, and keeps saving up for its second too', async () => {
    await vi.advanceTimersByTimeAsync(5000)
    const status = mountStatus({ state: 'saving' })
    expect(status.label()).toBe('Wordt opgeslagen...')

    await vi.advanceTimersByTimeAsync(100)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })
    expect(status.label()).toBe('Wordt opgeslagen...')

    await vi.advanceTimersByTimeAsync(900)
    expect(status.label()).toBe('Opgeslagen om 14:30')
  })

  it('does not put off "Wordt opgeslagen..." when the status is reported again while it waits', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })

    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(300)
      await status.set({ state: 'saving' })
    }
    expect(status.label()).toBe('Opgeslagen')

    await vi.advanceTimersByTimeAsync(100)
    expect(status.label()).toBe('Wordt opgeslagen...')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves "Wordt opgeslagen..." at the moment it set, with the last status that came in', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(1000)

    await vi.advanceTimersByTimeAsync(300)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })
    await vi.advanceTimersByTimeAsync(300)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 31) })
    await vi.advanceTimersByTimeAsync(399)
    expect(status.label()).toBe('Wordt opgeslagen...')

    await vi.advanceTimersByTimeAsync(1)
    expect(status.label()).toBe('Opgeslagen om 14:31')
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['forward', 2026, 'the line would leave at once'],
    ['back', 2025, 'the line would stay for a year'],
  ])('keeps "Wordt opgeslagen..." up for one second when the clock of the computer is set %s', async (_, year) => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(status.label()).toBe('Wordt opgeslagen...')

    vi.setSystemTime(new Date(year, 11, 31))
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })
    expect(status.label()).toBe('Wordt opgeslagen...')

    await vi.advanceTimersByTimeAsync(1000)
    expect(status.label()).toBe('Opgeslagen om 14:30')
  })

  it('counts the second that "Wordt opgeslagen..." stays from when it appeared, not from a later report of the same save', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(status.label()).toBe('Wordt opgeslagen...')

    await vi.advanceTimersByTimeAsync(900)
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(100)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 30) })

    expect(status.label()).toBe('Opgeslagen om 14:30')
  })

  it('shows a failure without waiting when saving was not on screen', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(200)

    await status.set({ state: 'unsaved' })

    expect(status.label()).toBe('Nog niet opgeslagen')
    expect(status.dotColor()).toBe('critical')
  })

  it('drops its timers when it is taken away', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'unsaved' })
    await status.set({ state: 'saving' })
    expect(vi.getTimerCount()).toBe(2)

    status.wrapper.unmount()

    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('SaveStatusIndicator: what a screen reader hears', () => {
  it('announces through one polite live region that starts out empty', () => {
    const { wrapper, announcement } = mountStatus({ state: 'saved' })

    const regions = wrapper.findAll('[aria-live]')
    expect(regions).toHaveLength(1)
    expect(regions[0].attributes('aria-live')).toBe('polite')
    expect(regions[0].attributes('role')).toBe('status')
    expect(regions[0].classes()).toContain('sr-only')
    expect(announcement()).toBe('')
  })

  it('says nothing about ordinary saves, however many pass by', async () => {
    const status = mountStatus({ state: 'saved' })

    for (const minute of [31, 32, 33]) {
      await status.set({ state: 'saving' })
      await vi.advanceTimersByTimeAsync(2500)
      expect(status.announcement()).toBe('')
      await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, minute) })
      expect(status.announcement()).toBe('')
    }
  })

  it('announces a failure once, and the recovery once, without the time', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'saving' })
    expect(status.announcement()).toBe('')

    await status.set({ state: 'unsaved' })
    expect(status.announcement()).toBe('Nog niet opgeslagen')

    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 40) })
    expect(status.announcement()).toBe('Opgeslagen')
  })

  it('empties the live region five seconds after an announcement, so no stale words are left to find', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'unsaved' })

    await vi.advanceTimersByTimeAsync(4999)
    expect(status.announcement()).toBe('Nog niet opgeslagen')
    await vi.advanceTimersByTimeAsync(1)
    expect(status.announcement()).toBe('')

    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 40) })
    expect(status.announcement()).toBe('Opgeslagen')
    await vi.advanceTimersByTimeAsync(5000)
    expect(status.announcement()).toBe('')
  })

  it('gives a recovery its own five seconds when it follows the failure closely', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'unsaved' })
    await vi.advanceTimersByTimeAsync(3000)
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 40) })

    await vi.advanceTimersByTimeAsync(4999)
    expect(status.announcement()).toBe('Opgeslagen')
    await vi.advanceTimersByTimeAsync(1)
    expect(status.announcement()).toBe('')
  })

  it('does not repeat a failure that is still the same failure after another attempt', async () => {
    const status = mountStatus({ state: 'saved' })
    await status.set({ state: 'unsaved' })
    expect(status.announcement()).toBe('Nog niet opgeslagen')

    await vi.advanceTimersByTimeAsync(3000)
    await status.set({ state: 'saving' })
    await status.set({ state: 'unsaved' })
    // Set again, the words would stay for five seconds from here.
    await vi.advanceTimersByTimeAsync(2000)
    expect(status.announcement()).toBe('')

    await status.set({ state: 'saved' })
    expect(status.announcement()).toBe('Opgeslagen')
  })

  it('says nothing when the save it was mounted during ends well: nothing changed for the user', async () => {
    const status = mountStatus({ state: 'saving' })

    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 40) })
    await vi.advanceTimersByTimeAsync(2000)
    expect(status.announcement()).toBe('')

    await status.set({ state: 'unsaved' })
    expect(status.announcement()).toBe('Nog niet opgeslagen')
  })

  it('does announce that the save it was mounted during failed', async () => {
    const status = mountStatus({ state: 'saving' })

    await status.set({ state: 'unsaved' })

    expect(status.announcement()).toBe('Nog niet opgeslagen')
  })

  it('announces a failure it was mounted with a second after it entered the page', async () => {
    const status = mountStatus({ state: 'unsaved' })
    expect(status.announcement()).toBe('')

    await vi.advanceTimersByTimeAsync(999)
    expect(status.announcement()).toBe('')
    await vi.advanceTimersByTimeAsync(1)
    expect(status.announcement()).toBe('Nog niet opgeslagen')

    await vi.advanceTimersByTimeAsync(4999)
    expect(status.announcement()).toBe('Nog niet opgeslagen')
    await vi.advanceTimersByTimeAsync(1)
    expect(status.announcement()).toBe('')
  })

  it.each<SaveState>(['saved', 'saving'])('announces nothing for the state %s it was mounted with', async (state) => {
    const status = mountStatus({ state })

    await vi.advanceTimersByTimeAsync(1000)

    expect(status.announcement()).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('lets other news go first when it comes within the second after it was mounted with a failure', async () => {
    const status = mountStatus({ state: 'unsaved' })
    await vi.advanceTimersByTimeAsync(600)

    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 40) })
    expect(status.announcement()).toBe('Opgeslagen')

    await vi.advanceTimersByTimeAsync(4999)
    expect(status.announcement()).toBe('Opgeslagen')
    await vi.advanceTimersByTimeAsync(1)
    expect(status.announcement()).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still announces the failure it was mounted with when a save starts within that second', async () => {
    const status = mountStatus({ state: 'unsaved' })
    await vi.advanceTimersByTimeAsync(300)

    await status.set({ state: 'saving' })
    await vi.advanceTimersByTimeAsync(699)
    expect(status.announcement()).toBe('')
    await vi.advanceTimersByTimeAsync(1)

    expect(status.announcement()).toBe('Nog niet opgeslagen')
  })

  it('never moves focus', async () => {
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    const status = mountStatus({ state: 'saved' })

    await status.set({ state: 'unsaved' })
    await status.set({ state: 'saved', savedAt: new Date(2026, 2, 20, 14, 40) })

    expect(document.activeElement).toBe(outside)
    expect(status.wrapper.find('[tabindex]').exists()).toBe(false)
    outside.remove()
  })
})
