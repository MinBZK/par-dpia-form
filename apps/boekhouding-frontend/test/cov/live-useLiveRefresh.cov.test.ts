import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { FormType, useTaskStore } from '@overheid-assessment/core'
import { AUTH_ATTEMPTS, AUTH_RETRY_DELAY_MS, SLOW_RETRY_MIN_MS } from '../../src/live/connection'
import { useLivePresence } from '../../src/live/useLivePresence'
import { useLiveRefresh } from '../../src/live/useLiveRefresh'
import { useCollaborationStore } from '../../src/stores/collaboration'
import { fakeLiveProviderLoader, type FakeLiveProvider } from '../helpers/fakeLiveProvider'

const { config, getToken, syncGet, commentsList } = vi.hoisted(() => ({
  config: { liveEnabled: true },
  getToken: vi.fn(async () => 'token-1'),
  syncGet: vi.fn(),
  commentsList: vi.fn(),
}))

vi.mock('../../src/config', () => ({ getConfig: () => config }))
vi.mock('../../src/composables/useAuth', () => ({ useAuth: () => ({ getToken }) }))
vi.mock('../../src/api', () => ({
  syncApi: { get: syncGet },
  commentsApi: { list: commentsList },
  ApiError: class ApiError extends Error {},
  SessionExpiredError: class SessionExpiredError extends Error {},
}))

const ASSESSMENT_ID = '0b7e2c1a-5d3f-4e8a-9c6b-1f2a3b4c5d6e'

// What the server holds. The tests change it the way a colleague would.
let server: { version: number; comments: Array<{ id: string; body: string }> }

function colleaguePlacesComment(body: string): void {
  server.comments.push({ id: `c${server.comments.length + 1}`, body })
}

let wrapper: VueWrapper
let providers: FakeLiveProvider[]
let load: ReturnType<typeof fakeLiveProviderLoader>['load']
// The revision the tab holds: what it loaded, or what its own last save produced.
const heldRevision = ref<number | undefined>(undefined)
// A save of the tab that is out, as the editor's persistence reports it.
let saveOut: Promise<void> | null

// The tab sends a save. The returned function is the server's answer coming in.
function tabSaves(): (revision: number) => Promise<void> {
  let settle!: () => void
  saveOut = new Promise<void>((resolve) => { settle = resolve })
  return async (revision) => {
    heldRevision.value = revision
    saveOut = null
    settle()
    await vi.advanceTimersByTimeAsync(0)
  }
}

// The editor in small: both composables, and the comments and revision the
// editor draws from the store.
async function openEditor(): Promise<void> {
  wrapper = mount(defineComponent({
    setup() {
      const live = useLivePresence(ASSESSMENT_ID, ref(false), load)
      useLiveRefresh(live, heldRevision, async () => { await saveOut })
      return { live, store: useCollaborationStore() }
    },
    template: `<div>
      <p v-for="thread in store.threads" :key="thread.id" class="comment">{{ thread.body }}</p>
      <output>{{ store.assessmentVersion }}</output>
    </div>`,
  }))
  const store = useCollaborationStore()
  await store.load(ASSESSMENT_ID)
  heldRevision.value = server.version
  store.startPolling()
  await (wrapper.vm as unknown as { live: ReturnType<typeof useLivePresence> }).live.connect()
  syncGet.mockClear()
  commentsList.mockClear()
}

async function openConnectedEditor(): Promise<FakeLiveProvider> {
  await openEditor()
  providers[0].logIn()
  // The first poll, ten seconds after opening, as without a connection.
  await vi.advanceTimersByTimeAsync(10_000)
  expect(syncGet).toHaveBeenCalledTimes(1)
  syncGet.mockClear()
  commentsList.mockClear()
  return providers[0]
}

// A second after a drop the tab has a new provider, for its next socket.
const RECONNECT_DELAY_MS = 1000
const currentProvider = () => providers[providers.length - 1]

const shownComments = () => wrapper.findAll('.comment').map((comment) => comment.text())
const shownRevision = () => wrapper.get('output').text()

beforeEach(() => {
  vi.useFakeTimers()
  // The shortest reconnect delay.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  setActivePinia(createPinia())
  useTaskStore().setActiveNamespace(FormType.DPIA)
  config.liveEnabled = true
  ;({ load, providers } = fakeLiveProviderLoader())
  server = { version: 3, comments: [] }
  heldRevision.value = undefined
  saveOut = null
  syncGet.mockReset()
  commentsList.mockReset()
  syncGet.mockImplementation(async () => ({
    version: server.version,
    updatedAt: `2026-04-12T12:00:0${server.version}.000Z`,
    lastModifiedBySelf: false,
    commentCount: server.comments.length,
  }))
  commentsList.mockImplementation(async () => ({
    comments: server.comments.map((comment) => ({
      ...comment, fieldId: '1.1', parentId: null, resolvedAt: null, replies: [],
    })),
    lastModifiedAt: null,
    currentUserId: 'u-sam',
  }))
})

