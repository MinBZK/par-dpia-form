import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { rawText, readAnswer, setText, setValue, type DocChanges } from '@overheid-assessment/sync'
import { useAuth } from '../../src/composables/useAuth'
import { hasUnsavedForm } from '../../src/documents/inUse'
import { createDocumentSession, NotDoneError, type DocumentSession } from '../../src/documents/session'
import { DocumentServer } from '../helpers/documentServer'
import { iamaState } from '../helpers/editorTab'

const network = vi.hoisted(() => ({ server: null as unknown as DocumentServer }))
vi.mock('../../src/documents/transport', async (original) => ({
  ...(await original<object>()),
  createTransport: (id: string) => network.server.transport(id),
}))

vi.mock('keycloak-js', () => ({
  default: class {
    init = () => Promise.resolve(false)
    logout = () => Promise.resolve()
  },
}))

vi.mock('../../src/config', () => ({ getConfig: () => ({}) }))

const QUESTION = '1.1.1'
const OTHER = '1.1.2'
const MINE = 'a1:sam'

let server: DocumentServer
let sessions: DocumentSession[]
const host = {
  changed: vi.fn<(changes: DocChanges, origin: unknown) => void>(),
  replaced: vi.fn(),
  check: vi.fn(),
  unplaced: vi.fn(),
  forbidden: vi.fn(),
  heard: vi.fn(),
}

function begin(id = MINE): DocumentSession {
  const session = createDocumentSession({ assessmentId: id, assessmentName: 'Toets', userId: server.tab(id).user, live: server.live(id), host })
  sessions.push(session)
  return session
}

async function open(id = MINE): Promise<DocumentSession> {
  const session = begin(id)
  session.client.open()
  await vi.advanceTimersByTimeAsync(1)
  return session
}

const textOf = (session: DocumentSession) => rawText(session.client.doc, QUESTION)
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const show = (visibility: DocumentVisibilityState) => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visibility)
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  vi.clearAllMocks()
  sessions = []
  server = new DocumentServer(iamaState())
  network.server = server
})

afterEach(() => {
  sessions.forEach((session) => session.close())
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the document in this page', () => {
  it('opens, sends what is written and says when that is stored', async () => {
    const session = await open()
    expect(host.replaced).toHaveBeenCalledOnce()
    expect(session.revision.value).toBe(1)

    setText(session.client.doc, QUESTION, 'Hallo')
    await Promise.resolve()
    expect(session.status.value.saved).toBe(false)
    await pass(10)
    expect(session.status.value).toEqual({ saved: true, failures: 0, kept: true, stopped: null })
    expect(session.revision.value).toBe(2)
    expect(rawText(server.doc, QUESTION)).toBe('Hallo')
    expect(server.requests).toEqual(['open', 'write'])
  })

  it('knows when the last work was stored, and nothing when there was none', async () => {
    const session = await open()
    expect(session.savedAt.value).toBeUndefined()
    server.holdsBack = true
    setText(session.client.doc, QUESTION, 'Hallo')
    await pass(1_000)
    expect(session.savedAt.value).toBeUndefined()

    while (server.carry());
    await pass(1)
    expect(session.status.value.saved).toBe(true)
    expect(session.savedAt.value).toEqual(new Date(Date.now() - 1))
    await pass(60_000)
    expect(session.savedAt.value).toEqual(new Date(Date.now() - 60_001))
  })

  it('writes under a number of its own each time', async () => {
    const [mine, theirs] = [await open(), await open('a1:noor')]
    expect(mine.client.doc.clientID).toBeGreaterThan(0xffff)
    expect(mine.client.doc.clientID).not.toBe(theirs.client.doc.clientID)
  })

  it('goes over the live connection while that is there', async () => {
    server.connect(MINE)
    server.connect('a1:noor')
    const [mine, theirs] = [await open(), await open('a1:noor')]

    setText(mine.client.doc, QUESTION, 'Hallo')
    await pass(10)
    expect(textOf(theirs)).toBe('Hallo')
    expect(mine.status.value.saved).toBe(true)
    expect([mine.revision.value, theirs.revision.value]).toEqual([2, 2])
    expect(server.requests).not.toContain('write')
  })

  it('hands over the list of what has no place', async () => {
    const session = await open()
    server.problem = { status: 'refused', problem: 'forbidden' }
    setText(session.client.doc, QUESTION, 'Hallo')
    await pass(10)

    expect(host.unplaced).toHaveBeenLastCalledWith([expect.objectContaining({ reason: 'forbidden', entry: expect.objectContaining({ address: QUESTION }) })])
    expect(session.isSaved()).toBe(true)
  })

  it('was not stored at the moment that it went on that list', async () => {
    const session = await open()
    server.problem = { status: 'refused', problem: 'update-refused', kind: 'write' }
    setText(session.client.doc, QUESTION, 'Hallo')
    await pass(60_000)
    expect(session.status.value.saved).toBe(true)
    expect(host.unplaced).toHaveBeenCalledTimes(1)
    expect(session.savedAt.value).toBeUndefined()

    server.problem = null
    setText(session.client.doc, QUESTION, 'Hallo weer')
    await pass(60_000)
    expect(rawText(server.doc, QUESTION)).toBe('Hallo weer')
    expect(session.savedAt.value).toBeInstanceOf(Date)
  })
})

