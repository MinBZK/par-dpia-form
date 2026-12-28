import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeftAnswer } from '../../src/documents/leftAnswers'

const account = vi.hoisted(() => ({ id: 'sam' }))
vi.mock('keycloak-js', () => ({
  default: class {
    tokenParsed = { sub: account.id }
    init = () => Promise.resolve(true)
    logout = () => Promise.resolve()
  },
}))
vi.mock('../../src/config', () => ({ getConfig: () => ({}) }))

const item = (id: number, more: Partial<LeftAnswer> = {}): LeftAnswer => ({
  id, assessmentId: 'a1', assessmentName: 'Toets', address: '1.1', question: 'Vraag', why: 'Daarom.', mine: `Tekst ${id}`, stored: null, ...more,
})
const KEY = 'left-answers:sam'

let auth: ReturnType<typeof import('../../src/composables/useAuth').useAuth>
/** A page of its own in this tab: a reload keeps only the storage. */
async function load(id = 'sam') {
  account.id = id
  vi.resetModules()
  auth = (await import('../../src/composables/useAuth')).useAuth()
  await auth.init()
  return (await import('../../src/documents/leftAnswers')).useLeftAnswers
}
const idsOf = (list: { items: { value: readonly LeftAnswer[] } }) => list.items.value.map(({ id }) => id)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(async () => new Response()))
  sessionStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the answers of this tab that are not stored', () => {
  it('stay over a reload until somebody is done with them', async () => {
    const list = (await load())()
    expect(list.add([item(1), item(2)])).toBe(true)
    list.add([item(2), item(3)])
    expect(idsOf(list)).toEqual([1, 2, 3])

    const again = (await load())()
    expect(idsOf(again)).toEqual([1, 2, 3])
    again.remove(2)
    again.add([item(2)])
    expect(idsOf(again)).toEqual([1, 3])
    again.remove(1)
    again.remove(3)
    expect(sessionStorage).toHaveLength(0)
  })

  it('get another reason once more is known', async () => {
    const list = (await load())()
    list.add([item(1, { why: 'Je had dit antwoord leeggemaakt. Daarom.' }), item(2, { assessmentId: 'a2' }), item(3, { why: 'Iets anders.' })])
    list.explain('a1', 'Daarom.', 'Hierom.')
    expect(list.items.value.map(({ why }) => why)).toEqual(['Je had dit antwoord leeggemaakt. Hierom.', 'Daarom.', 'Iets anders.'])
  })

  it('are of one person', async () => {
    const useLeftAnswers = await load()
    useLeftAnswers().add([item(1)])
    const { user } = auth
    const sam = user.value
    user.value = null
    expect(idsOf(useLeftAnswers())).toEqual([])
    user.value = sam
    expect(idsOf(useLeftAnswers())).toEqual([1])
    expect(idsOf((await load('noor'))())).toEqual([])
  })

  it.each(['no json', '{"id":1}'])('start empty when the storage holds something else: %s', async (held) => {
    sessionStorage.setItem(KEY, held)
    expect(idsOf((await load())())).toEqual([])
  })

  it('are in this page alone when the storage does not take them', async () => {
    const list = (await load())()
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    expect(list.add([item(1)])).toBe(false)
    expect(idsOf(list)).toEqual([1])
    setItem.mockRestore()
    expect(list.add([])).toBe(true)
    expect(sessionStorage.getItem(KEY)).toContain('Tekst 1')
  })

  it('have one item for one text, whoever tells about it', async () => {
    const list = (await load())()
    list.add([item(1, { mine: 'Van' }), item(2, { mine: 'Van', address: '1.2' }), item(3, { mine: 'Van', assessmentId: 'a2' })])
    list.add([item(4, { mine: 'Van' })])
    expect(idsOf(list)).toEqual([1, 2, 3])
    list.add([item(5, { mine: 'Van Sam' }), item(6, { mine: 'Iets anders' })])
    expect(idsOf(list)).toEqual([2, 3, 5, 6])
  })

  it('have an item for each thing without a text', async () => {
    const list = (await load())()
    list.add([item(1, { mine: null }), item(2, { mine: null, address: null }), item(3, { mine: null, address: null })])
    list.add([item(4, { mine: null }), item(5, { mine: null, why: 'Iets anders.' }), item(6)])
    expect(idsOf(list)).toEqual([1, 2, 3, 5, 6])
  })
})

describe('what stands there now', () => {
  it('comes from the form that is open, and stays as it was after that', async () => {
    const list = (await load())()
    list.add([item(1), item(2, { assessmentId: 'a2', stored: 'Eerder' })])
    const [mine, other] = list.items.value
    let now = 'Van Noor'
    const stop = list.follow({ assessmentId: 'a1', storedNow: () => now, unsent: () => [] })
    expect([list.storedNow(mine), list.storedNow(other)]).toEqual(['Van Noor', 'Eerder'])
    now = 'Weer anders'
    expect(list.storedNow(mine)).toBe('Weer anders')

    stop()
    expect(list.openForm.value).toBeNull()
    expect(list.items.value.map(({ stored }) => stored)).toEqual(['Weer anders', 'Eerder'])
  })

  it('names what the server does not have yet of that form', async () => {
    const list = (await load())()
    expect(list.unsent()).toEqual([])
    list.follow({ assessmentId: 'a1', storedNow: () => null, unsent: () => [item(-1)] })
    expect(list.unsent()).toEqual([item(-1)])
  })

  it('is of the form that opened last', async () => {
    const list = (await load())()
    list.add([item(1)])
    const stopFirst = list.follow({ assessmentId: 'a1', storedNow: () => 'Eerste', unsent: () => [] })
    list.follow({ assessmentId: 'a1', storedNow: () => 'Tweede', unsent: () => [] })
    stopFirst()
    expect(list.storedNow(list.items.value[0])).toBe('Tweede')
  })
})

describe('logging out', () => {
  it('takes the list along, and what a form still does after that does not bring it back', async () => {
    const list = (await load())()
    const { hasUnsavedForm } = await import('../../src/documents/inUse')
    expect(hasUnsavedForm()).toBe(false)
    const closeForm = list.follow({ assessmentId: 'a1', storedNow: () => 'Van Noor', unsent: () => [] })
    list.add([item(1)])
    expect(hasUnsavedForm()).toBe(true)

    await auth.logout()
    expect(list.add([item(2)])).toBe(false)
    closeForm()
    expect(idsOf(list)).toEqual([])
    expect(sessionStorage).toHaveLength(0)

    expect(idsOf((await load('noor'))())).toEqual([])
    expect(idsOf((await load('sam'))())).toEqual([])
  })
})