afterEach(() => {
  wrapper.unmount()
  useCollaborationStore().reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a colleague changes something while the live connection is up', () => {
  it('shows their comment at once, long before the next poll', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)
    colleaguePlacesComment('Klopt deze grondslag?')
    expect(shownComments()).toEqual([])

    provider.receiveSignal({ type: 'changed' })
    await vi.advanceTimersByTimeAsync(0)

    expect(shownComments()).toEqual(['Klopt deze grondslag?'])
  })

  it('fetches their answer at once, long before the next poll', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)
    server.version = 4
    expect(shownRevision()).toBe('3')

    provider.receiveSignal({ type: 'changed', revision: 4 })
    await vi.advanceTimersByTimeAsync(0)

    expect(shownRevision()).toBe('4')
  })

  it('waits until ten seconds have passed since the last poll', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(4_000)
    colleaguePlacesComment('Klopt deze grondslag?')

    provider.receiveSignal({ type: 'changed' })
    await vi.advanceTimersByTimeAsync(5_999)
    expect(shownComments()).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    expect(shownComments()).toEqual(['Klopt deze grondslag?'])
  })

  it('answers ten signals in a row with one round of requests', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(3_000)

    for (let revision = 4; revision < 14; revision++) {
      server.version = revision
      provider.receiveSignal({ type: 'changed', revision })
      await vi.advanceTimersByTimeAsync(200)
    }
    await vi.advanceTimersByTimeAsync(20_000)

    expect(syncGet).toHaveBeenCalledTimes(1)
    expect(commentsList).toHaveBeenCalledTimes(1)
    expect(shownRevision()).toBe('13')
  })

  it('fetches once more when the signal came while a poll was out', async () => {
    const provider = await openConnectedEditor()
    let answer!: (response: unknown) => void
    syncGet.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(syncGet).toHaveBeenCalledTimes(1)

    // The poll read revision 3 on the server just before the colleague saved.
    server.version = 4
    provider.receiveSignal({ type: 'changed', revision: 4 })
    provider.receiveSignal({ type: 'changed' })
    answer({ version: 3, updatedAt: '2026-04-12T12:00:03.000Z', lastModifiedBySelf: false, commentCount: 0 })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(shownRevision()).toBe('3')

    await vi.advanceTimersByTimeAsync(1)
    expect(shownRevision()).toBe('4')
    expect(syncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(syncGet).toHaveBeenCalledTimes(2)
  })
})

describe('the tab saves something itself', () => {
  it('fetches nothing for the signal of its own save', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    server.version = 4
    heldRevision.value = 4
    provider.receiveSignal({ type: 'changed', revision: 4 })
    await vi.advanceTimersByTimeAsync(17_999)

    expect(syncGet).not.toHaveBeenCalled()
  })

  it('fetches and changes nothing when only the document behind the answers moved on', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    const before = wrapper.html()
    provider.receiveSignal({ type: 'changed', revision: 3, seq: 8 })
    await vi.advanceTimersByTimeAsync(17_999)

    expect(syncGet).not.toHaveBeenCalled()
    expect(commentsList).not.toHaveBeenCalled()
    expect(wrapper.html()).toBe(before)
  })

  it('fetches nothing for a revision it has fetched already', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    heldRevision.value = 6
    provider.receiveSignal({ type: 'changed', revision: 5 })
    await vi.advanceTimersByTimeAsync(17_999)

    expect(syncGet).not.toHaveBeenCalled()
  })

  // The backend sends the signal when the save is committed, so it is usually
  // in the tab before the answer to the save.
  it('fetches nothing when the signal of its own save is there before the answer', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    const answer = tabSaves()
    server.version = 4
    provider.receiveSignal({ type: 'changed', revision: 4 })
    await vi.advanceTimersByTimeAsync(300)
    expect(syncGet).not.toHaveBeenCalled()

    await answer(4)
    await vi.advanceTimersByTimeAsync(17_699)
    expect(syncGet).not.toHaveBeenCalled()
  })

  it('fetches what a colleague saved while a save of its own was out', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    // The colleague was first, so the save of this tab is turned down and the
    // tab still holds revision 3.
    const answer = tabSaves()
    server.version = 4
    provider.receiveSignal({ type: 'changed', revision: 4 })
    await answer(3)

    expect(shownRevision()).toBe('4')
  })

  it('fetches a comment at once, also while a save of its own is out', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    tabSaves()
    colleaguePlacesComment('Tijdens het opslaan')
    provider.receiveSignal({ type: 'changed' })
    await vi.advanceTimersByTimeAsync(0)

    expect(shownComments()).toEqual(['Tijdens het opslaan'])
  })

  it('fetches when it does not know yet which revision it holds', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    heldRevision.value = undefined
    provider.receiveSignal({ type: 'changed', revision: 3 })
    await vi.advanceTimersByTimeAsync(0)

    expect(syncGet).toHaveBeenCalledTimes(1)
  })

  it('fetches when the revision in the signal is not a number', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    provider.receiveSignal({ type: 'changed', revision: '3' })
    await vi.advanceTimersByTimeAsync(0)

    expect(syncGet).toHaveBeenCalledTimes(1)
  })
})

