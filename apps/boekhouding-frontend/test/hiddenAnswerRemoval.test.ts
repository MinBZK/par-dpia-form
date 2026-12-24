/**
 * @vitest-environment jsdom
 *
 * An answer that hides a question removes what was filled in there. Two tabs
 * run the real Form and ApiPersistence, each with its own stores, against one
 * in-memory server with the backend's optimistic lock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, provide } from 'vue'
import { mount } from '@vue/test-utils'
import {
  useTaskStore, useAnswerStore, useSchemaStore, FormType, Form, PERSISTENCE_KEY,
  OUTPUT_SCHEMA_URL, flattenGroupedAnswers,
} from '@overheid-assessment/core'
import preScan from '../../../sources/generated/PreScanDPIA.json'
import dpia from '../../../sources/generated/DPIA.json'
import iama from '../../../sources/generated/IAMA.json'

const { server, ApiError, SessionExpiredError } = vi.hoisted(() => ({
  server: { version: 1, state: null as any, saves: 0, before: async () => {} },
  ApiError: class ApiError extends Error { constructor(public status: number) { super(String(status)) } },
  SessionExpiredError: class extends Error {},
}))

vi.mock('../src/api', () => ({
  assessments: {
    get: async () => ({
      currentVersion: server.version,
      updatedAt: `versie ${server.version}`,
      state: JSON.parse(JSON.stringify(server.state)),
    }),
    update: async (_id: string, state: any, opts: { expectedVersion: number }) => {
      const sent = JSON.parse(JSON.stringify(state))
      await server.before()
      if (opts.expectedVersion !== server.version) throw new ApiError(409)
      server.version++
      server.saves++
      server.state = sent
      return { currentVersion: server.version }
    },
  },
  ApiError,
  SessionExpiredError,
}))

vi.mock('../src/composables/useAuth', async () => {
  const { ref } = await import('vue')
  return { useAuth: () => ({ user: ref({ id: 'sam' }), sessionExpired: ref(false) }) }
})

import { createApiPersistence } from '../src/ApiPersistence'

const EARLIER = '2026-11-25T09:00:00.000Z'
const answer = (value: unknown) => ({ value, lastEditedAt: EARLIER })
const SOURCE = '2.1.7[0]'
const DERIVED = '2.1.6[0]'
const tabs: { close: () => void }[] = []

const wait = (ms = 700) => vi.advanceTimersByTimeAsync(ms)
const onServer = () => Object.fromEntries(
  Object.entries(flattenGroupedAnswers(server.state.answers)).map(([id, { value }]) => [id, value]))

const answers = (values: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(values).map(([id, value]) => [id, answer(value)]))

function startWithForm(urn: string, stored: Record<string, unknown>) {
  server.version = 5
  server.saves = 0
  server.before = async () => {}
  server.state = { $schema: OUTPUT_SCHEMA_URL, metadata: { createdAt: EARLIER, urn }, answers: stored }
}

const startWith = (row: Record<string, string>) =>
  startWithForm('urn:nl:dpia:3.0', { '2.1': [{ _index: 0, ...answers(row) }] })

async function openTab({ contentInert = false, namespace = FormType.DPIA, section = '2' } = {}) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useSchemaStore().init({ preScan: preScan as any, dpia: dpia as any, iama: iama as any })
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()
  taskStore.setActiveNamespace(namespace)
  answerStore.setActiveNamespace(namespace)
  const { conflictState, sync, ...persistence } = createApiPersistence('a1')
  const wrapper = mount(defineComponent({
    setup() {
      provide(PERSISTENCE_KEY, persistence)
      return () => h(Form, {
        navigation: { goToLanding() {}, goToPreScanDPIA() {}, goToDPIA() {} },
        namespace,
        validData: useSchemaStore().getSchema(namespace),
        showBanner: false, showNavHeader: false, showFileActions: false, autoStart: true, contentInert,
      })
    },
  }), { global: { plugins: [pinia] } })
  await wait()
  taskStore.setRootTask(section)
  await wait()

  const fire = async (selector: string, event: string, detail: object) => {
    wrapper.get(selector).element.dispatchEvent(new CustomEvent(event, { detail, bubbles: true }))
    await wait(1)
  }
  const press = async (text: string) => {
    wrapper.findAll('.confirm-delete-dialog nldd-button').find((button) => button.attributes('text') === text)!.element
      .dispatchEvent(new Event('click'))
    await wait(1)
  }
  const asks = () => {
    const dialog = wrapper.findComponent({ name: 'ConfirmDeleteDialog' })
    return dialog.exists() && dialog.props('open') === true
  }
  // A choice that takes out other answers asks first.
  const fireAndConfirm = async (...choice: Parameters<typeof fire>) => {
    await fire(...choice)
    if (asks()) await press('Ja, wijzig en verwijder')
  }
  const tab = {
    asks,
    press,
    untick: (value: string) => fire(`[name="group-1.1.2-1.1.2"][value="${value}"]`, 'change', { checked: false }),
    pick: (value: string) => fire(`[name="group-2.1.6-${DERIVED}"]`, 'change', { value }),
    value: (id: string) => answerStore.answers[namespace][id]?.value,
    choose: (value: string, taskId = '2.1.6', id = DERIVED) => fireAndConfirm(`[name="group-${taskId}-${id}"]`, 'change', { value }),
    tick: (value: string, checked: boolean) => fireAndConfirm(`[name="group-1.1.2-1.1.2"][value="${value}"]`, 'change', { checked }),
    select: async (value: string, id: string) => {
      const element = wrapper.get<HTMLSelectElement>(`select[id="${id}"]`).element
      element.value = value
      element.dispatchEvent(new Event('input'))
      await wait(1)
      if (asks()) await press('Ja, wijzig en verwijder')
    },
    type: (value: string, taskId = '2.1.7', id = SOURCE) => fire(`[input-id="field-${taskId}-${id}"]`, 'input', { value }),
    asksSource: () => wrapper.find(`[input-id="field-2.1.7-${SOURCE}"]`).exists(),
    // Every way to another section saves first. The editor then takes in what it held back.
    goTo: async (section: string) => {
      persistence.flushSave!()
      taskStore.setRootTask(section)
      await wait(1)
      if (sync.hasDeferredChanges()) sync.applyDeferredOnNavigate()
    },
    // What the editor does when the poll reports a version this tab does not hold.
    poll: () => sync.handleRemoteChange(taskStore.currentRootTaskId[namespace]),
    update: () => sync.applyDeferredChanges(),
    question: () => conflictState.active
      ? conflictState.fields.map(({ fieldId, myFormatted, theirFormatted }) => [fieldId, myFormatted, theirFormatted])
      : null,
    decide: async (choice: 'mine' | 'theirs', except: Record<string, 'mine' | 'theirs'> = {}) => {
      conflictState.resolve(new Map(conflictState.fields.map(({ fieldId }) => [fieldId, except[fieldId] ?? choice])))
      await wait()
    },
    unsaved: () => sync.hasUnsavedChanges.value,
    close: () => wrapper.unmount(),
  }
  tabs.push(tab)
  return tab
}

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  localStorage.clear()
  for (const level of ['warn', 'info', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  startWith({ '2.1.1': 'Kenteken', '2.1.6': 'true', '2.1.7': 'RDW' })
})

afterEach(() => {
  for (const tab of tabs.splice(0)) tab.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('one tab', () => {
  it('saves nothing while it asks, and nothing after "Annuleer"', async () => {
    const tab = await openTab()
    await tab.pick('false')
    await wait(5000)
    expect(tab.asks()).toBe(true)
    expect(server.saves).toBe(0)

    await tab.press('Annuleer')
    await wait(5000)
    expect(tab.asks()).toBe(false)
    expect(server.saves).toBe(0)
    expect(tab.value(DERIVED)).toBe('true')
    expect(tab.value(SOURCE)).toBe('RDW')
    expect(tab.unsaved()).toBe(false)
  })

  it('removes the answer in the same save as the "Nee", and "Ja" shows an empty question', async () => {
    const tab = await openTab()
    await tab.choose('false')
    await wait()
    expect(server.saves).toBe(1)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', [DERIVED]: 'false' })

    await tab.choose('true')
    await wait()
    expect(tab.asksSource()).toBe(true)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', [DERIVED]: 'true' })
  })

  it('saves nothing that was not answered: opening leaves a hidden answer as it is', async () => {
    startWith({ '2.1.6': 'false', '2.1.7': 'RDW' })
    const tab = await openTab()
    await wait(5000)
    expect(server.saves).toBe(0)
    expect(tab.value(SOURCE)).toBe('RDW')
  })

  it('has the removal in the save when the user leaves right after "Nee"', async () => {
    const tab = await openTab()
    await tab.choose('false')
    await tab.goTo('3')
    tab.close()
    await wait()
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', [DERIVED]: 'false' })

    const again = await openTab()
    await again.choose('true')
    await wait()
    expect(again.asksSource()).toBe(true)
    expect(again.value(SOURCE)).toBeUndefined()
  })

  it('ends where the user ended when the save is slow', async () => {
    const tab = await openTab()
    server.before = () => new Promise((resolve) => setTimeout(resolve, 3000))
    await tab.choose('false')
    await wait(1000)
    await tab.choose('true')
    await wait(10_000)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', [DERIVED]: 'true' })
    expect(tab.unsaved()).toBe(false)
  })

  it('still sends the removal after a save that failed', async () => {
    const tab = await openTab()
    server.before = async () => { throw new Error('geen verbinding') }
    await tab.choose('false')
    await wait()
    expect(onServer()[SOURCE]).toBe('RDW')
    expect(tab.unsaved()).toBe(true)

    server.before = async () => {}
    await wait(6000)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', [DERIVED]: 'false' })
  })

  it('does nothing for a reader', async () => {
    const tab = await openTab({ contentInert: true })
    await tab.choose('false')
    await wait()
    expect(server.saves).toBe(0)
    expect(tab.value(SOURCE)).toBe('RDW')
  })
})

describe('two tabs', () => {
  it('a tab that takes a "Nee" over receives the removal and saves nothing itself', async () => {
    const mine = await openTab()
    const other = await openTab()
    await mine.choose('false')
    await wait()

    await other.poll()
    expect(other.value(SOURCE)).toBe('RDW')
    expect(await other.update()).toBe('merged')
    await wait()
    expect(other.asksSource()).toBe(false)
    expect(other.value(SOURCE)).toBeUndefined()
    expect(server.saves).toBe(1)

    await other.choose('true')
    await wait()
    expect(other.value(SOURCE)).toBeUndefined()
    await mine.poll()
    await mine.update()
    expect(mine.asksSource()).toBe(true)
    expect(mine.value(SOURCE)).toBeUndefined()
  })

  it.each([
    ['theirs', { [DERIVED]: 'false', [SOURCE]: 'RDW en CBS' }],
    ['mine', { [DERIVED]: 'false' }],
  ] as const)('text first, then "Nee": the save asks (%s)', async (choice, result) => {
    const mine = await openTab()
    const other = await openTab()
    await other.type('RDW en CBS')
    await wait()
    await mine.choose('false')
    await wait()
    expect(mine.question()).toEqual([[SOURCE, 'Leeg', 'RDW en CBS']])

    await mine.decide(choice)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', ...result })
    // The choice for one field takes nothing out itself.
    await mine.choose('true')
    await wait()
    expect(mine.value(SOURCE)).toBe(choice === 'theirs' ? 'RDW en CBS' : undefined)
  })

  it.each([
    ['mine', { [DERIVED]: 'false', [SOURCE]: 'RDW en CBS' }],
    ['theirs', { [DERIVED]: 'false' }],
  ] as const)('"Nee" first, then the save of the text: that one asks (%s)', async (choice, result) => {
    const mine = await openTab()
    const other = await openTab()
    await mine.choose('false')
    await wait()
    await other.type('RDW en CBS')
    await wait()
    expect(other.question()).toEqual([[SOURCE, 'RDW en CBS', 'Leeg']])

    await other.decide(choice)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', ...result })
  })

  it('"Nee" first, then a poll with unsaved text on screen: the save asks', async () => {
    const mine = await openTab()
    const other = await openTab()
    await mine.choose('false')
    await wait()
    await other.type('RDW en CBS')
    await other.poll()
    expect(other.value(SOURCE)).toBe('RDW en CBS')
    await wait()
    expect(other.question()).toEqual([[SOURCE, 'RDW en CBS', 'Leeg']])
  })

  it('"Nee" first, then a poll and more typing before the update: the update asks', async () => {
    const mine = await openTab()
    const other = await openTab()
    await mine.choose('false')
    await wait()
    await other.poll()
    await other.type('RDW en CBS')
    expect(await other.update()).toBe('conflict')
    expect(other.question()).toEqual([[SOURCE, 'RDW en CBS', 'Leeg']])
  })

  it('newer text that this tab knows of but does not show yet: "Nee" asks', async () => {
    const mine = await openTab()
    const other = await openTab()
    await other.type('RDW en CBS')
    await wait()
    await mine.poll()
    await mine.choose('false')
    await wait()
    expect(mine.question()).toEqual([[SOURCE, 'Leeg', 'RDW en CBS']])
  })

  it('newer text that arrives while "Nee" still asks is not removed unseen', async () => {
    const mine = await openTab()
    const other = await openTab()
    await other.type('RDW en CBS')
    await wait()
    await mine.type('Kentekens', '2.1.1', '2.1.1[0]')
    await mine.pick('false')
    await wait(3000)
    expect(mine.value(SOURCE)).toBe('RDW en CBS')

    await mine.press('Ja, wijzig en verwijder')
    await wait()
    expect(mine.asks()).toBe(false)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kentekens', [DERIVED]: 'true', [SOURCE]: 'RDW en CBS' })
  })

  it('an old text does not come back over what a colleague did since', async () => {
    const mine = await openTab()
    const other = await openTab()
    const takeOver = async (tab: typeof mine) => {
      await tab.poll()
      await tab.update()
      await wait()
    }
    await mine.choose('false')
    await wait()
    await takeOver(other)
    await other.choose('true')
    await other.type('CBS')
    await other.choose('false')
    await wait()
    await takeOver(mine)
    await mine.choose('true')
    await wait()
    expect(mine.asksSource()).toBe(true)
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', [DERIVED]: 'true' })
  })

  it.each(['text', '"Nee"'])('a first text is never lost, with the %s first', async (first) => {
    startWith({ '2.1.1': 'Kenteken', '2.1.6': 'true' })
    const mine = await openTab()
    const other = await openTab()
    const steps = [() => other.type('RDW'), () => mine.choose('false')]
    for (const step of first === 'text' ? steps : steps.reverse()) {
      await step()
      await wait()
    }
    expect([mine.question(), other.question()]).toEqual([null, null])
    expect(onServer()).toEqual({ '2.1.1[0]': 'Kenteken', [DERIVED]: 'false', [SOURCE]: 'RDW' })
  })

  it.each([
    ['', false], [', with the offer to update on screen', true],
  ])('text of somebody who goes to the next section right after typing: the save asks%s', async (_name, polled) => {
    const mine = await openTab()
    const other = await openTab()
    await mine.choose('false')
    await wait()
    if (polled) await other.poll()
    await other.type('RDW en CBS')
    await other.goTo('3')
    await other.poll()
    await wait()
    expect(other.question()).toEqual([[SOURCE, 'RDW en CBS', 'Leeg']])
  })
})

describe('a question above it that both changed', () => {
  const OTHER = 'Categorie gewone persoonsgegevens: Overige'
  const CONTENT = 'Categorie gewone persoonsgegevens: Content'
  const PEOPLE = 'Categorie gewone persoonsgegevens: Demografische gegevens'
  const openPreScan = (section = '1') => openTab({ namespace: FormType.PRE_SCAN, section })
  type Tab = Awaited<ReturnType<typeof openTab>>

  const hide = (tab: Tab) => tab.tick(OTHER, false)
  const keep = (tab: Tab) => tab.tick(PEOPLE, true)
  const hidden = { '1.1.1': 'true', '1.1.2': [CONTENT] }
  const kept = { '1.1.1': 'true', '1.1.2': [OTHER, CONTENT, PEOPLE], '1.1.3': 'Kenteken' }

  beforeEach(() => {
    startWithForm('urn:nl:prescan', answers({ '1.1.1': 'true', '1.1.2': [OTHER, CONTENT], '1.1.3': 'Kenteken' }))
  })

  // How what the colleague saved gets to the tab that has its own answer.
  const meetsInSave = async (theirs: (tab: Tab) => Promise<void>, mine: (tab: Tab) => Promise<void>) => {
    const tab = await openPreScan()
    const other = await openPreScan()
    await theirs(other)
    await wait()
    await mine(tab)
    await wait()
    return tab
  }
  const meetsInUpdate = async (theirs: (tab: Tab) => Promise<void>, mine: (tab: Tab) => Promise<void>) => {
    const tab = await openPreScan()
    const other = await openPreScan()
    await theirs(other)
    await wait()
    await tab.poll()
    await mine(tab)
    expect(await tab.update()).toBe('conflict')
    return tab
  }
  const meetsWhileLeaving = async (theirs: (tab: Tab) => Promise<void>, mine: (tab: Tab) => Promise<void>) => {
    const tab = await openPreScan()
    const other = await openPreScan()
    await theirs(other)
    await wait()
    await tab.poll()
    await mine(tab)
    await tab.goTo('2')
    return tab
  }
  const meetsAfterLogin = async (theirs: (tab: Tab) => Promise<void>, mine: (tab: Tab) => Promise<void>) => {
    const tab = await openPreScan()
    server.before = async () => { throw new SessionExpiredError() }
    await mine(tab)
    await wait()
    tab.close()
    tabs.splice(0)
    server.before = async () => {}
    // What the session kept is this user's. The colleague has a browser of their own.
    const list = Object.entries({ ...sessionStorage })
    sessionStorage.clear()
    await theirs(await openPreScan())
    await wait()
    for (const [key, value] of list) sessionStorage.setItem(key, value)
    return openPreScan()
  }

  describe.each([
    ['the save', meetsInSave],
    ['"Bijwerken"', meetsInUpdate],
    ['leaving the section', meetsWhileLeaving],
    ['a new login', meetsAfterLogin],
  ])('that asks on %s', (_name, meets) => {
    it.each([
      ['I hide it and take theirs', keep, hide, 'theirs', kept],
      ['I hide it and take mine', keep, hide, 'mine', hidden],
      ['a colleague hid it and I take mine', hide, keep, 'mine', kept],
      ['a colleague hid it and I take theirs', hide, keep, 'theirs', hidden],
    ] as const)('leaves no question without its text: %s', async (_case, theirs, mine, choice, result) => {
      const tab = await meets(theirs, mine)
      expect(tab.question()?.map(([id]) => id)).toEqual(['1.1.2'])
      await tab.decide(choice)
      expect(onServer()).toEqual(result)
      expect(tab.value('1.1.3')).toBe((result as Record<string, unknown>)['1.1.3'])
      expect(tab.unsaved()).toBe(false)
    })
  })

  it('keeps the box a colleague ticks while mine still asks', async () => {
    const tab = await openPreScan()
    const other = await openPreScan()
    await keep(other)
    await wait()
    await tab.type('Kentekens', '1.1.3', '1.1.3')
    await tab.untick(OTHER)
    await wait(3000)
    await tab.press('Ja, wijzig en verwijder')
    await wait()
    expect(onServer()).toEqual({ ...kept, '1.1.3': 'Kentekens' })
  })

  it('removes the text for good when the box goes off again after "theirs"', async () => {
    const tab = await meetsInSave(keep, hide)
    await tab.decide('theirs')
    await hide(tab)
    await wait()
    expect(onServer()).not.toHaveProperty(['1.1.3'])
    await tab.tick(OTHER, true)
    await wait()
    expect(onServer()).not.toHaveProperty(['1.1.3'])
  })

  it('keeps the newer text when only the "Leeg" next to it is chosen', async () => {
    const tab = await meetsInSave(async (other) => {
      await keep(other)
      await other.type('Kenteken en BSN', '1.1.3', '1.1.3')
    }, hide)
    expect(tab.question()?.map(([id]) => id)).toEqual(['1.1.2', '1.1.3'])
    await tab.decide('theirs', { '1.1.3': 'mine' })
    expect(onServer()).toEqual({ ...kept, '1.1.3': 'Kenteken en BSN' })
  })

  it.each(['mine', 'theirs'] as const)('leaves empty what a colleague left empty in a question they show (%s)', async (choice) => {
    const tab = await meetsInSave(async (first) => {
      await hide(first)
      await wait()
      await first.tick(OTHER, true)
    }, keep)
    expect(tab.question()?.map(([id]) => id)).toEqual(['1.1.2'])
    await tab.decide(choice)
    expect(onServer()['1.1.2']).toContain(OTHER)
    expect(onServer()).not.toHaveProperty(['1.1.3'])
  })

  it('stays when a poll in another section takes the answer that hid it away', async () => {
    const tab = await openPreScan()
    const other = await openPreScan()
    await keep(other)
    await wait()
    server.before = async () => { throw new Error('geen verbinding') }
    await hide(tab)
    await tab.goTo('2')
    await tab.poll()
    server.before = async () => {}
    await wait(10_000)
    expect(onServer()).toEqual(kept)
    expect(tab.unsaved()).toBe(false)
  })

  it('stays when the section is left while another save is still out, so nothing could ask', async () => {
    const tab = await openPreScan()
    const other = await openPreScan()
    await keep(other)
    await wait()
    server.before = () => new Promise((resolve) => setTimeout(resolve, 5000))
    await tab.choose('false', '1.2.1', '1.2.1')
    await wait(600)
    const poll = tab.poll()
    await wait(2500)
    await poll
    await hide(tab)
    await tab.goTo('2')
    await wait(20_000)
    expect(tab.question()).toBeNull()
    expect(onServer()).toEqual({ ...kept, '1.2.1': 'false' })
  })

  it('keeps over a login only what the edit shows, next to the edit', async () => {
    Object.assign(server.state.answers, answers({ '1.2.1': 'false', '1.2.2': ['Verborgen'], '3.1': ['Los'] }))
    const tab = await openPreScan()
    server.before = async () => { throw new SessionExpiredError() }
    await keep(tab)
    await wait()
    const [list] = Object.values({ ...sessionStorage }).map((value) => JSON.parse(value))
    expect(list.entries.map(([id]: [string]) => id)).toEqual(['1.1.2'])
    expect(list.behind).toEqual({ '1.1.3': answer('Kenteken') })
  })

  /** A colleague gives the answer that is there already, which hides nothing. */
  const answeredAgain = (id: string) => {
    flattenGroupedAnswers(server.state.answers)[id].lastEditedAt = '2026-06-01T09:00:00.000Z'
    server.version++
  }

  it('goes for a dropdown in a row as well', async () => {
    const LEVEL = 'field-17.1.4-17.1.4[0]'
    const openRisks = () => openTab({ section: '17' })
    startWithForm('urn:nl:dpia:3.0', { '17.1': [{ _index: 0, ...answers({ '17.1.4': 'hoog', '17.1.5': 'Maatregel' }) }] })
    const mine = await openRisks()
    answeredAgain('17.1.4[0]')
    await mine.select('laag', LEVEL)
    await wait()
    expect(mine.question()?.map(([id]) => id)).toEqual(['17.1.4[0]'])
    await mine.decide('theirs')
    expect(onServer()).toEqual({ '17.1.4[0]': 'hoog', '17.1.5[0]': 'Maatregel' })
  })

  it('goes for a chain of questions', async () => {
    const chain = { '1.3.1': 'false', '1.3.2': 'true', '1.3.4': 'Uitleg' }
    const openIama = () => openTab({ namespace: FormType.IAMA, section: '1.0' })
    // Stored with the last question first, so one round is not enough.
    startWithForm('urn:nl:iama:2.0', answers({ '1.3.4': 'Uitleg', '1.3.2': 'true', '1.3.1': 'false' }))
    const mine = await openIama()
    answeredAgain('1.3.1')
    await mine.choose('true', '1.3.1', '1.3.1')
    await wait()
    expect(mine.question()?.map(([id]) => id)).toEqual(['1.3.1'])
    await mine.decide('theirs')
    expect(onServer()).toEqual(chain)
  })
})