describe('what comes in from the server', () => {
  it('fetches a change that a signal announces', async () => {
    server.connect(MINE)
    const session = await open()
    server.answer(QUESTION, 'Van een ander')
    await pass(1)

    expect(textOf(session)).toBe('Van een ander')
    expect(session.revision.value).toBe(2)
  })

  it('does not ask for its own save again when the signal of it comes first', async () => {
    server.connect(MINE, 'editor', null)
    const session = await open()
    server.holdsBack = true
    setText(session.client.doc, QUESTION, 'Hallo')
    await pass(1)
    while (server.carry()) await pass(1)

    expect(session.revision.value).toBe(2)
    expect(server.requests).toEqual(['open', 'write'])
  })

  it.each([['lower', 100_000, 200_000], ['higher', 200_000, 100_000]])(
    'keeps an answer given after an old one was put back without a connection, by the %s client id',
    async (_which, samId, noorId) => {
      const CHOICE = '1.3.1'
      let next = noorId
      vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
        ;(array as Uint32Array)[0] = next++
        return array
      })
      server.answer(CHOICE, 'Oud', false)
      const noor = await open('a1:noor')
      server.connect(MINE)
      next = samId
      const sam = await open()
      expect(sam.client.doc.clientID < noor.client.doc.clientID).toBe(samId < noorId)

      server.tab('a1:noor').isOnline = false
      setValue(noor.client.doc, CHOICE, 'Nieuw')
      await pass(1_000)
      setValue(noor.client.doc, CHOICE, 'Oud')
      const { revision, seq } = server
      server.tab('a1:noor').isOnline = true
      noor.client.retry()
      await pass(10)
      expect(server.revision).toBe(revision)
      expect(server.seq).toBeGreaterThan(seq)

      setValue(sam.client.doc, CHOICE, 'Van Sam')
      await pass(2_000)
      expect(server.state.answers[CHOICE]).toMatchObject({ value: 'Van Sam' })
      expect(readAnswer(sam.client.doc, CHOICE)).toEqual({ kind: 'value', value: 'Van Sam' })
    },
  )

  it('takes a revision from a signal only when it is one', async () => {
    server.connect(MINE)
    const session = await open()
    server.tell({ type: 'changed' })
    server.tell({ type: 'changed', revision: '7', relayed: true })
    await pass(1)
    expect(session.revision.value).toBe(1)
    expect(server.requests).toEqual(['open'])
  })

  it('asks again for a change that was announced while the document was on its way', async () => {
    server.connect(MINE)
    server.holdsBack = true
    const session = await open()
    server.carry()
    server.holdsBack = false
    server.answer(QUESTION, 'Van een ander')
    await pass(1)
    server.carry()
    await pass(2)

    expect(textOf(session)).toBe('Van een ander')
  })

  it('knows no revision when the server names none', async () => {
    const session = begin()
    vi.spyOn(server, 'request' as never).mockImplementation(((_id: string, _kind: string, answer: () => object) =>
      Promise.resolve({ ...answer(), revision: undefined })) as never)
    session.client.open()
    await pass(1)
    expect(session.revision.value).toBeUndefined()

    server.connect(MINE)
    server.tell({ type: 'changed', revision: 1 })
    await pass(1)
    expect(session.revision.value).toBe(1)
  })
})