describe('how often the tab asks', () => {
  it('asks every thirty seconds while the connection is up', async () => {
    await openConnectedEditor()

    await vi.advanceTimersByTimeAsync(90_000)

    expect(syncGet).toHaveBeenCalledTimes(3)
  })

  it('asks every ten seconds again from the moment the connection drops', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(4_000)

    provider.drop()
    await vi.advanceTimersByTimeAsync(5_999)
    expect(syncGet).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(syncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(syncGet).toHaveBeenCalledTimes(4)
  })

  it('catches up at once when the connection comes back, then slows down again', async () => {
    const provider = await openConnectedEditor()
    provider.drop()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(syncGet).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(4_000)
    colleaguePlacesComment('Gemist zonder verbinding')

    currentProvider().logIn()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(shownComments()).toEqual(['Gemist zonder verbinding'])
    expect(syncGet).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(29_999)
    expect(syncGet).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(syncGet).toHaveBeenCalledTimes(3)
  })

  // A signal sent while the socket was down is gone. The poll on the login
  // is what fetches the save it announced.
  it('fetches what a colleague saved during a short drop soon after the login, not at the slow poll', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)
    provider.drop()
    await vi.advanceTimersByTimeAsync(0)
    expect(syncGet).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(2_000)
    server.version = 4
    await vi.advanceTimersByTimeAsync(1_000)
    currentProvider().logIn()

    // Ten seconds after the poll at the drop, seven after the login.
    await vi.advanceTimersByTimeAsync(6_999)
    expect(shownRevision()).toBe('3')
    await vi.advanceTimersByTimeAsync(1)
    expect(shownRevision()).toBe('4')
    expect(syncGet).toHaveBeenCalledTimes(2)
  })

  it('fetches what a colleague saved during a long drop soon after the login, not at the slow poll', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)
    provider.drop()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(syncGet).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(2_000)
    server.version = 4
    colleaguePlacesComment('Geplaatst zonder verbinding')
    await vi.advanceTimersByTimeAsync(3_000)
    currentProvider().logIn()

    await vi.advanceTimersByTimeAsync(4_999)
    expect(shownRevision()).toBe('3')
    await vi.advanceTimersByTimeAsync(1)
    expect(shownRevision()).toBe('4')
    expect(shownComments()).toEqual(['Geplaatst zonder verbinding'])

    await vi.advanceTimersByTimeAsync(29_999)
    expect(syncGet).toHaveBeenCalledTimes(4)
  })

  it('fetches once more soon when the login comes while a poll is out', async () => {
    const provider = await openConnectedEditor()
    provider.drop()
    let answer!: (response: unknown) => void
    syncGet.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(syncGet).toHaveBeenCalledTimes(1)

    // The poll read revision 3 just before the colleague saved, and the
    // signal of that save found no socket.
    server.version = 4
    currentProvider().logIn()
    answer({ version: 3, updatedAt: '2026-04-12T12:00:03.000Z', lastModifiedBySelf: false, commentCount: 0 })
    await vi.advanceTimersByTimeAsync(9_999)
    expect(shownRevision()).toBe('3')

    await vi.advanceTimersByTimeAsync(1)
    expect(shownRevision()).toBe('4')
  })

  it('shows the colleague and their save again after a drop', async () => {
    const provider = await openConnectedEditor()
    const live = (wrapper.vm as unknown as { live: ReturnType<typeof useLivePresence> }).live
    const noor = { clientId: 7, user: { id: 'u-noor', name: 'Noor de Vries' }, namespace: 'dpia', section: '1', field: null }
    provider.receiveSignal({ type: 'session', userId: 'u-sam', role: 'editor' })
    provider.receiveStates([noor])
    await vi.advanceTimersByTimeAsync(12_000)
    expect(live.people.value.map((person) => person.name)).toEqual(['Noor de Vries'])

    provider.drop()
    await vi.advanceTimersByTimeAsync(2_000)
    server.version = 4
    currentProvider().logIn()
    // Noor did not move, so the server relays the state it had of her.
    currentProvider().receiveStates([noor])
    await vi.advanceTimersByTimeAsync(8_000)

    expect(live.people.value.map((person) => person.name)).toEqual(['Noor de Vries'])
    expect(shownRevision()).toBe('4')
  })

  // The server refuses the way it does for this reason: a login that is not
  // accepted is tried again a few times, too many connections is final at once.
  async function refuse(provider: FakeLiveProvider, reason: string): Promise<void> {
    const attempts = reason === 'unauthenticated' ? AUTH_ATTEMPTS : 1
    for (let attempt = 1; attempt <= attempts; attempt++) {
      provider.options.onAuthenticationFailed({ reason })
      if (attempt < attempts) await vi.advanceTimersByTimeAsync(AUTH_RETRY_DELAY_MS)
    }
  }

  it.each(['unauthenticated', 'too-many-connections'])(
    'asks every ten seconds while a connection refused as %s waits for its next attempt',
    async (reason) => {
      const provider = await openConnectedEditor()
      const live = (wrapper.vm as unknown as { live: ReturnType<typeof useLivePresence> }).live
      const asked: number[] = []
      const answer = syncGet.getMockImplementation()!
      syncGet.mockImplementation(async () => {
        asked.push(Date.now())
        return answer()
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(asked).toHaveLength(2)

      provider.drop()
      await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS)
      currentProvider().options.onOpen()
      await refuse(currentProvider(), reason)
      expect(live.state.value).toBe('refused')
      const refusedAt = Date.now()
      const sockets = providers.length
      asked.length = 0

      await vi.advanceTimersByTimeAsync(SLOW_RETRY_MIN_MS - 1)
      expect(live.state.value).toBe('refused')
      expect(providers).toHaveLength(sockets)
      expect(asked.length).toBeGreaterThanOrEqual(5)
      expect(asked.slice(1).map((at, index) => at - asked[index])).toEqual(asked.slice(1).map(() => 10_000))
      expect(asked[0] - refusedAt).toBeLessThanOrEqual(10_000)

      // The slow attempt goes out and is accepted: back to the slow poll.
      await vi.advanceTimersByTimeAsync(1)
      expect(providers).toHaveLength(sockets + 1)
      currentProvider().logIn()
      await vi.advanceTimersByTimeAsync(10_000)
      asked.length = 0
      await vi.advanceTimersByTimeAsync(60_000)
      expect(asked).toHaveLength(2)
    },
  )

  it('never asks more often than every ten seconds, however the connection flaps', async () => {
    await openConnectedEditor()

    for (let second = 0; second < 60; second++) {
      if (second % 2 === 0) currentProvider().drop()
      else currentProvider().logIn()
      currentProvider().receiveSignal({ type: 'changed' })
      await vi.advanceTimersByTimeAsync(1_000)
    }

    expect(syncGet).toHaveBeenCalledTimes(6)
  })

  it('asks every ten seconds when the server refuses the live connection', async () => {
    await openEditor()
    providers[0].options.onOpen()
    providers[0].options.onAuthenticationFailed({ reason: 'forbidden' })

    await vi.advanceTimersByTimeAsync(60_000)

    expect(syncGet).toHaveBeenCalledTimes(6)
  })

  it('asks every ten seconds while the live connection does not come up', async () => {
    await openEditor()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(syncGet).toHaveBeenCalledTimes(6)
  })

  it('asks every ten seconds with the switch off, without loading any live code', async () => {
    config.liveEnabled = false
    await openEditor()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(syncGet).toHaveBeenCalledTimes(6)
    expect(load).not.toHaveBeenCalled()
  })
})

