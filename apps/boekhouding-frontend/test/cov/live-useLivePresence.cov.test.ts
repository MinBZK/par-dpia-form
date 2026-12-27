import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, nextTick, ref, type Ref } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { FormField, FormType, useTaskStore, type FlatTask } from '@overheid-assessment/core'
import {
  ANNOUNCE_DELAY_MS,
  HIDDEN_AFTER_MS,
  LEAVE_GRACE_MS,
  POSITION_DELAY_MS,
  useLivePresence,
} from '../../src/live/useLivePresence'
import { fakeLiveProviderLoader, type FakeLiveProvider } from '../helpers/fakeLiveProvider'

const { config, getToken } = vi.hoisted(() => ({
  config: { liveEnabled: true },
  getToken: vi.fn(async () => 'token-1'),
}))

vi.mock('../../src/config', () => ({ getConfig: () => config }))
vi.mock('../../src/composables/useAuth', () => ({ useAuth: () => ({ getToken }) }))

const ASSESSMENT_ID = '0b7e2c1a-5d3f-4e8a-9c6b-1f2a3b4c5d6e'
const SELF = 'u-sam'

function textTask(id: string): FlatTask {
  return { id, task: `Vraag ${id}`, type: ['text_input'], parentId: null, childrenIds: [] }
}

type Live = ReturnType<typeof useLivePresence>

let live: Live
let wrapper: VueWrapper
let load: ReturnType<typeof fakeLiveProviderLoader>['load']
let providers: FakeLiveProvider[]
let taskStore: ReturnType<typeof useTaskStore>
let hidden: boolean
// Whether the reader of this tab can only read the answers.
let contentReadonly: Ref<boolean>
let windowHasFocus: boolean
// How often a field rendered again, per instance id.
let fieldUpdates: string[]

// The editor in small: the composable in the parent, real fields below it.
function mountEditor(): void {
  wrapper = mount(
    defineComponent({
      components: { FormField },
      setup() {
        live = useLivePresence(ASSESSMENT_ID, contentReadonly, load)
        return { live, first: textTask('2.1'), second: textTask('2.2') }
      },
      template: `<div>
        <p role="status">{{ live.announcement.value }}</p>
        <FormField :task="first" instanceId="2.1[0]" label="Naam van de verwerking" />
        <FormField :task="second" instanceId="2.2[0]" label="Doel" />
      </div>`,
    }),
    {
      attachTo: document.body,
      global: {
        mixins: [{
          updated(this: { $options: { __name?: string }; $props: { instanceId?: string } }) {
            if (this.$options.__name === 'FormField') fieldUpdates.push(this.$props.instanceId!)
          },
        }],
      },
    },
  )
}

// Mounted, connected and past the session signal, with the form started.
async function openEditor(): Promise<FakeLiveProvider> {
  mountEditor()
  await live.connect()
  const provider = providers[0]
  provider.logIn()
  provider.receiveSignal({ type: 'session', userId: SELF, role: 'editor' })
  live.formStarted()
  await settle(POSITION_DELAY_MS)
  return provider
}

// After a drop and the wait that follows it: the provider of the next socket,
// logged in.
function reconnected(): FakeLiveProvider {
  expect(providers).toHaveLength(2)
  providers[1].logIn()
  return providers[1]
}

async function settle(ms = 0): Promise<void> {
  await nextTick()
  vi.advanceTimersByTime(ms)
  await nextTick()
}

function tab(clientId: number, id: string, name: string, section: string | null = null, field: string | null = null, namespace = 'dpia') {
  return { clientId, user: { id, name }, namespace, section, field }
}

const noor = (section: string | null = '2', field: string | null = null, clientId = 11) =>
  tab(clientId, 'u-noor', 'Noor de Vries', section, field)
const ali = (section: string | null = '3', field: string | null = null) =>
  tab(21, 'u-ali', 'Ali Yılmaz', section, field)
const self = () => tab(1, SELF, 'Sam Jansen', '0')

function fieldGroup(instanceId: string): HTMLElement {
  const index = instanceId === '2.1[0]' ? 0 : 1
  return wrapper.findAll('.field-group')[index].element as HTMLElement
}

