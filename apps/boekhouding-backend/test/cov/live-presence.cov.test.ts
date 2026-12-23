import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  createPresenceRegistry,
  FIELD_PATTERN,
  filterPresence,
  SECTION_PATTERN,
  type PresenceConnection,
  type PresenceLimits,
  type PresenceUser,
} from '../../src/live/presence.js'

const sam: PresenceUser = { id: 'user-sam', name: 'Sam de Vries' }
const noor: PresenceUser = { id: 'user-noor', name: 'Noor Bakker' }

const LIMITS: PresenceLimits = { maxClientsPerUser: 20, maxUpdates: 1000, windowMs: 10_000 }

// A person on one connection. `send` is one inbound awareness update, as
// Hocuspocus hands it to the hook, and returns what is left of it.
function connection(registry = createPresenceRegistry(), user = sam, limits: Partial<PresenceLimits> = {}) {
  const state: PresenceConnection = { windowStart: 0, updates: 0 }
  return {
    registry,
    state,
    send(states: Record<number, unknown> = {}, removed: number[] = [], now = 0) {
      const inbound = {
        states: new Map<number, unknown>(Object.entries(states).map(([clientId, value]) => [Number(clientId), value])),
        removed: new Set(removed),
      }
      filterPresence(registry, user, state, { ...LIMITS, ...limits }, inbound.states, inbound.removed, now)
      return { states: Object.fromEntries(inbound.states), removed: [...inbound.removed] }
    },
  }
}

describe('what a client may say about itself', () => {
  it('keeps the position and takes the person from the login', () => {
    const { send } = connection()
    expect(send({ 7: { namespace: 'dpia', section: '2', field: '2.1.3' } })).toEqual({
      states: { 7: { user: { id: 'user-sam', name: 'Sam de Vries' }, namespace: 'dpia', section: '2', field: '2.1.3' } },
      removed: [],
    })
  })

  it('replaces a forged person and drops every key it does not know', () => {
    const { send } = connection()
    const { states } = send({
      7: {
        user: { id: 'user-noor', name: 'Noor Bakker', admin: true },
        namespace: 'prescan',
        section: '1',
        field: '1.2',
        cursor: { anchor: 4, head: 9 },
        color: '#ff0000',
        __proto__: { role: 'owner' },
      },
    })
    expect(states[7]).toEqual({
      user: { id: 'user-sam', name: 'Sam de Vries' },
      namespace: 'prescan',
      section: '1',
      field: '1.2',
    })
    expect(Object.keys(states[7] as object)).toEqual(['user', 'namespace', 'section', 'field'])
  })

  it('does not hand out the object it was given for the person', () => {
    const { send } = connection()
    const { states } = send({ 7: {} })
    expect((states[7] as { user: PresenceUser }).user).not.toBe(sam)
  })

  it.each(['prescan', 'dpia', 'iama'])('accepts the namespace %s', (namespace) => {
    const { send } = connection()
    expect(send({ 7: { namespace } }).states[7]).toMatchObject({ namespace })
  })

  it.each([
    ['another word', 'aiia'],
    ['upper case', 'DPIA'],
    ['a number', 1],
    ['an object', { toString: () => 'dpia' }],
    ['an array', ['dpia']],
    ['nothing', undefined],
  ])('makes the namespace null when it is %s', (_label, namespace) => {
    const { send } = connection()
    expect(send({ 7: { namespace } }).states[7]).toMatchObject({ namespace: null })
  })

  it.each([
    ['a number', 3],
    ['an object', { id: '2.1' }],
    ['an array', ['2.1']],
    ['a boolean', true],
    ['null', null],
    ['nothing', undefined],
  ])('makes a section and a field null when they are %s', (_label, value) => {
    const { send } = connection()
    expect(send({ 7: { section: value, field: value } }).states[7]).toMatchObject({ section: null, field: null })
  })

  it.each([
    ['a number', 42],
    ['zero', 0],
    ['a string', 'dpia'],
    ['an empty string', ''],
    ['false', false],
    ['an array', [1, 2, 3]],
  ])('turns a state that is %s into a presence without a position', (_label, state) => {
    const { send } = connection()
    expect(send({ 7: state }).states[7]).toEqual({
      user: { id: 'user-sam', name: 'Sam de Vries' },
      namespace: null,
      section: null,
      field: null,
    })
  })
})