// Someone taken out of the project is refused on the live connection and on
// every poll. Put back, the poll is the first to notice.
describe('access that comes back after the live connection was refused as forbidden', () => {
  const live = () => (wrapper.vm as unknown as { live: ReturnType<typeof useLivePresence> }).live

  async function removedFromProject(): Promise<void> {
    await openConnectedEditor()
    syncGet.mockRejectedValue(new Error('403'))
    providers[0].drop()
    await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS)
    providers[1].options.onOpen()
    providers[1].options.onAuthenticationFailed({ reason: 'forbidden' })
    expect(live().state.value).toBe('refused')
  }

  function addedAgain(): void {
    syncGet.mockImplementation(async () => ({
      version: server.version,
      updatedAt: '2026-04-12T12:00:09.000Z',
      lastModifiedBySelf: false,
      commentCount: server.comments.length,
    }))
  }

  it('leaves the connection closed for as long as the polls are refused too', async () => {
    await removedFromProject()

    await vi.advanceTimersByTimeAsync(5 * 60_000)

    expect(providers).toHaveLength(2)
    expect(live().state.value).toBe('refused')
  })

  it('opens the connection again at the first poll that is answered', async () => {
    await removedFromProject()
    await vi.advanceTimersByTimeAsync(60_000)
    syncGet.mockClear()

    addedAgain()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(syncGet).toHaveBeenCalledTimes(1)
    expect(providers).toHaveLength(3)
    expect(live().state.value).toBe('connecting')
    providers[2].logIn()
    expect(live().state.value).toBe('connected')
    syncGet.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(syncGet.mock.calls.map(([, mark]) => mark)).toEqual(['connected', 'connected'])
  })

  it('tries once per answered poll when the server keeps refusing the connection', async () => {
    await removedFromProject()
    addedAgain()

    for (let poll = 0; poll < 6; poll++) {
      await vi.advanceTimersByTimeAsync(10_000)
      currentProvider().options.onOpen()
      currentProvider().options.onAuthenticationFailed({ reason: 'forbidden' })
    }

    expect(providers).toHaveLength(2 + 6)
  })

  it.each(['too-many-connections', 'een reden uit een latere versie'])(
    'leaves a connection refused as "%s" to its own rules',
    async (reason) => {
      await openEditor()
      providers[0].options.onOpen()
      providers[0].options.onAuthenticationFailed({ reason })

      await vi.advanceTimersByTimeAsync(50_000)

      expect(syncGet.mock.calls.length).toBeGreaterThanOrEqual(4)
      expect(providers).toHaveLength(1)
    },
  )

  it('opens nothing for a poll that is answered after the editor was left', async () => {
    await removedFromProject()
    addedAgain()
    const store = useCollaborationStore()

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(30_000)

    expect(store.polledAt).not.toBeNull()
    expect(providers).toHaveLength(2)
  })
})