function avatarsAt(instanceId: string): string[] {
  const index = instanceId === '2.1[0]' ? 0 : 1
  return wrapper.findAll('.form-field__colleagues')[index]
    .findAll('nldd-avatar').map((avatar) => avatar.attributes('name')!)
}

function focusField(instanceId: string): void {
  fieldGroup(instanceId).querySelector('nldd-text-field')!
    .dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
}

function leaveField(instanceId: string): void {
  fieldGroup(instanceId).querySelector('nldd-text-field')!
    .dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
}

function setHidden(value: boolean): void {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  taskStore = useTaskStore()
  taskStore.setActiveNamespace(FormType.DPIA)
  config.liveEnabled = true
  getToken.mockClear()
  ;({ load, providers } = fakeLiveProviderLoader())
  hidden = false
  contentReadonly = ref(false)
  windowHasFocus = true
  fieldUpdates = []
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(document, 'hasFocus').mockImplementation(() => windowHasFocus)
})

afterEach(() => {
  wrapper.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('with the flag off', () => {
  beforeEach(() => {
    config.liveEnabled = false
  })

  it('loads no live code, however the editor is used', async () => {
    mountEditor()
    await live.connect()
    live.formStarted()
    focusField('2.1[0]')
    taskStore.currentRootTaskId[FormType.DPIA] = '3'
    setHidden(true)
    await settle(HIDDEN_AFTER_MS)
    setHidden(false)
    await settle(POSITION_DELAY_MS)

    expect(load).not.toHaveBeenCalled()
    expect(live.enabled).toBe(false)
    expect(live.state.value).toBe('off')
    expect(live.people.value).toEqual([])
  })

  it('leaves every field as it was: no room kept, no focus followed', () => {
    mountEditor()
    expect(wrapper.find('.form-field__footer').exists()).toBe(false)
    expect(wrapper.find('.form-field__actions').exists()).toBe(false)
  })
})

describe('the connection of an open assessment', () => {
  it('waits for the editor to ask before it connects', async () => {
    mountEditor()
    await settle(60_000)
    expect(load).not.toHaveBeenCalled()
    expect(live.state.value).toBe('off')

    await live.connect()
    expect(load).toHaveBeenCalledTimes(1)
    expect(providers[0].options.name).toBe(ASSESSMENT_ID)
    expect(live.state.value).toBe('connecting')
    providers[0].options.onAuthenticated()
    expect(live.state.value).toBe('connected')
  })

  it('logs in with the token of the signed-in user, fetched when asked for', async () => {
    mountEditor()
    await live.connect()
    expect(getToken).not.toHaveBeenCalled()
    await expect(providers[0].options.token()).resolves.toBe('token-1')
    expect(getToken).toHaveBeenCalledTimes(1)
  })

  it('passes signals on to whoever subscribes', async () => {
    const provider = await openEditor()
    const changed = vi.fn()
    live.onSignal('changed', changed)
    provider.receiveSignal({ type: 'changed' })
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('hands on what the connection knows of the session, and sends over it', async () => {
    const provider = await openEditor()
    provider.receiveSignal({ type: 'session', userId: 'user-7', role: 'editor', road: { maxBytes: 1000 } })
    live.send({ type: 'write' })

    expect(live.session.value).toEqual({ userId: 'user-7', role: 'editor', maxUpdateBytes: 1000 })
    expect(provider.sendStateless).toHaveBeenCalledExactlyOnceWith('{"type":"write"}')
  })
})

describe('where this tab is', () => {
  it('says nothing before the form has started', async () => {
    mountEditor()
    await live.connect()
    const provider = providers[0]
    focusField('2.1[0]')
    await settle(10 * POSITION_DELAY_MS)

    expect(provider.localState).toBeNull()
    expect(provider.published.every((state) => state === null)).toBe(true)
  })

  it('publishes type and step once the form has started, without a user', async () => {
    const provider = await openEditor()
    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })
  })

  it('publishes for a reader who started before the connection was there', async () => {
    mountEditor()
    live.formStarted()
    await settle(POSITION_DELAY_MS)
    await live.connect()
    expect(providers[0].localState).toEqual({ namespace: 'dpia', section: '0', field: null })
  })

  it('follows the focus into a field and out of it', async () => {
    const provider = await openEditor()

    focusField('2.1[0]')
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: '2.1[0]' })

    leaveField('2.1[0]')
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })
  })

  // A field is where someone works on an answer.
  it('reports the step and no field for someone who can only read', async () => {
    contentReadonly.value = true
    const provider = await openEditor()
    const sent = provider.published.length

    focusField('2.1[0]')
    await settle(POSITION_DELAY_MS)

    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })
    expect(provider.published).toHaveLength(sent)
  })

  it('gives the field up when the answers become read-only with the focus in it', async () => {
    const provider = await openEditor()
    focusField('2.1[0]')
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toMatchObject({ field: '2.1[0]' })

    contentReadonly.value = true
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })

    // The focus never left, so with the right to answer the field is back.
    contentReadonly.value = false
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toMatchObject({ field: '2.1[0]' })
  })

  // The page loaded as editor. The server sends the new role when it changes.
  it.each(['viewer', 'commenter'])(
    'gives the field up when the role is lowered to %s with the focus in it',
    async (role) => {
      const provider = await openEditor()
      focusField('2.1[0]')
      await settle(POSITION_DELAY_MS)
      expect(provider.localState).toMatchObject({ field: '2.1[0]' })

      provider.receiveSignal({ type: 'session', userId: SELF, role })
      await settle(POSITION_DELAY_MS)
      expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })

      focusField('2.2[0]')
      await settle(POSITION_DELAY_MS)
      expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })

      provider.receiveSignal({ type: 'session', userId: SELF, role: 'editor' })
      await settle(POSITION_DELAY_MS)
      expect(provider.localState).toMatchObject({ field: '2.2[0]' })
    },
  )

  it.each(['owner', 'editor'])('keeps the field when the session signal says %s again', async (role) => {
    const provider = await openEditor()
    focusField('2.1[0]')
    await settle(POSITION_DELAY_MS)
    const sent = provider.published.length

    provider.receiveSignal({ type: 'session', userId: SELF, role })
    await settle(POSITION_DELAY_MS)

    expect(provider.localState).toMatchObject({ field: '2.1[0]' })
    expect(provider.published).toHaveLength(sent)
  })

  it('reports no field for a page that loaded read-only, whatever role the server names', async () => {
    contentReadonly.value = true
    const provider = await openEditor()

    focusField('2.1[0]')
    await settle(POSITION_DELAY_MS)

    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })
  })

  it('sends one message for tabbing through fields, not one per field', async () => {
    const provider = await openEditor()
    const sent = provider.published.length

    for (let round = 0; round < 5; round++) {
      focusField('2.1[0]')
      await settle(POSITION_DELAY_MS - 50)
      leaveField('2.1[0]')
      focusField('2.2[0]')
      await settle(POSITION_DELAY_MS - 50)
      leaveField('2.2[0]')
    }
    focusField('2.2[0]')
    expect(provider.published).toHaveLength(sent)
    await settle(POSITION_DELAY_MS)

    expect(provider.published).toHaveLength(sent + 1)
    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: '2.2[0]' })
  })

  it('does not let the field that was left take the focus from the next one', async () => {
    const provider = await openEditor()
    focusField('2.1[0]')
    focusField('2.2[0]')
    leaveField('2.1[0]')
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toMatchObject({ field: '2.2[0]' })
  })

  it('keeps the field while the reader is in another window', async () => {
    const provider = await openEditor()
    focusField('2.1[0]')
    await settle(POSITION_DELAY_MS)

    windowHasFocus = false
    leaveField('2.1[0]')
    await settle(POSITION_DELAY_MS)

    expect(provider.localState).toMatchObject({ field: '2.1[0]' })
  })

  it('follows to another step and drops the field of the step it left', async () => {
    const provider = await openEditor()
    focusField('2.1[0]')
    await settle(POSITION_DELAY_MS)

    taskStore.currentRootTaskId[FormType.DPIA] = '3'
    await settle(POSITION_DELAY_MS)

    expect(provider.localState).toEqual({ namespace: 'dpia', section: '3', field: null })
  })

  it('follows to another assessment type', async () => {
    const provider = await openEditor()
    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toEqual({ namespace: 'prescan', section: '0', field: null })
  })

  it('stops counting as present when the tab has been out of sight for a minute', async () => {
    const provider = await openEditor()

    setHidden(true)
    await settle(HIDDEN_AFTER_MS - 1)
    expect(provider.localState).not.toBeNull()
    await settle(1)
    await settle(POSITION_DELAY_MS)

    expect(provider.localState).toBeNull()
    expect(provider.disconnect).not.toHaveBeenCalled()
    // The minute is in the contract with the backend.
    expect(HIDDEN_AFTER_MS).toBe(60_000)
    expect(provider.destroy).not.toHaveBeenCalled()
  })

  it('is back at once, in the same place, when the tab is looked at again', async () => {
    const provider = await openEditor()
    focusField('2.2[0]')
    await settle(POSITION_DELAY_MS)
    setHidden(true)
    await settle(HIDDEN_AFTER_MS)
    await settle(POSITION_DELAY_MS)
    expect(provider.localState).toBeNull()

    setHidden(false)
    await nextTick()

    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: '2.2[0]' })
  })

  it('stays present through a short look at another tab', async () => {
    const provider = await openEditor()
    const sent = provider.published.length

    for (let round = 0; round < 3; round++) {
      setHidden(true)
      await settle(HIDDEN_AFTER_MS - 1000)
      setHidden(false)
      await settle(1000)
    }

    expect(provider.published).toHaveLength(sent)
    expect(provider.localState).not.toBeNull()
  })

  it('does not count a tab opened in the background for longer than a minute', async () => {
    hidden = true
    mountEditor()
    await live.connect()
    live.formStarted()
    await settle(POSITION_DELAY_MS)
    expect(providers[0].localState).not.toBeNull()

    await settle(HIDDEN_AFTER_MS)
    await settle(POSITION_DELAY_MS)

    expect(providers[0].localState).toBeNull()
  })

  it('puts its place back when the page returns from being put aside', async () => {
    const provider = await openEditor()
    // What the provider does on pagehide.
    provider.localState = null

    window.dispatchEvent(new Event('pageshow'))

    expect(provider.localState).toEqual({ namespace: 'dpia', section: '0', field: null })
  })
})