describe('what a section and a field look like', () => {
  // The three sources have these: a root that is a number, the IAMA root 1.0,
  // ids with letters and words, and the longest task id of all.
  it.each(['0', '20', '1.0', '2.2A', '4.2.b', '2.2B.4.afbeeldingen.afbeelding', '3.1-a'])(
    'keeps the task id %s as a section and as a field',
    (id) => {
      const { send } = connection()
      expect(send({ 7: { section: id, field: id } }).states[7]).toMatchObject({ section: id, field: id })
    },
  )

  it.each(['2.1.3[0]', '4.2.b[1]', '2.1[12]'])('keeps %s as a field, and not as a section', (id) => {
    const { send } = connection()
    expect(send({ 7: { section: id, field: id } }).states[7]).toMatchObject({ section: null, field: id })
  })

  it.each([
    ['a property of every object', 'constructor'],
    ['the prototype key', '__proto__'],
    ['a word', 'prototype'],
    ['an empty string', ''],
    ['a letter first', 'a.1'],
    ['a dot first', '.1'],
    ['a dot last', '2.'],
    ['two dots', '2..1'],
    ['a space', '2.1 '],
    ['a line break after it', '2.1\n'],
    ['an underscore', '2.1_a'],
    ['a slash', '2/1'],
    ['an index in the middle', '2[0].1'],
    ['two indexes', '2.1[0][1]'],
    ['an index that is not a number', '2.1[a]'],
    ['an empty index', '2.1[]'],
    ['a negative index', '2.1[-1]'],
    ['markup', '<img src=x>'],
  ])('makes a section and a field null for %s', (_label, value) => {
    const { send } = connection()
    expect(send({ 7: { section: value, field: value } }).states[7]).toMatchObject({ section: null, field: null })
  })

  it('keeps up to 255 characters, and makes a longer one null', () => {
    const { send } = connection()
    const longest = '1'.repeat(255)
    expect(send({ 7: { section: longest, field: longest } }).states[7]).toMatchObject({ section: longest, field: longest })
    expect(send({ 7: { section: `${longest}1`, field: `${longest}1` } }).states[7]).toMatchObject({
      section: null,
      field: null,
    })
  })

  it('uses the shapes the output schema gives a completed task and an answer key', () => {
    const schema = JSON.parse(
      readFileSync(new URL('../../../../schemas/assessment-output.v2.schema.json', import.meta.url), 'utf8'),
    )
    expect(SECTION_PATTERN.source).toBe(schema.properties.metadata.properties.completedTasks.items.pattern)
    expect(FIELD_PATTERN.source).toBe(schema.$defs.answerKey.pattern)
  })
})

describe('whose client id it is', () => {
  it('drops a state for a client id that belongs to someone else', () => {
    const registry = createPresenceRegistry()
    connection(registry, sam).send({ 7: { section: '1' } })

    const forged = connection(registry, noor).send({ 7: { section: '9' }, 8: { section: '2' } })
    expect(forged.states).toEqual({
      8: { user: { id: 'user-noor', name: 'Noor Bakker' }, namespace: null, section: '2', field: null },
    })
    expect(registry.owners.get(7)).toBe('user-sam')
  })

  it('does not let a taken client id become the one of a connection', () => {
    const registry = createPresenceRegistry()
    connection(registry, sam).send({ 7: {} })

    const noorsConnection = connection(registry, noor)
    expect(noorsConnection.send({ 7: {} }).states).toEqual({})
    expect(noorsConnection.state.clientId).toBeUndefined()
    expect(Object.keys(noorsConnection.send({ 8: {} }).states)).toEqual(['8'])
  })

  it('drops the removal of any client id but the one of this connection', () => {
    const registry = createPresenceRegistry()
    connection(registry, sam).send({ 7: {} })
    // A second tab of the same person.
    connection(registry, noor).send({ 9: {} })

    const noorsConnection = connection(registry, noor)
    expect(noorsConnection.send({}, [7, 8, 9, 99])).toEqual({ states: {}, removed: [] })
    noorsConnection.send({ 8: {} })
    expect(noorsConnection.send({}, [7, 8, 9, 99])).toEqual({ states: {}, removed: [8] })
  })

  it('lets a person take their own client id along to a new connection', () => {
    const registry = createPresenceRegistry()
    connection(registry, sam).send({ 7: { section: '1' } })

    const reconnected = connection(registry, sam)
    expect(reconnected.send({ 7: { section: '2' } }).states[7]).toMatchObject({ section: '2' })
    expect(reconnected.send({}, [7]).removed).toEqual([7])
  })

  it('keeps a client id for its person after that person removed its state', () => {
    const registry = createPresenceRegistry()
    const samsConnection = connection(registry, sam)
    samsConnection.send({ 7: {} })
    samsConnection.send({}, [7])

    expect(connection(registry, noor).send({ 7: {} }).states).toEqual({})
    expect(samsConnection.send({ 7: { section: '3' } }).states[7]).toMatchObject({ section: '3' })
  })

  it('handles a state and a removal in one update together', () => {
    const { send } = connection()
    send({ 7: {} })
    expect(send({ 7: { section: '4' } }, [7])).toMatchObject({ states: { 7: { section: '4' } }, removed: [7] })
  })
})