describe('waiting for what is stored', () => {
  it('pulls, and ends when the page has the answer', async () => {
    const session = await open()
    server.answer(QUESTION, 'Van een ander')
    let text = ''
    void session.pull().then(() => { text = textOf(session) })
    await pass(2)
    expect(text).toBe('Van een ander')
  })

  it('asks again once the document is there, when that was on its way already', async () => {
    server.holdsBack = true
    const session = await open()
    server.carry()
    server.holdsBack = false
    server.answer(QUESTION, 'Van een ander')
    let text = ''
    void session.pull().then(() => { text = textOf(session) })
    server.carry()
    await pass(3)
    expect(text).toBe('Van een ander')
  })

  it('goes on until the connection is back', async () => {
    const session = await open()
    server.tab(MINE).isOnline = false
    const done = vi.fn()
    void session.pull().then(done)
    await pass(4_000)
    expect(done).not.toHaveBeenCalled()

    server.tab(MINE).isOnline = true
    window.dispatchEvent(new Event('online'))
    await pass(2)
    expect(done).toHaveBeenCalledOnce()
  })

  it('does not take the answer of a server that is busy for one', async () => {
    const session = await open()
    const done = vi.fn()
    server.problem = { status: 'busy', afterMs: 3_000 }
    void session.pull().then(done)
    await pass(100)
    expect(done).not.toHaveBeenCalled()
    server.problem = null
    await pass(3_000)
    expect(done).toHaveBeenCalledOnce()
  })

  it('is caught up with a signal once its change is here, or after a while', async () => {
    server.connect(MINE)
    const session = await open()
    let text = ''
    void session.caughtUp().then(() => { text = textOf(session) })
    server.answer(QUESTION, 'Van een ander')
    await pass(1)
    expect(text).toBe('Van een ander')

    server.tab(MINE).isOnline = false
    server.answer(QUESTION, 'Nog iets')
    const done = vi.fn()
    void session.caughtUp().then(done)
    await pass(1_999)
    expect(done).not.toHaveBeenCalled()
    await pass(1)
    expect(done).toHaveBeenCalledOnce()
  })
})

describe('a new row', () => {
  const row = { requestId: 'een', group: '1.actiepunten.tekst' }

  it('is in the document when its number comes', async () => {
    const session = await open()
    expect(await session.addRow(row)).toBe(1)
    expect(session.client.doc.getMap('instances').has('1.actiepunten.tekst[1]')).toBe(true)
    expect(session.revision.value).toBe(2)
  })

  it('has no number when it is gone again', async () => {
    const session = await open()
    await session.addRow(row)
    server.write((doc) => doc.getMap('instances').delete('1.actiepunten.tekst[1]'))
    expect(await session.addRow(row)).toBeNull()

  })

  it('rejects when the server did not say, and the client looks why', async () => {
    const session = await open()
    server.problem = { status: 'refused', problem: 'update-refused' }
    await expect(session.addRow(row)).rejects.toThrow(new NotDoneError('update-refused'))
    server.problem = { status: 'busy', afterMs: 1_000 }
    await expect(session.addRow(row)).rejects.toThrow(new NotDoneError('busy'))
    server.problem = null
    await pass(1)
    expect(server.requests.at(-1)).toBe('pull')

    server.tab(MINE).isOnline = false
    await expect(session.addRow(row)).rejects.toThrow('Failed to fetch')
  })

  it('looks again when the document is gone after it', async () => {
    const session = await open()
    vi.spyOn(server, 'request' as never).mockImplementationOnce(((_id: string, _kind: string, answer: () => object) =>
      Promise.resolve({ ...answer(), unavailable: true })) as never)
    expect(await session.addRow(row)).toBe(1)
    await pass(1)
    expect(server.requests.at(-1)).toBe('pull')
  })
})