describe('who else is there', () => {
  it('shows nobody before the server has said who this tab is', async () => {
    mountEditor()
    await live.connect()
    providers[0].receiveStates([self(), noor()])
    await settle()
    expect(live.people.value).toEqual([])

    providers[0].receiveSignal({ type: 'session', userId: SELF, role: 'viewer' })
    await settle()
    expect(live.people.value.map((person) => person.name)).toEqual(['Noor de Vries'])
  })

  it('never lists the reader, in whatever tab', async () => {
    const provider = await openEditor()
    provider.receiveStates([self(), tab(2, SELF, 'Sam Jansen', '2', '2.1[0]'), noor()])
    await settle()

    expect(live.people.value.map((person) => person.id)).toEqual(['u-noor'])
    expect(live.presentInRootTasks.value).toEqual({ '2': ['Noor de Vries'] })
    expect(avatarsAt('2.1[0]')).toEqual([])
  })

  it('lists someone with three tabs once, in every step where they are', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor('2', null, 11), noor('2', '2.1[0]', 12), noor('5', null, 13)])
    await settle()

    expect(live.people.value).toHaveLength(1)
    expect(live.presentInRootTasks.value).toEqual({ '2': ['Noor de Vries'], '5': ['Noor de Vries'] })
    expect(avatarsAt('2.1[0]')).toEqual(['Noor de Vries'])
  })

  it('names the colleagues at the field they are in, and moves them along', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor('2', '2.1[0]'), ali('2', '2.1[0]')])
    await settle()
    expect(avatarsAt('2.1[0]')).toEqual(['Ali Yılmaz', 'Noor de Vries'])
    expect(live.peopleAt('2.1[0]').map(({ name }) => name)).toEqual(['Ali Yılmaz', 'Noor de Vries'])
    expect(avatarsAt('2.2[0]')).toEqual([])
    expect(live.presentInRootTasks.value).toEqual({ '2': ['Ali Yılmaz', 'Noor de Vries'] })

    provider.receiveStates([noor('2', '2.2[0]'), ali('2', null)])
    await settle()
    expect(avatarsAt('2.1[0]')).toEqual([])
    expect(avatarsAt('2.2[0]')).toEqual(['Noor de Vries'])
  })

  it('keeps a colleague in another assessment type in the list, not in a step or a field', async () => {
    const provider = await openEditor()
    provider.receiveStates([tab(31, 'u-noor', 'Noor de Vries', '2', '2.1[0]', 'prescan')])
    await settle()

    expect(live.people.value.map((person) => person.name)).toEqual(['Noor de Vries'])
    expect(live.presentInRootTasks.value).toEqual({})
    expect(avatarsAt('2.1[0]')).toEqual([])

    taskStore.setActiveNamespace(FormType.PRE_SCAN)
    await settle()
    expect(live.presentInRootTasks.value).toEqual({ '2': ['Noor de Vries'] })
  })

  it('lists a colleague who has not started the form without a place', async () => {
    const provider = await openEditor()
    provider.receiveStates([{ clientId: 41, user: { id: 'u-noor', name: 'Noor de Vries' } }])
    await settle()
    expect(live.people.value.map((person) => person.name)).toEqual(['Noor de Vries'])
    expect(live.presentInRootTasks.value).toEqual({})
  })

  it('takes a step it does not know and twenty people at once', async () => {
    const provider = await openEditor()
    provider.receiveStates(
      Array.from({ length: 20 }, (_, i) => tab(100 + i, `u-${i}`, `Collega ${String(i).padStart(2, '0')}`, 'bestaat-niet', '2.1[0]')),
    )
    await settle()

    expect(live.people.value).toHaveLength(20)
    expect(live.presentInRootTasks.value['bestaat-niet']).toHaveLength(20)
    expect(avatarsAt('2.1[0]')).toHaveLength(20)
  })

  it('keeps showing someone for a moment after they dropped out', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor('2', '2.1[0]'), ali()])
    await settle()

    provider.receiveStates([ali()])
    await settle(LEAVE_GRACE_MS - 1)
    expect(live.people.value.map((person) => person.name)).toEqual(['Ali Yılmaz', 'Noor de Vries'])
    expect(avatarsAt('2.1[0]')).toEqual(['Noor de Vries'])

    await settle(1)
    expect(live.people.value.map((person) => person.name)).toEqual(['Ali Yılmaz'])
    expect(live.presentInRootTasks.value).toEqual({ '3': ['Ali Yılmaz'] })
    expect(avatarsAt('2.1[0]')).toEqual([])
  })

  it('shows nothing changing when a colleague reloads the page', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor()])
    await settle()

    provider.receiveStates([])
    await settle(LEAVE_GRACE_MS - 1000)
    provider.receiveStates([noor('2', null, 99)])
    await settle(LEAVE_GRACE_MS)

    expect(live.people.value.map((person) => person.name)).toEqual(['Noor de Vries'])
  })

  it('does not stretch the moment when others move meanwhile', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor(), ali()])
    await settle()

    provider.receiveStates([ali()])
    await settle(LEAVE_GRACE_MS - 1000)
    provider.receiveStates([ali('4')])
    await settle(1000)

    expect(live.people.value.map((person) => person.name)).toEqual(['Ali Yılmaz'])
  })

  // The moment of someone who dropped out belongs to that drop. One who is
  // back before it is not taken away by it, whoever moved in between.
  it('keeps someone who came back in time, also when another colleague moved meanwhile', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor(), ali()])
    await settle()

    provider.receiveStates([ali()])
    await settle(3000)
    provider.receiveStates([ali('4')])
    await settle(2000)
    provider.receiveStates([noor('2', null, 99), ali('4')])
    await settle(LEAVE_GRACE_MS)

    expect(live.people.value.map((person) => person.name)).toEqual(['Ali Yılmaz', 'Noor de Vries'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps everyone in view over a reconnect of its own', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor(), ali()])
    await settle()

    provider.drop()
    await settle(LEAVE_GRACE_MS - 1000)
    expect(live.state.value).toBe('disconnected')
    expect(live.people.value).toHaveLength(2)

    // Nobody moved meanwhile: the server relays the states it had.
    reconnected().receiveStates([noor(), ali()])
    await settle(LEAVE_GRACE_MS)
    expect(live.people.value).toHaveLength(2)
    expect(wrapper.find('[role="status"]').text()).toBe('Ali Yılmaz en Noor de Vries zijn nu ook aanwezig.')
  })

  it.each(['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'])(
    'takes a colleague in a step or a field named "%s" for what it says',
    async (name) => {
      const provider = await openEditor()
      provider.receiveStates([noor(name, name), ali(name, '2.1[0]')])
      await settle()

      expect(live.presentInRootTasks.value[name]).toEqual(['Ali Yılmaz', 'Noor de Vries'])
      expect(Object.keys(live.presentInRootTasks.value)).toEqual([name])
      expect(avatarsAt('2.1[0]')).toEqual(['Ali Yılmaz'])
      expect(live.people.value).toHaveLength(2)
    },
  )
})