describe('one client id per connection', () => {
  it('speaks for the first client id it used and drops every other, in that update and after', () => {
    const { send, state, registry } = connection()
    expect(Object.keys(send({ 1: {}, 2: {}, 3: {} }).states)).toEqual(['1'])
    expect(send({ 2: { section: '5' } }).states).toEqual({})
    expect(send({ 2: { section: '5' }, 1: { section: '6' } }).states).toEqual({
      1: { user: { id: 'user-sam', name: 'Sam de Vries' }, namespace: null, section: '6', field: null },
    })
    expect(state.clientId).toBe(1)
    expect([...registry.owners.keys()]).toEqual([1])
  })

  it('leaves one state of the five thousand that one update carries', () => {
    const { send, registry } = connection()
    const many = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [index + 1, { field: '2.1' }]))
    expect(Object.keys(send(many).states)).toEqual(['1'])
    expect(registry.owners.size).toBe(1)
  })

  it('stops speaking for its client id once that belongs to someone else', () => {
    const registry = createPresenceRegistry()
    const first = connection(registry, sam, { maxClientsPerUser: 1 })
    first.send({ 1: {} })
    // Another tab of the same person pushes id 1 out, and a colleague takes it.
    connection(registry, sam, { maxClientsPerUser: 1 }).send({ 2: {} })
    connection(registry, noor).send({ 1: {} })

    expect(first.send({ 1: { section: '3' } }, [1])).toEqual({ states: {}, removed: [] })
    expect(registry.owners.get(1)).toBe('user-noor')
  })
})

describe('how many client ids a person has', () => {
  it('forgets the client id a person used longest ago once that person has too many', () => {
    const registry = createPresenceRegistry()
    const limits = { maxClientsPerUser: 2 }
    const first = connection(registry, sam, limits)
    first.send({ 1: {} })
    connection(registry, sam, limits).send({ 2: {} })
    // Used again: 2 is now the one used longest ago.
    first.send({ 1: {} })
    connection(registry, sam, limits).send({ 3: {} })

    expect([...registry.owners.keys()].sort()).toEqual([1, 3])
    expect([...registry.clients.get('user-sam')!]).toEqual([1, 3])
    // The forgotten id is free again, for its old tab or for anyone else.
    expect(connection(registry, noor).send({ 2: {} }).states[2]).toMatchObject({ user: { id: 'user-noor' } })
  })

  it('never forgets a client id of someone else to make room', () => {
    const registry = createPresenceRegistry()
    const limits = { maxClientsPerUser: 1 }
    connection(registry, noor, limits).send({ 50: {} })
    connection(registry, sam, limits).send({ 1: {} })
    connection(registry, sam, limits).send({ 2: {} })

    expect(registry.owners.get(50)).toBe('user-noor')
    expect(registry.owners.has(1)).toBe(false)
    expect(registry.owners.get(2)).toBe('user-sam')
  })
})

describe('how many updates', () => {
  const limits = { maxUpdates: 3, windowMs: 10_000 }
  // Any moment on a real clock: the first update starts the first window.
  const T = 1_800_000_000_000

  it('drops what one connection sends on top of its share, states and removals alike', () => {
    const { send } = connection(undefined, sam, limits)
    for (const now of [T, T + 1000, T + 2000]) {
      expect(send({ 7: { section: '1' } }, [], now).states[7]).toMatchObject({ section: '1' })
    }
    expect(send({ 7: { section: '2' } }, [7], T + 3000)).toEqual({ states: {}, removed: [] })
    expect(send({}, [7], T + 9999)).toEqual({ states: {}, removed: [] })
  })

  it('counts an update that carries nothing too', () => {
    const { send } = connection(undefined, sam, limits)
    for (const now of [T, T + 1000, T + 2000]) send({}, [], now)
    expect(send({ 7: {} }, [], T + 3000).states).toEqual({})
  })

  it('starts again when the window has passed', () => {
    const { send } = connection(undefined, sam, limits)
    for (const now of [T, T + 1000, T + 2000, T + 3000]) send({ 7: {} }, [], now)
    expect(send({ 7: { section: '3' } }, [], T + 10_000).states[7]).toMatchObject({ section: '3' })
    // A new window, counted from that update.
    expect(send({ 7: {} }, [], T + 19_999).states[7]).toBeDefined()
    expect(send({ 7: {} }, [], T + 19_999).states[7]).toBeDefined()
    expect(send({ 7: {} }, [], T + 19_999).states).toEqual({})
    expect(send({ 7: {} }, [], T + 20_000).states[7]).toBeDefined()
  })

  it('counts each connection by itself', () => {
    const registry = createPresenceRegistry()
    const busy = connection(registry, sam, limits)
    for (const now of [T, T + 1000, T + 2000, T + 3000]) busy.send({ 7: {} }, [], now)
    expect(connection(registry, noor, limits).send({ 8: {} }, [], T + 3000).states[8]).toBeDefined()
  })

  it('reads the clock when it is not given the time', () => {
    const { state } = connection()
    const before = Date.now()
    filterPresence(createPresenceRegistry(), sam, state, LIMITS, new Map(), new Set())
    expect(state.windowStart).toBeGreaterThanOrEqual(before)
    expect(state.windowStart).toBeLessThanOrEqual(Date.now())
  })
})