describe('an answer that the server fills in', () => {
  const wanted = { address: QUESTION, value: 'Een begin' }

  it('is there once, also when two tabs ask for it', async () => {
    const [mine, theirs] = [await open(), await open('a1:noor')]
    expect(await Promise.all([mine.fill(wanted), theirs.fill(wanted)])).toEqual([true, true])
    expect([textOf(mine), rawText(server.doc, QUESTION)]).toEqual(['Een begin', 'Een begin'])
  })

  it('does not replace another one, not even an emptied one', async () => {
    const session = await open()
    server.answer(QUESTION, '')
    expect(await session.fill(wanted)).toBe(false)
    expect(textOf(session)).toBe('')
  })
})

it('waits for no change that a signal announced once the client stops', async () => {
  server.connect(MINE)
  const session = await open()
  const { value: before } = session.revision
  server.problem = { status: 'refused', problem: 'session' }
  server.tell({ type: 'changed', revision: 9 })
  const caughtUp = session.caughtUp(60_000)
  await pass(1_000)
  await caughtUp
  expect(session.status.value.stopped).toBe('session')
  expect(session.revision.value).toBe(before)
})

describe('whether everything gets stored', () => {
  it('is so at once when there is nothing to store, and else when it is', async () => {
    const session = await open()
    expect(await session.becomesStored()).toBe(true)
    setText(session.client.doc, QUESTION, 'Hallo')
    await Promise.resolve()
    const isStored = session.becomesStored()
    await pass(10)
    expect(await isStored).toBe(true)
  })

  it('is not so when sending fails, the client stops, or nobody waits for it', async () => {
    const session = await open()
    server.tab(MINE).isOnline = false
    setText(session.client.doc, QUESTION, 'Hallo')
    await Promise.resolve()
    const failed = session.becomesStored()
    await pass(10)
    expect(await failed).toBe(false)

    server.tab(MINE).isOnline = true
    server.holdsBack = true
    let abort = () => {}
    const aborted = session.becomesStored(new Promise((resolve) => { abort = resolve }))
    abort()
    expect(await aborted).toBe(false)

    server.holdsBack = false
    server.problem = { status: 'refused', problem: 'session' }
    const loggedOut = session.becomesStored()
    while (server.carry());
    await pass(10)
    expect(await loggedOut).toBe(false)
  })
})

const kept = () => sessionStorage.getItem('document:sam:a1:sam')

describe('logging out', () => {
  it('sends what is not stored once more, and leaves nothing in the storage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const session = await open()
    expect(hasUnsavedForm()).toBe(false)
    setText(session.client.doc, QUESTION, 'Hallo')
    expect(hasUnsavedForm()).toBe(true)
    show('hidden')
    expect(kept()).not.toBeNull()

    const { init, logout } = useAuth()
    await init()
    await logout()
    expect(kept()).toBeNull()
    show('hidden')
    window.dispatchEvent(new Event('pagehide'))
    await pass(60_000)
    expect(kept()).toBeNull()
    expect(rawText(server.doc, QUESTION)).toBe('Hallo')
    expect(hasUnsavedForm()).toBe(false)
  })
})