describe('what renders again when someone moves', () => {
  it('renders nothing again when only this tab moved', async () => {
    const provider = await openEditor()
    provider.receiveStates([self(), noor('2', '2.1[0]')])
    await settle()
    const people = live.people.value
    const inSteps = live.presentInRootTasks.value
    fieldUpdates = []

    provider.receiveStates([tab(1, SELF, 'Sam Jansen', '0', '2.2[0]'), noor('2', '2.1[0]')])
    await settle()

    expect(fieldUpdates).toEqual([])
    expect(live.people.value).toBe(people)
    expect(live.presentInRootTasks.value).toBe(inSteps)
  })

  it('renders only the field a colleague left and the field they went to', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor('2', '2.1[0]'), ali('2', '2.1[0]')])
    await settle()
    const inSteps = live.presentInRootTasks.value
    fieldUpdates = []

    provider.receiveStates([noor('2', '2.1[0]'), ali('2', null)])
    await settle()
    expect(fieldUpdates).toEqual(['2.1[0]'])
    expect(avatarsAt('2.1[0]')).toEqual(['Noor de Vries'])
    expect(live.presentInRootTasks.value).toBe(inSteps)

    fieldUpdates = []
    provider.receiveStates([noor('2', '2.2[0]'), ali('2', null)])
    await settle()
    expect(fieldUpdates.sort()).toEqual(['2.1[0]', '2.2[0]'])
    expect(avatarsAt('2.1[0]')).toEqual([])
    expect(avatarsAt('2.2[0]')).toEqual(['Noor de Vries'])
  })
})