// The backend reads nothing from the mark. Its request log is where someone
// counts how often a tab that wants the live connection polls without one.
describe('what a poll says about the live connection of the tab', () => {
  const marks = () => syncGet.mock.calls.map(([, live]) => live)

  it('says connected while the connection is up', async () => {
    await openConnectedEditor()

    await vi.advanceTimersByTimeAsync(60_000)

    expect(marks()).toEqual(['connected', 'connected'])
  })

  it('says wanted from the drop until the login on the next socket', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(30_000)

    provider.drop()
    await vi.advanceTimersByTimeAsync(20_000)
    currentProvider().logIn()
    await vi.advanceTimersByTimeAsync(40_000)

    expect(marks()).toEqual(['connected', 'wanted', 'wanted', 'connected', 'connected'])
  })

  it.each(['forbidden', 'too-many-connections'])('says wanted while the server refuses with %s', async (reason) => {
    await openEditor()
    providers[0].options.onOpen()
    providers[0].options.onAuthenticationFailed({ reason })

    await vi.advanceTimersByTimeAsync(30_000)

    expect(marks()).toEqual(['wanted', 'wanted', 'wanted'])
  })

  it('says wanted while the connection does not come up', async () => {
    await openEditor()

    await vi.advanceTimersByTimeAsync(30_000)

    expect(marks()).toEqual(['wanted', 'wanted', 'wanted'])
  })

  it('says nothing with the switch off', async () => {
    config.liveEnabled = false
    await openEditor()

    await vi.advanceTimersByTimeAsync(30_000)

    expect(syncGet.mock.calls).toEqual([[ASSESSMENT_ID, undefined], [ASSESSMENT_ID, undefined], [ASSESSMENT_ID, undefined]])
  })
})

describe('after the editor is left', () => {
  it('fetches nothing for a signal that still arrives', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)

    wrapper.unmount()
    useCollaborationStore().reset()
    provider.receiveSignal({ type: 'changed' })
    provider.options.onAuthenticated()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(syncGet).not.toHaveBeenCalled()
  })

  it('asks for nothing when it is left while a save of its own was out', async () => {
    const provider = await openConnectedEditor()
    await vi.advanceTimersByTimeAsync(12_000)
    const pollSoon = vi.spyOn(useCollaborationStore(), 'pollSoon')

    const answer = tabSaves()
    provider.receiveSignal({ type: 'changed', revision: 4 })
    wrapper.unmount()
    await answer(3)

    expect(pollSoon).not.toHaveBeenCalled()
  })
})
