import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import type { Road, RoadEvent } from '@overheid-assessment/sync'
import { createRoad } from '../../src/documents/road'
import type { LiveSession, LiveSignal, LiveState } from '../../src/live/connection'

const LINEAGE = '7b1f0c52-3f0e-4c37-9d0f-0a4f6f5f6f10'

const state = ref<LiveState>('connecting')
const session = ref<LiveSession | null>(null)
const send = vi.fn<(message: LiveSignal) => void>()
let listeners: Map<string, Set<(signal: LiveSignal) => void>>
let scope: EffectScope
let heard: RoadEvent[]

function listen(): Road {
  const road = createRoad({
    state,
    session,
    send,
    onSignal: (type, listener) => {
      const ofType = listeners.get(type) ?? new Set()
      listeners.set(type, ofType.add(listener))
      return () => ofType.delete(listener)
    },
  })
  scope.run(() => road.listen((event) => heard.push(event)))
  return road
}

function receive(signal: LiveSignal): void {
  listeners.get(signal.type)?.forEach((listener) => listener(signal))
}

function logIn(role: string | null = 'editor', maxUpdateBytes: number | null = 1000): void {
  state.value = 'connected'
  session.value = { userId: 'user-7', role, maxUpdateBytes }
}

beforeEach(() => {
  state.value = 'connecting'
  session.value = null
  listeners = new Map()
  scope = effectScope()
  heard = []
  send.mockReset()
})

afterEach(() => scope.stop())

describe('when the road is open', () => {
  it('opens once the connection is logged in and the server takes updates', () => {
    const road = listen()
    expect(road.maxBytes).toBe(0)
    state.value = 'connected'
    expect(heard).toEqual([])

    logIn()
    expect(heard).toEqual([{ type: 'opened' }])
    expect(road.maxBytes).toBe(1000)
  })

  it('is open at once for a client that begins while the connection is there', () => {
    logIn('owner')
    listen()
    expect(heard).toEqual([{ type: 'opened' }])
  })

  it.each([['viewer', 1000], ['commenter', 1000], [null, 1000], ['editor', null]] as const)(
    'stays closed for role %s with a limit of %s', (role, limit) => {
      logIn(role, limit)
      listen()
      logIn(role, limit)
      expect(heard).toEqual([])
    },
  )

  it('closes when the connection goes or the role does, and opens again with it', () => {
    logIn()
    listen()
    state.value = 'disconnected'
    state.value = 'connected'
    logIn('viewer')
    logIn('owner')
    expect(heard.map(({ type }) => type)).toEqual(['opened', 'closed', 'opened', 'closed', 'opened'])
  })

  it('ends with the scope of the client', () => {
    logIn()
    listen()
    scope.stop()
    state.value = 'disconnected'
    receive({ type: 'again' })
    expect(heard).toEqual([{ type: 'opened' }])
  })
})

describe('what goes over it', () => {
  it('sends an update as text', () => {
    logIn()
    listen().send({ n: 3, lineage: LINEAGE, layout: 1, update: new Uint8Array([0, 1, 250]) })
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: 'write', n: 3, lineage: LINEAGE, layout: 1, update: 'AAH6',
    })
  })

  it('hands on what the server says', () => {
    logIn()
    listen()
    heard = []
    receive({ type: 'update', lineage: LINEAGE, update: 'AAH6' })
    receive({ type: 'stored', n: 3 })
    receive({ type: 'stored', n: 4, dropped: ['2.1[0]/2.1.1'] })
    receive({ type: 'refused', n: 5, reason: 'too-large' })
    receive({ type: 'again' })

    expect(heard).toEqual([
      { type: 'update', lineage: LINEAGE, update: new Uint8Array([0, 1, 250]) },
      { type: 'stored', n: 3 },
      { type: 'stored', n: 4, dropped: ['2.1[0]/2.1.1'] },
      { type: 'refused', n: 5, problem: 'too-large' },
      { type: 'again' },
    ])
  })

  it('takes a refusal it does not know for one of the update', () => {
    logIn()
    listen()
    heard = []
    receive({ type: 'refused', n: 5, reason: 'iets-nieuws' })
    receive({ type: 'refused', n: 6 })
    expect(heard).toEqual([
      { type: 'refused', n: 5, problem: 'update-refused' },
      { type: 'refused', n: 6, problem: 'update-refused' },
    ])
  })

  it('leaves out names of answers it cannot read', () => {
    logIn()
    listen()
    heard = []
    receive({ type: 'stored', n: 3, dropped: 'alles' })
    expect(heard).toEqual([{ type: 'stored', n: 3 }])
  })

  it('hands on an update that cannot be read as an empty one, so that the client looks for itself', () => {
    logIn()
    listen()
    heard = []
    receive({ type: 'update', lineage: LINEAGE, update: '%' })
    receive({ type: 'update', lineage: LINEAGE })
    expect(heard).toEqual([
      { type: 'update', lineage: LINEAGE, update: new Uint8Array() },
      { type: 'update', lineage: LINEAGE, update: new Uint8Array() },
    ])
  })

  it('ignores a message without the number or the lineage it is about', () => {
    logIn()
    listen()
    heard = []
    receive({ type: 'update', update: 'AAH6' })
    receive({ type: 'stored' })
    receive({ type: 'refused', reason: 'too-large' })
    expect(heard).toEqual([])
  })

  it('hands on nothing while it is closed', () => {
    listen()
    receive({ type: 'again' })
    receive({ type: 'stored', n: 3 })
    expect(heard).toEqual([])
  })
})