describe('a page that comes and goes', () => {

  it('keeps what is unsent when the page is hidden, and sends nothing for it', async () => {
    const session = await open()
    server.tab(MINE).isOnline = false
    setText(session.client.doc, QUESTION, 'Hallo')
    show('visible')
    expect(kept()).toBeNull()
    show('hidden')
    expect(kept()).not.toBeNull()
  })

  it('sends once more when the page goes, and goes on when it comes back', async () => {
    const session = await open()
    setText(session.client.doc, QUESTION, 'Hallo')
    window.dispatchEvent(new Event('pagehide'))
    expect(server.requests).toEqual(['open', 'write'])
    await pass(60_000)
    expect(server.requests).toHaveLength(2)

    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }))
    await pass(1)
    expect(server.requests).toHaveLength(2)
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await pass(1)
    expect(server.requests.at(-1)).toBe('open')
    expect(textOf(session)).toBe('Hallo')
    expect(session.status.value.saved).toBe(true)
  })

  it('leaves what is unsent for the next form in the tab, and is over once', async () => {
    const session = await open()
    server.tab(MINE).isOnline = false
    setText(session.client.doc, QUESTION, 'Hallo')
    expect(session.isOver).toBe(false)
    session.close()
    session.close()
    expect(session.isOver).toBe(true)
    server.tab(MINE).isOnline = true
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    await pass(60_000)
    expect(server.requests).toEqual(['open'])

    const next = await open()
    expect(textOf(next)).toBe('Hallo')
    await pass(10)
    expect(rawText(server.doc, QUESTION)).toBe('Hallo')
    expect(kept()).toBeNull()
  })

  it('leaves nothing for the next form once its last request stored everything', async () => {
    const session = await open()
    setText(session.client.doc, QUESTION, 'Hallo')
    session.close()
    expect(kept()).not.toBeNull()
    await pass(1)
    expect(rawText(server.doc, QUESTION)).toBe('Hallo')
    expect(kept()).toBeNull()
  })

  it.each([
    ['refused', () => { server.problem = { status: 'refused', problem: 'update-refused' } }],
    ['lost', () => { server.tab(MINE).isOnline = false }],
  ])('keeps its work when the last request is %s', async (_what, happens) => {
    const session = await open()
    happens()
    setText(session.client.doc, QUESTION, 'Hallo')
    session.close()
    await pass(1)
    expect(kept()).not.toBeNull()
  })

  it('keeps what the host did not take off its hands', async () => {
    const session = await open()
    server.problem = { status: 'refused', problem: 'forbidden' }
    setText(session.client.doc, QUESTION, 'Hallo')
    await pass(10)
    server.problem = null
    setText(session.client.doc, OTHER, 'Daarna')
    session.close()
    await pass(1)
    expect(kept()).toContain(QUESTION)
  })

  it.each([{ isClosed: true }, { isClosed: false }])('forgets what another way to save took over, and not what has no place (closed: $isClosed)', async ({ isClosed }) => {
    const first = await open()
    server.problem = { status: 'refused', problem: 'forbidden' }
    setText(first.client.doc, QUESTION, 'Hallo')
    await pass(10)
    first.close()
    server.problem = null

    const session = await open()
    server.tab(MINE).isOnline = false
    setText(session.client.doc, OTHER, 'Van mij')
    if (isClosed) session.close()
    expect(session.client.unsentWork()).toMatchObject([{ address: OTHER }])
    session.discard()
    expect(session.client.unsentWork()).toEqual([])
    session.close()
    server.tab(MINE).isOnline = true

    const next = await open()
    await pass(60_000)
    expect(next.client.doc.getMap('answers').has(OTHER)).toBe(false)
    expect(host.unplaced).toHaveBeenLastCalledWith([expect.objectContaining({ entry: expect.objectContaining({ address: QUESTION }) })])
    expect(server.doc.getMap('answers').has(OTHER)).toBe(false)
  })
})
