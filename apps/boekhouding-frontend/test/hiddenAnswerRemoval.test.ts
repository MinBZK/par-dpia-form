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

const { server, ApiError } = vi.hoisted(() => ({
  server: { version: 1, state: null as any, saves: 0, before: async () => {} },
  ApiError: class ApiError extends Error { constructor(public status: number) { super(String(status)) } },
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
  SessionExpiredError: class extends Error {},
}))

import { createApiPersistence } from '../src/ApiPersistence'

const EARLIER = '2026-11-25T09:00:00.000Z'
const answer = (value: string) => ({ value, lastEditedAt: EARLIER })
const SOURCE = '2.1.7[0]'
const DERIVED = '2.1.6[0]'
const tabs: { close: () => void }[] = []

const wait = (ms = 700) => vi.advanceTimersByTimeAsync(ms)
const onServer = () => Object.fromEntries(
  Object.entries(flattenGroupedAnswers(server.state.answers)).map(([id, { value }]) => [id, value]))

function startWith(row: Record<string, string>) {
  server.version = 5
  server.saves = 0
  server.before = async () => {}
  server.state = {
    $schema: OUTPUT_SCHEMA_URL,
    metadata: { createdAt: EARLIER, urn: 'urn:nl:dpia:3.0' },
    answers: { '2.1': [{ _index: 0, ...Object.fromEntries(Object.entries(row).map(([id, value]) => [id, answer(value)])) }] },
  }
}

async function openTab(contentInert = false) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useSchemaStore().init({ preScan: preScan as any, dpia: dpia as any, iama: iama as any })
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()
  taskStore.setActiveNamespace(FormType.DPIA)
  answerStore.setActiveNamespace(FormType.DPIA)
  const { conflictState, sync, ...persistence } = createApiPersistence('a1')
  const wrapper = mount(defineComponent({
    setup() {
      provide(PERSISTENCE_KEY, persistence)
      return () => h(Form, {
        navigation: { goToLanding() {}, goToPreScanDPIA() {}, goToDPIA() {} },
        namespace: FormType.DPIA,
        validData: useSchemaStore().getSchema(FormType.DPIA),
        showBanner: false, showNavHeader: false, showFileActions: false, autoStart: true, contentInert,
      })
    },
  }), { global: { plugins: [pinia] } })
  await wait()
  taskStore.setRootTask('2')
  await wait()

  const fire = async (selector: string, event: string, value: string) => {
    wrapper.get(selector).element.dispatchEvent(new CustomEvent(event, { detail: { value }, bubbles: true }))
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
    pick: (value: 'true' | 'false') => fire(`[name="group-2.1.6-${DERIVED}"]`, 'change', value),
    stored: () => answerStore.answers[FormType.DPIA],
    value: (id: string) => answerStore.answers[FormType.DPIA][id]?.value,
    choose: (value: 'true' | 'false') => fireAndConfirm(`[name="group-2.1.6-${DERIVED}"]`, 'change', value),
    type: (value: string) => fire(`nldd-text-field[input-id="field-2.1.7-${SOURCE}"]`, 'input', value),
    asksSource: () => wrapper.find(`[input-id="field-2.1.7-${SOURCE}"]`).exists(),
    // Every way to another section saves first. The editor then takes in what it held back.
    goTo: async (section: string) => {
      persistence.flushSave!()
      taskStore.setRootTask(section)
      await wait(1)
      if (sync.hasDeferredChanges()) sync.applyDeferredOnNavigate()
    },
    // What the editor does when the poll reports a version this tab does not hold.
    poll: () => sync.handleRemoteChange(taskStore.currentRootTaskId[FormType.DPIA]),
    update: () => sync.applyDeferredChanges(),
    question: () => conflictState.active
      ? conflictState.fields.map(({ fieldId, myFormatted, theirFormatted }) => [fieldId, myFormatted, theirFormatted])
      : null,
    decide: async (choice: 'mine' | 'theirs') => {
      conflictState.resolve(new Map(conflictState.fields.map(({ fieldId }) => [fieldId, choice])))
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
    const tab = await openTab(true)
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