describe('what a screen reader hears', () => {
  const said = () => wrapper.find('[role="status"]').text()

  it('says an arrival once', async () => {
    const provider = await openEditor()
    await settle(ANNOUNCE_DELAY_MS)
    provider.receiveStates([noor()])
    await settle(ANNOUNCE_DELAY_MS - 1)
    expect(said()).toBe('')

    await settle(1)
    expect(said()).toBe('Noor de Vries is nu ook aanwezig.')

    provider.receiveStates([noor('3', '2.1[0]')])
    await settle(ANNOUNCE_DELAY_MS)
    provider.receiveStates([noor('4'), noor('2', null, 12)])
    await settle(ANNOUNCE_DELAY_MS)
    expect(said()).toBe('Noor de Vries is nu ook aanwezig.')
  })

  it('says who arrived close together in one message', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor()])
    await settle(ANNOUNCE_DELAY_MS / 2)
    provider.receiveStates([noor(), ali()])
    await settle(ANNOUNCE_DELAY_MS / 2)

    expect(said()).toBe('Ali Yılmaz en Noor de Vries zijn nu ook aanwezig.')
  })

  it('says a departure once it is certain', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor(), ali()])
    await settle(ANNOUNCE_DELAY_MS)

    provider.receiveStates([ali()])
    await settle(LEAVE_GRACE_MS)
    expect(said()).toBe('Ali Yılmaz en Noor de Vries zijn nu ook aanwezig.')
    await settle(ANNOUNCE_DELAY_MS)

    expect(said()).toBe('Noor de Vries is niet meer aanwezig.')
  })

  it('says nothing about a colleague who reloads the page', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor()])
    await settle(ANNOUNCE_DELAY_MS)

    provider.receiveStates([])
    await settle(1000)
    provider.receiveStates([noor('2', null, 99)])
    await settle(LEAVE_GRACE_MS + ANNOUNCE_DELAY_MS)

    expect(said()).toBe('Noor de Vries is nu ook aanwezig.')
  })

  it('says one coming and another going together', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor()])
    await settle(ANNOUNCE_DELAY_MS)

    provider.receiveStates([])
    await settle(LEAVE_GRACE_MS - 500)
    provider.receiveStates([ali()])
    await settle(500 + ANNOUNCE_DELAY_MS)

    expect(said()).toBe('Ali Yılmaz is nu ook aanwezig. Noor de Vries is niet meer aanwezig.')
  })

  it('says nothing when this tab loses its own connection, though the row empties', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor(), ali()])
    await settle(ANNOUNCE_DELAY_MS)

    provider.drop()
    await settle(LEAVE_GRACE_MS)
    expect(live.people.value).toEqual([])
    await settle(10 * ANNOUNCE_DELAY_MS)

    expect(said()).toBe('Ali Yılmaz en Noor de Vries zijn nu ook aanwezig.')
  })

  it('does not say again who was already there when the connection returns', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor()])
    await settle(ANNOUNCE_DELAY_MS)
    provider.drop()
    await settle(LEAVE_GRACE_MS + ANNOUNCE_DELAY_MS)

    reconnected().receiveStates([noor(), ali()])
    await settle(ANNOUNCE_DELAY_MS)

    expect(said()).toBe('Ali Yılmaz is nu ook aanwezig.')
  })

  it('says who left while the connection was gone, once it is back', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor(), ali()])
    await settle(ANNOUNCE_DELAY_MS)
    provider.drop()
    await settle(LEAVE_GRACE_MS + ANNOUNCE_DELAY_MS)

    reconnected().receiveStates([ali()])
    await settle(ANNOUNCE_DELAY_MS)

    expect(said()).toBe('Noor de Vries is niet meer aanwezig.')
  })

  it('says that everyone left meanwhile, also when nobody comes back', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor()])
    await settle(ANNOUNCE_DELAY_MS)
    provider.drop()
    await settle(LEAVE_GRACE_MS + ANNOUNCE_DELAY_MS)

    reconnected()
    await settle(ANNOUNCE_DELAY_MS)

    expect(said()).toBe('Noor de Vries is niet meer aanwezig.')
  })

  it('says nothing while the server refuses this tab', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor()])
    await settle(ANNOUNCE_DELAY_MS)

    provider.options.onAuthenticationFailed({ reason: 'forbidden' })
    provider.drop()
    await settle(LEAVE_GRACE_MS + ANNOUNCE_DELAY_MS)

    expect(live.people.value).toEqual([])
    expect(said()).toBe('Noor de Vries is nu ook aanwezig.')
  })

  it('says a name with markup as text', async () => {
    const provider = await openEditor()
    provider.receiveStates([tab(51, 'u-x', '<b>Ærø</b> & 李')])
    await settle(ANNOUNCE_DELAY_MS)

    expect(said()).toBe('<b>Ærø</b> & 李 is nu ook aanwezig.')
    expect(wrapper.find('[role="status"] b').exists()).toBe(false)
  })
})

describe('leaving the editor', () => {
  it('closes the connection and leaves no timer or listener behind', async () => {
    const provider = await openEditor()
    provider.receiveStates([noor(), ali()])
    await settle()
    provider.receiveStates([ali()])
    focusField('2.1[0]')
    setHidden(true)
    await nextTick()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    const removeFromDocument = vi.spyOn(document, 'removeEventListener')
    const removeFromWindow = vi.spyOn(window, 'removeEventListener')

    wrapper.unmount()

    expect(provider.destroy).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(removeFromDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    expect(removeFromWindow).toHaveBeenCalledWith('pageshow', expect.any(Function))
    expect(live.state.value).toBe('off')

    const sent = provider.published.length
    setHidden(false)
    window.dispatchEvent(new Event('pageshow'))
    vi.advanceTimersByTime(HIDDEN_AFTER_MS + LEAVE_GRACE_MS)
    expect(provider.published).toHaveLength(sent)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves nothing behind either when it never connected', () => {
    mountEditor()
    setHidden(true)
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
    expect(load).not.toHaveBeenCalled()
  })
})
