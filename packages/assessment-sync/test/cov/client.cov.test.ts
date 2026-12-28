import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { DocumentClient } from '../../src/client.js'
import type { ClientHost } from '../../src/client.js'
import { heldAt, rowContent, standingAt } from '../../src/entries.js'
import type { KeptEntry } from '../../src/entries.js'
import { readKept } from '../../src/kept.js'
import { LAYOUT_VERSION, rawText, rootsOf } from '../../src/layout.js'
import type { Refusal } from '../../src/protocol.js'
import type { Unplaced } from '../../src/putBack.js'
import type { DocChanges } from '../../src/types.js'
import {
  addInstance,
  editText,
  removeAnswer,
  removeInstance,
  setCompleted,
  setText,
  setValue,
} from '../../src/write.js'
import { DAMAGED, MISFIT, UNPLACEABLE } from '../helpers/damaged.js'
import { answer, stateOf } from '../helpers/states.js'
import { TabStorage } from '../helpers/tabStorage.js'
import { settled, VirtualClock } from '../helpers/virtualClock.js'
import { World } from '../helpers/world.js'
import type { Page, Travelling } from '../helpers/world.js'

const start = stateOf({
  '0.1': answer('begin'),
  '9.1': answer('Een tekst.'),
  '2.1': [{ _index: 1, '2.1.1': answer('naam'), '2.1.t': answer('uitleg') }],
})
const ROW = '2.1[1]'
const ROW_TEXT = '2.1[1]/2.1.t'
const SAVED = { saved: true, failures: 0, kept: true, stopped: null }
const value = (of: string): { kind: 'value'; value: string } => ({ kind: 'value', value: of })
const text = (of: string): { kind: 'text'; value: string } => ({ kind: 'text', value: of })

type Reply = NonNullable<Travelling['answer']>

/** A world with one open page, and what a test does with its requests. */
class Scene {
  readonly world = new World(start)
  page!: Page

  static async open(texts = ['9.1', ROW_TEXT], storage = new TabStorage()): Promise<Scene> {
    const scene = new Scene()
    scene.page = await scene.world.page('sam', texts, storage)
    return scene
  }

  /** The request that is on its way, after it had the time to leave. */
  async request(after = 0): Promise<Travelling> {
    await this.world.clock.advance(after)
    const travelling = this.world.of(this.page)
    if (travelling === undefined) throw new Error('no request')
    return travelling
  }

  get isQuiet(): boolean {
    return this.world.of(this.page) === undefined
  }

  /** Let the next request be answered by the server, or with something else. */
  async answer(reply?: Reply, after = 0): Promise<void> {
    const travelling = await this.request(after)
    if (reply !== undefined) travelling.answer = reply
    await this.world.deliver(travelling)
  }

  async lose(after = 0): Promise<void> {
    await this.world.lose(await this.request(after))
  }

  async refuse(problem: Refusal, after = 0): Promise<void> {
    await this.answer({ status: 'refused', problem }, after)
  }

  /** Something another person stored, and this page did not hear of. */
  other(change: (doc: Y.Doc) => void): void {
    this.world.server.write(change)
  }

  held(address: string): unknown {
    return heldAt(this.world.server.doc, address)
  }
}

describe('opening', () => {
  it('gives the document once it is there, and tells so', async () => {
    const world = new World(start)
    const page = world.visit('sam')
    expect(() => page.client.doc).toThrow('not open')
    expect(page.client.status).toEqual(SAVED)
    expect(page.client.unsentWork()).toEqual([])
    await world.clock.advance(0)
    await world.deliver(world.of(page) as Travelling)
    expect(page.replacements).toBe(1)
    expect(page.store.get('0.1')).toEqual(value('begin'))
    expect(page.client.position).toEqual({
      lineage: 'lineage 1',
      layout: LAYOUT_VERSION,
      seq: 0,
      vector: Y.encodeStateVector(world.server.doc),
    })
  })

  it('takes a client id that is not in use, and not one of the server', async () => {
    const world = new World(start)
    const taken = new Y.Doc()
    taken.clientID = 70_000
    setText(taken, '9.2', 'x')
    world.server.write((doc) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(taken)))
    const ids = [3, 0xffff, 70_000, 70_001]
    const ignore = (): void => {}
    const client = new DocumentClient({
      transport: { open: () => Promise.resolve(world.server.open()), exchange: () => new Promise(() => {}) },
      storage: new TabStorage(),
      clock: world.clock,
      randomId: () => ids.shift() as number,
      host: { changed: ignore, replaced: ignore, statusChanged: ignore, check: ignore, unplaced: ignore },
    })
    client.open()
    await world.clock.advance(0)
    expect(client.doc.clientID).toBe(70_001)
    expect(ids).toEqual([])
  })

  it('reads no answer to a request from before the page went away', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.client.pull()
    const pull = await scene.request()
    page.client.open()
    await world.deliver(pull)
    const first = await scene.request()
    page.client.open()
    await world.deliver(first)
    expect(page.replacements).toBe(1)
    await world.quiet()
    expect(page.replacements).toBe(2)
  })

  it('looks once more when someone asked for it after the server gave the document', async () => {
    const scene = new Scene()
    scene.page = scene.world.visit('sam')
    const { page, world } = scene
    const opening = await scene.request()
    world.arrive(opening)
    scene.other((doc) => setValue(doc, '0.1', 'noor'))
    page.client.pull()
    await world.deliver(opening)
    expect(page.store.get('0.1')).toEqual(value('begin'))
    await scene.answer()
    expect(page.store.get('0.1')).toEqual(value('noor'))
    await world.clock.advance(60_000)
    expect(scene.isQuiet).toBe(true)
  })

  it('does not look again for what was asked before the request for the document left', async () => {
    const scene = new Scene()
    scene.page = scene.world.visit('sam')
    scene.page.client.pull()
    await scene.lose()
    scene.page.client.pull()
    await scene.answer(undefined, 5_000)
    await scene.world.clock.advance(60_000)
    expect(scene.isQuiet).toBe(true)
  })

  it('waits longer after every request that got no answer', async () => {
    const scene = new Scene()
    scene.page = scene.world.visit('sam')
    for (const [at, wait] of [5_000, 15_000, 45_000, 45_000].entries()) {
      await scene.lose()
      expect(scene.page.client.status.failures).toBe(at + 1)
      await scene.world.clock.advance(wait - 1)
      expect(scene.isQuiet).toBe(true)
      await scene.world.clock.advance(1)
    }
    await scene.answer()
    expect(scene.page.client.status).toEqual(SAVED)
  })

  it('goes at once when someone asks for it, and as late as a busy server asks', async () => {
    const scene = new Scene()
    scene.page = scene.world.visit('sam')
    await scene.lose()
    scene.page.client.retry()
    await scene.answer({ status: 'busy', afterMs: 2_000 })
    expect(scene.page.client.status.failures).toBe(0)
    await scene.world.clock.advance(1_999)
    expect(scene.isQuiet).toBe(true)
    await scene.answer(undefined, 1)
    expect(scene.page.isOpen).toBe(true)
  })

  it('takes a document it cannot read for no answer', async () => {
    const scene = new Scene()
    scene.page = scene.world.visit('sam')
    const travelling = await scene.request()
    scene.world.arrive(travelling)
    travelling.answer = { ...travelling.answer, state: Uint8Array.of(9, 9, 9) } as Reply
    await scene.world.deliver(travelling)
    expect(scene.page.client.status.failures).toBe(1)
    expect(scene.page.isOpen).toBe(false)
  })

  it.each(DAMAGED)('asks again after a document that %s', async (_name, state) => {
    const { page: earlier, world } = await Scene.open()
    earlier.type('9.1', 0, 'Nog ')
    for (const last of earlier.end()) await world.lose(last)
    const page = world.visit('sam', ['9.1'], earlier.storage)
    await world.clock.advance(0)
    const travelling = world.of(page) as Travelling
    world.arrive(travelling)
    travelling.answer = { ...travelling.answer, state } as Reply
    await world.deliver(travelling)
    expect(page.isOpen).toBe(false)
    await world.quiet()
    expect(rawText(world.server.doc, '9.1')).toBe('Nog Een tekst.')
    expect(page.client.status).toEqual(SAVED)
    page.expectInStep()
  })

  it.each(['session', 'document-unavailable', 'reload'] as const)(
    'stops at "%s" and keeps what was unsent',
    async (problem) => {
      const { page, world } = await Scene.open()
      page.type('9.1', 0, 'Nog ')
      for (const last of page.end()) await world.lose(last)
      const next = new Scene()
      next.page = next.world.visit('sam', [], page.storage)
      await next.refuse(problem)
      expect(next.page.client.status).toEqual({ ...SAVED, saved: false, stopped: problem })
      const kept = { kind: 'answer', address: '9.1', base: text('Een tekst.'), mine: text('Nog Een tekst.') }
      expect(next.page.client.unsentWork()).toEqual([expect.objectContaining(kept)])
      expect(readKept(page.storage.text, Infinity).works).toHaveLength(1)
      // The ordinary save took it over.
      next.page.client.discard()
      expect(next.page.client.status).toEqual({ ...SAVED, stopped: problem })
      expect(page.storage.text).toBeNull()
    },
  )

  it('stops at a document of another layout', async () => {
    const scene = new Scene()
    scene.page = scene.world.visit('sam')
    const travelling = await scene.request()
    scene.world.arrive(travelling)
    travelling.answer = { ...travelling.answer, layout: LAYOUT_VERSION + 1 } as Reply
    await scene.world.deliver(travelling)
    expect(scene.page.client.status.stopped).toBe('reload')
    expect(scene.page.isOpen).toBe(false)
  })

  it('hands over what is unsent when the person may not open it any more', async () => {
    const { page, world } = await Scene.open()
    page.type('9.1', 0, 'Nog ')
    for (const last of page.end()) await world.lose(last)
    const next = new Scene()
    next.page = next.world.visit('sam', [], page.storage)
    await next.refuse('forbidden')
    expect(next.page.client.status).toEqual({ ...SAVED, stopped: 'forbidden' })
    expect(next.page.list).toMatchObject([
      { entry: { address: '9.1', mine: text('Nog Een tekst.') }, reason: 'forbidden' },
    ])
    expect(readKept(page.storage.text, Infinity)).toEqual({ works: [], unplaced: next.page.list })
  })
})

describe('sending', () => {
  it('knows that there was nothing before a text that is typed bit by bit', async () => {
    const { page } = await Scene.open(['9.3'])
    page.type('9.3', 0, 'n')
    page.type('9.3', 1, 'ieuw')
    expect(page.client.unsentWork()).toMatchObject([{ address: '9.3', base: null, mine: text('nieuw') }])
  })

  it('sends the first change at once and the next ones together, at the pace of the server', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    const first = await scene.request()
    page.type('9.1', 1, 'b')
    page.type('9.1', 2, 'c')
    await world.deliver(first)
    await world.clock.advance(749)
    expect(scene.isQuiet).toBe(true)
    expect(page.client.status.saved).toBe(false)
    const second = await scene.request(1)
    world.arrive(second)
    second.answer = { ...second.answer, nextAfterMs: 3_000 } as Reply
    await world.deliver(second)
    expect(scene.held('9.1')).toEqual(text('abcEen tekst.'))
    expect(page.client.status).toEqual(SAVED)
    page.type('9.1', 3, 'd')
    await world.clock.advance(2_999)
    expect(scene.isQuiet).toBe(true)
    await scene.answer(undefined, 1)
    expect(scene.held('9.1')).toEqual(text('abcdEen tekst.'))
  })

  it('takes an answer it cannot read for no answer, and sends the same again', async () => {
    const scene = await Scene.open()
    scene.page.type('9.1', 0, 'a')
    const travelling = await scene.request()
    scene.world.arrive(travelling)
    travelling.answer = { ...travelling.answer, update: Uint8Array.of(9, 9, 9) } as Reply
    await scene.world.deliver(travelling)
    expect(scene.page.client.status).toEqual({ ...SAVED, saved: false, failures: 1 })
    await scene.answer(undefined, 5_000)
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
    expect(scene.page.client.status).toEqual(SAVED)
  })

  it('stops when the document no longer exists after a write that was stored', async () => {
    const scene = await Scene.open()
    scene.page.type('9.1', 0, 'a')
    const travelling = await scene.request()
    scene.world.arrive(travelling)
    travelling.answer = { ...travelling.answer, unavailable: true } as Reply
    await scene.world.deliver(travelling)
    expect(scene.page.client.status).toEqual({ ...SAVED, stopped: 'document-unavailable' })
    expect(scene.page.storage.text).toBeNull()
  })

  it('tells which answers the server removed because their row is gone', async () => {
    const scene = await Scene.open()
    scene.other((doc) => removeInstance(doc, '2.1', 1))
    scene.page.type(ROW_TEXT, 0, 'mijn ')
    await scene.answer()
    expect(scene.page.list).toMatchObject([{ entry: { address: ROW_TEXT, mine: text('mijn uitleg') }, reason: 'gone' }])
    expect(scene.page.editors.has(ROW_TEXT)).toBe(false)
    await scene.world.quiet()
    expect(scene.page.client.status).toEqual(SAVED)
  })
})

describe('a refusal', () => {
  it('gets a new replica and the work put back in it', async () => {
    const scene = await Scene.open()
    const { page } = scene
    const previous = page.client.doc
    page.type('9.1', 0, 'a')
    page.client.doc.transact(() => {
      setValue(page.client.doc, '0.1', 'mijn keuze')
      setCompleted(page.client.doc, '0', true)
    })
    await scene.refuse('update-refused')
    await scene.answer()
    expect(page.client.doc).not.toBe(previous)
    expect(page.checked.sort()).toEqual(['0.1', '9.1'])
    await scene.world.quiet()
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
    expect(scene.held('0.1')).toEqual(value('mijn keuze'))
    expect(rootsOf(scene.world.server.doc).completed.has('0')).toBe(true)
    expect(page.list).toEqual([])
    page.expectInStep()
  })

  it('does not double what was stored behind an answer that got lost', async () => {
    const scene = await Scene.open()
    scene.page.type('9.1', 0, 'a')
    const travelling = await scene.request()
    scene.world.arrive(travelling)
    await scene.world.lose(travelling)
    scene.page.type('9.1', 1, 'b')
    await scene.refuse('update-refused', 5_000)
    await scene.world.quiet()
    expect(scene.held('9.1')).toEqual(text('abEen tekst.'))
  })

  it('leaves a text alone that was stored whole, and writes one that is new', async () => {
    const scene = await Scene.open(['9.1', '9.2'])
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    const travelling = await scene.request()
    world.arrive(travelling)
    await world.lose(travelling)
    page.type('9.2', 0, 'nieuw')
    await scene.refuse('update-refused', 5_000)
    await world.quiet()
    expect([scene.held('9.1'), scene.held('9.2')]).toEqual([text('aEen tekst.'), text('nieuw')])
    expect(page.checked).toEqual(['9.2'])
  })

  it('does not double it either when the next page puts the work back', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    setValue(page.client.doc, '0.1', 'mijn keuze')
    const travelling = await scene.request()
    world.arrive(travelling)
    await world.lose(travelling)
    page.type('9.1', 1, 'b')
    await scene.refuse('update-refused', 5_000)
    expect(page.end()).toEqual([])
    const next = await world.page('sam', ['9.1'], page.storage)
    expect(scene.held('9.1')).toEqual(text('abEen tekst.'))
    expect(scene.held('0.1')).toEqual(value('mijn keuze'))
    expect(next.checked).toEqual(['9.1'])
  })

  it('that comes twice hands the work over, and typing goes on', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    await scene.refuse('too-large')
    await scene.answer()
    await scene.refuse('too-large', 750)
    expect(page.list).toMatchObject([{ entry: { address: '9.1', mine: text('aEen tekst.') }, reason: 'too-large' }])
    expect(page.client.status).toEqual(SAVED)
    await scene.answer()
    expect(page.editors.get('9.1')?.value).toBe('Een tekst.')
    page.type('9.1', 0, 'b')
    await world.quiet()
    expect(scene.held('9.1')).toEqual(text('bEen tekst.'))
    // A write that arrived starts the count anew.
    page.type('9.1', 0, 'c')
    await scene.refuse('update-refused')
    await world.quiet()
    expect(scene.held('9.1')).toEqual(text('cbEen tekst.'))
    expect(page.list).toHaveLength(1)
  })

  it('that keeps coming brings no more than one attempt in ten seconds', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    let writes = 0
    for (let second = 0; second < 60; second++) {
      page.type('9.1', 0, 'a ')
      await world.clock.advance(1_000)
      for (let next = world.of(page); next !== undefined; next = world.of(page)) {
        if (next.request?.update !== undefined) {
          writes++
          next.answer = { status: 'refused', problem: 'too-large' }
        }
        await world.deliver(next)
      }
    }
    expect(writes).toBeLessThan(10)
    expect(page.replacements).toBeLessThan(10)
    expect(page.list.length).toBeLessThan(10)
    // Someone who asks for it does not have to wait.
    page.type('9.1', 0, 'a ')
    await world.clock.advance(1_000)
    expect(scene.isQuiet).toBe(true)
    page.client.retry()
    await scene.answer()
    expect(page.client.status).toEqual(SAVED)
    const words = [...page.list.map(({ entry }) => (entry.kind === 'answer' ? entry.mine : null)), scene.held('9.1')]
    expect(JSON.stringify(words).split('a ')).toHaveLength(62)
  })

  it.each(['the write', 'a pull'])('counts no more once %s says that the work is stored', async (what) => {
    const scene = await Scene.open()
    const { page, world } = scene
    setValue(page.client.doc, '0.1', 'mijn keuze')
    await scene.refuse('update-refused')
    await scene.answer()
    if (what === 'a pull') {
      world.arrive(await scene.request(750))
      await scene.lose()
      await world.clock.advance(4_999)
      await scene.answer({ status: 'busy', afterMs: 10_000 }, 1)
      expect((await scene.request(10_000)).request?.update).toBeUndefined()
    }
    await world.quiet()
    expect(page.client.status).toEqual(SAVED)
    page.type('9.1', 0, 'a')
    await scene.refuse('update-refused', 750)
    await world.quiet()
    expect(page.list).toEqual([])
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
  })

  it('of a pull is no refusal of the work', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.client.pull()
    await scene.refuse('lineage')
    await scene.answer()
    expect(page.replacements).toBe(2)
    page.type('9.1', 0, 'a')
    await scene.refuse('update-refused')
    await world.quiet()
    expect(page.list).toEqual([])
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
  })

  it('because of an id of someone else sends the work under another one', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const id = page.client.doc.clientID
    const other = new Y.Doc()
    other.clientID = id
    Y.applyUpdate(other, world.server.bytes)
    setText(other, '9.2', 'van een ander')
    world.server.write((doc) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other)))
    world.server.clients.set(id, 'noor')
    page.type('9.1', 0, 'a')
    await world.quiet()
    expect(world.server.refusals).toEqual(['client-id'])
    expect(page.client.doc.clientID).not.toBe(id)
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
    expect(scene.held('9.2')).toEqual(text('van een ander'))
  })

  it('leaves the age of the work as it was', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const since = world.clock.now()
    setValue(page.client.doc, '0.1', 'mijn keuze')
    await scene.lose()
    world.server.rebuild()
    await scene.answer(undefined, 5_000)
    await scene.answer()
    expect(page.replacements).toBe(2)
    expect(page.client.unsentWork()).toMatchObject([{ address: '0.1', since }])
  })

  it('because the document was built anew does not count as the second one', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    world.server.rebuild()
    await scene.answer()
    await scene.answer()
    world.server.rebuild()
    await scene.answer(undefined, 750)
    await world.quiet()
    expect(world.server.refusals).toEqual(['lineage', 'lineage'])
    expect(page.list).toEqual([])
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
  })

  it('because the person may no longer write hands the work over and reads on', async () => {
    const scene = await Scene.open()
    scene.page.type('9.1', 0, 'a')
    await scene.refuse('forbidden')
    expect(scene.page.list).toMatchObject([{ entry: { address: '9.1' }, reason: 'forbidden' }])
    await scene.world.quiet()
    expect(scene.page.client.status).toEqual(SAVED)
    expect(scene.page.editors.get('9.1')?.value).toBe('Een tekst.')
  })

  it.each(['session', 'reload', 'document-unavailable'] as const)('"%s" stops and keeps the work', async (problem) => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    await scene.refuse(problem)
    expect(page.client.status).toEqual({ ...SAVED, saved: false, stopped: problem })
    expect(readKept(page.storage.text, Infinity).works).toHaveLength(1)
    page.type('9.1', 1, 'b')
    await world.clock.advance(60_000)
    expect(scene.isQuiet).toBe(true)
    // After a new login.
    page.client.open()
    await world.quiet()
    expect(scene.held('9.1')).toEqual(text('abEen tekst.'))
  })
})

describe('"ahead"', () => {
  /** A server that lost the last thing this page stored, and work of the page that builds on it. */
  const behind = async (): Promise<Scene & { whole: Uint8Array }> => {
    const scene = await Scene.open()
    const { page, world } = scene
    const before = world.server.bytes
    page.type('9.1', 0, 'een ')
    await scene.answer()
    const whole = world.server.bytes
    world.server.bytes = before
    page.type('9.1', 4, 'twee ')
    await world.clock.advance(750)
    return Object.assign(scene, { whole })
  }

  it('asks again every two seconds, and goes on when the server has it', async () => {
    const scene = await behind()
    const { page, world, whole } = scene
    await scene.answer()
    for (let time = 2_000; time < 10_000; time += 2_000) {
      await world.clock.advance(1_999)
      expect(scene.isQuiet).toBe(true)
      await scene.answer(undefined, 1)
    }
    expect(world.server.refusals).toEqual(Array(5).fill('ahead'))
    expect(page.client.status).toEqual({ ...SAVED, saved: false })
    world.server.bytes = whole
    await scene.answer(undefined, 2_000)
    expect(scene.held('9.1')).toEqual(text('een twee Een tekst.'))
    // The count of ten seconds starts anew.
    world.server.bytes = whole
    page.type('9.1', 9, 'drie ')
    await world.clock.advance(5_000)
    await scene.answer()
    await scene.answer(undefined, 2_000)
    expect(page.replacements).toBe(1)
  })

  it('puts the work in the document that is there after ten seconds, and refuses none of it', async () => {
    const scene = await behind()
    const { page, world } = scene
    for (let time = 0; time <= 10_000; time += 2_000) await scene.answer(undefined, time === 0 ? 0 : 2_000)
    expect((await scene.request()).request).toBeNull()
    await scene.answer()
    await scene.refuse('update-refused', 750)
    await world.quiet()
    expect(world.server.refusals).toEqual(Array(6).fill('ahead'))
    expect(scene.held('9.1')).toEqual(text('twee Een tekst.'))
    expect(page.list).toEqual([])
    expect(page.checked).toEqual(['9.1', '9.1'])
  })
})

describe('what others change', () => {
  it('is taken in from a pull and from a change that is handed on', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    scene.other((doc) => setValue(doc, '0.1', 'hun keuze'))
    page.client.pull()
    await scene.answer()
    expect(page.store.get('0.1')).toEqual(value('hun keuze'))
    page.client.pull()
    await scene.answer()
    expect(page.client.position.seq).toBe(1)

    world.server.relayed.length = 0
    scene.other((doc) => editText(doc, '9.1', [{ from: 0, to: 0, insert: 'Nog ' }]))
    await world.relay()
    expect(page.editors.get('9.1')?.value).toBe('Nog Een tekst.')
    expect(page.client.position.seq).toBe(2)
    expect(scene.isQuiet).toBe(true)
  })

  it('leaves an answer the server dropped when its row is there again, and hands over what was sent', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    const travelling = await scene.request()
    world.arrive(travelling)
    travelling.answer = { ...travelling.answer, dropped: [ROW_TEXT] } as Reply
    await world.deliver(travelling)
    expect(page.list).toMatchObject([{ entry: { address: ROW_TEXT, mine: text('mijn uitleg') }, reason: 'gone' }])
    expect(page.editors.get(ROW_TEXT)?.value).toBe('mijn uitleg')
    page.expectInStep()
  })

  it.each([null, 'too-large', 'update-refused'] as const)(
    'takes a row away, and the answer that says so gets lost: the text goes to the list, also after "%s"',
    async (problem) => {
      const scene = await Scene.open()
      const { page, world } = scene
      page.type(ROW_TEXT, 0, 'mijn ')
      scene.other((doc) => removeInstance(doc, '2.1', 1))
      world.server.relayed.length = 0
      world.arrive(await scene.request())
      await scene.lose()
      page.type('9.1', 0, 'Nog ')
      if (problem !== null) await scene.refuse(problem, 5_000)
      await world.quiet()
      expect(page.list).toMatchObject([{ entry: { address: ROW_TEXT, mine: text('mijn uitleg') }, reason: 'gone' }])
      expect(scene.held('9.1')).toEqual(text('Nog Een tekst.'))
      expect(page.client.status).toEqual(SAVED)
      page.expectInStep()
    },
  )

  it('is asked for when a change is missing in between, and not taken in twice', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    scene.other((doc) => setValue(doc, '0.1', 'eerste'))
    scene.other((doc) => setValue(doc, '0.1', 'tweede'))
    await world.relay(1)
    expect(page.client.position.seq).toBe(0)
    await scene.answer()
    expect(page.client.position.seq).toBe(2)
    expect(page.store.get('0.1')).toEqual(value('tweede'))
    await world.relay()
    expect(page.client.position.seq).toBe(2)
    expect(scene.isQuiet).toBe(true)
  })

  it('of another lineage makes the client look, and get the new document', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    world.server.rebuild()
    scene.other((doc) => setValue(doc, '0.1', 'daarna'))
    await world.relay()
    expect(page.store.get('0.1')).toEqual(value('begin'))
    await world.quiet()
    expect(page.replacements).toBe(2)
    expect(page.store.get('0.1')).toEqual(value('daarna'))
  })

  it('during an open that is older makes the client look again', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.client.leave()
    // Nothing is taken in while the page is away.
    page.client.receive({ lineage: 'lineage 1', seq: 7, update: Uint8Array.of() })
    page.client.open()
    world.arrive(await scene.request())
    scene.other((doc) => setValue(doc, '0.1', 'intussen'))
    await world.relay()
    await scene.answer()
    expect(page.store.get('0.1')).toEqual(value('begin'))
    await scene.answer()
    expect(page.store.get('0.1')).toEqual(value('intussen'))
    expect(scene.isQuiet).toBe(true)
  })

  describe.each([...DAMAGED, ['builds on something that is nowhere', MISFIT] as const])(
    'a change that %s',
    (_name, update) => {
      const expectWhole = async (scene: Scene): Promise<void> => {
        const { page, world } = scene
        await world.quiet()
        await world.clock.advance(5_000)
        await world.quiet()
        expect(scene.held('9.1')).toEqual(text('mijn Een tekst. Meer.'))
        expect(page.editors.get('9.1')?.value).toBe('mijn Een tekst. Meer.')
        expect(Y.encodeStateVector(page.client.doc)).toEqual(Y.encodeStateVector(world.server.doc))
        expect(page.client.doc.store.pendingStructs).toBeNull()
        expect(page.client.status).toEqual(SAVED)
        expect(page.list).toEqual([])
        page.expectInStep()
      }

      it('is left out when it is handed on, and what is stored comes in', async () => {
        const scene = await Scene.open()
        const { page, world } = scene
        page.type('9.1', 0, 'mijn ')
        scene.other((doc) => editText(doc, '9.1', [{ from: 10, to: 10, insert: ' Meer.' }]))
        world.server.relayed.length = 0
        page.client.receive({ lineage: 'lineage 1', seq: 1, update })
        await expectWhole(scene)
      })

      it('is left out when it is handed on during an open', async () => {
        const scene = await Scene.open()
        const { page, world } = scene
        page.type('9.1', 0, 'mijn ')
        page.client.open()
        page.client.receive({ lineage: 'lineage 1', seq: 1, update })
        scene.other((doc) => editText(doc, '9.1', [{ from: 10, to: 10, insert: ' Meer.' }]))
        world.server.relayed.length = 0
        await expectWhole(scene)
      })

      it.each(['write', 'pull'])('does not count in the answer to a %s', async (kind) => {
        const scene = await Scene.open()
        const { page, world } = scene
        scene.other((doc) => editText(doc, '9.1', [{ from: 10, to: 10, insert: ' Meer.' }]))
        world.server.relayed.length = 0
        if (kind === 'pull') page.client.pull()
        else page.type('9.1', 0, 'mijn ')
        const travelling = await scene.request()
        if (kind === 'pull') page.type('9.1', 0, 'mijn ')
        world.arrive(travelling)
        travelling.answer = { ...travelling.answer, update } as Reply
        await world.deliver(travelling)
        await expectWhole(scene)
      })
    },
  )

  it('in an answer that cannot be taken in, and a row that went: the text goes to the list', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    scene.other((doc) => removeInstance(doc, '2.1', 1))
    world.server.relayed.length = 0
    const travelling = await scene.request()
    world.arrive(travelling)
    travelling.answer = { ...travelling.answer, update: UNPLACEABLE } as Reply
    await world.deliver(travelling)
    expect(page.client.status.failures).toBe(1)
    await scene.answer(undefined, 5_000)
    expect(page.list).toMatchObject([{ entry: { address: ROW_TEXT, mine: text('mijn uitleg') }, reason: 'gone' }])
    expect(page.client.status).toEqual(SAVED)
    page.expectInStep()
  })

  it('asks again later when a pull is answered with "busy"', async () => {
    const scene = await Scene.open()
    scene.other((doc) => setValue(doc, '0.1', 'hun keuze'))
    scene.page.client.pull()
    await scene.answer({ status: 'busy', afterMs: 1_000 })
    await scene.answer(undefined, 1_000)
    expect(scene.page.store.get('0.1')).toEqual(value('hun keuze'))
  })

  it('takes the row away in which someone types, and the text goes to the list', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    scene.other((doc) => removeInstance(doc, '2.1', 1))
    await world.relay()
    expect(page.list).toMatchObject([{ entry: { address: ROW_TEXT, mine: text('mijn uitleg') }, reason: 'gone' }])
    await world.quiet()
    expect(rowContent(world.server.doc, ROW)).toBeNull()
    expect(page.client.status).toEqual(SAVED)
  })
})

describe('what waited for a long time', () => {
  /** A page without a connection that changes something, while someone else does so too. */
  const blind = async (mine: (doc: Y.Doc) => void, theirs: (doc: Y.Doc) => void): Promise<Scene> => {
    const scene = await Scene.open()
    mine(scene.page.client.doc)
    await scene.lose()
    await scene.lose(5_000)
    scene.other(theirs)
    await scene.world.clock.advance(15_000)
    return scene
  }

  it('is sent after a look when nobody changed the same', async () => {
    const scene = await blind(
      (doc) => setValue(doc, '0.1', 'mijn keuze'),
      (doc) => setValue(doc, '0.2', 'iets anders'),
    )
    expect((await scene.request()).request?.update).toBeUndefined()
    await scene.answer()
    expect((await scene.request()).request?.update).toBeDefined()
    await scene.world.quiet()
    expect(scene.page.list).toEqual([])
    expect(scene.held('0.1')).toEqual(value('mijn keuze'))
  })

  it('gives way to what someone else chose, and goes to the list with what is stored', async () => {
    const scene = await blind(
      (doc) => setValue(doc, '0.1', 'mijn keuze'),
      (doc) => setValue(doc, '0.1', 'hun keuze'),
    )
    const { page, world } = scene
    await scene.answer()
    expect(page.list).toEqual([])
    expect(page.client.status.saved).toBe(false)
    await scene.answer()
    const entry = { kind: 'answer', address: '0.1', base: value('begin'), mine: value('mijn keuze') }
    expect(page.list).toEqual([
      { id: expect.any(Number), entry: expect.objectContaining(entry), reason: 'changed', stored: value('hun keuze') },
    ])
    expect(page.store.get('0.1')).toEqual(value('hun keuze'))
    await world.quiet()
    expect(scene.held('0.1')).toEqual(value('hun keuze'))
    expect(page.client.status).toEqual(SAVED)
    expect(page.list).toHaveLength(1)
    page.expectInStep()
  })

  it('gives way by time alone, at the moment it would have been sent', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    setValue(page.client.doc, '0.1', 'mijn keuze')
    for (const last of page.end()) await world.lose(last)
    await world.clock.advance(5_000)
    const next = world.visit('sam', [], page.storage)
    scene.page = next
    await scene.answer()
    await scene.answer({ status: 'busy', afterMs: 6_000 })
    scene.other((doc) => setValue(doc, '0.1', 'hun keuze'))
    await world.relay()
    await world.clock.advance(5_999)
    expect(next.list).toEqual([])
    await scene.answer(undefined, 1)
    expect(next.list).toMatchObject([{ entry: { mine: value('mijn keuze') }, stored: value('hun keuze') }])
    await world.quiet()
    expect(world.server.values.map(({ to }) => to)).toEqual(['hun keuze'])
    expect(next.list).toHaveLength(1)
  })

  it('goes to the list too when the document shows what someone else chose already', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const other = new Y.Doc()
    other.clientID = 900_000
    Y.applyUpdate(other, world.server.bytes)
    setValue(page.client.doc, '0.1', 'mijn keuze')
    await scene.answer({ status: 'busy', afterMs: 12_000 })
    setValue(other, '0.1', 'hun keuze')
    scene.other((doc) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other)))
    await world.relay()
    expect(page.store.get('0.1')).toEqual(value('hun keuze'))
    await world.quiet()
    expect(page.list).toMatchObject([{ entry: { mine: value('mijn keuze') }, stored: value('hun keuze') }])
    expect(world.server.values.map(({ to }) => to)).toEqual(['hun keuze'])
  })

  it.each(['in the same page', 'in the next page', 'in the next page, after a refusal'])(
    'does not give way to an earlier choice of the same person whose answer got lost, %s',
    async (where) => {
      const scene = await Scene.open()
      const { page, world } = scene
      setValue(page.client.doc, '0.1', 'eerst')
      world.arrive(await scene.request())
      await scene.lose()
      setValue(page.client.doc, '0.1', 'daarna')
      if (where === 'in the next page, after a refusal') await scene.refuse('update-refused', 5_000)
      await world.clock.advance(4_000)
      if (where !== 'in the same page') {
        for (const last of page.end()) await world.lose(last)
        await world.clock.advance(11_000)
        scene.page = world.visit('sam', [], page.storage)
      }
      await world.clock.advance(11_000)
      await world.quiet()
      expect(scene.held('0.1')).toEqual(value('daarna'))
      expect(scene.page.list).toEqual([])
    },
  )

  it('gives way when someone else removed the earlier choice', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    setValue(page.client.doc, '0.1', 'eerst')
    world.arrive(await scene.request())
    await scene.lose()
    setValue(page.client.doc, '0.1', 'daarna')
    scene.other((doc) => removeAnswer(doc, '0.1'))
    await world.clock.advance(4_000)
    await scene.answer({ status: 'busy', afterMs: 12_000 }, 1_000)
    await world.quiet()
    expect(scene.held('0.1')).toBeNull()
    expect(page.list).toMatchObject([{ entry: { mine: value('daarna') } }])
  })

  it('leaves a text as exact as it was typed when a choice next to it gives way', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const colleague = await world.page('noor', ['9.1'])
    for (const other of [page, colleague]) {
      setValue(other.client.doc, '0.1', `keuze van ${other.user}`)
      other.type('9.1', 1, other.user)
      other.type('9.1', 7, '-')
    }
    await world.clock.advance(0)
    for (const travelling of world.requests) {
      travelling.answer = { status: 'busy', afterMs: 12_000 }
      await world.deliver(travelling)
    }
    scene.other((doc) => setValue(doc, '0.1', 'hun keuze'))
    await world.quiet()
    // Compared as words each of them would have put a whole "Een" there.
    expect(world.server.text('9.1')).toBe('Esamnooren- -tekst.')
    expect([page.list, colleague.list]).toMatchObject([[{ reason: 'changed' }], [{ reason: 'changed' }]])
  })

  it('goes out as it is when it is a row that was added or a finished task', async () => {
    const scene = await blind(
      (doc) => {
        addInstance(doc, '2.1', 0)
        setCompleted(doc, '2', true)
      },
      (doc) => setText(doc, '9.1', 'iets anders'),
    )
    await scene.world.quiet()
    expect(scene.page.list).toEqual([])
    expect(rowContent(scene.world.server.doc, '2.1[0]')).toEqual({})
    expect(rootsOf(scene.world.server.doc).completed.get('2')).toBe(true)
  })

  it('has nothing to give way when the person chose again over what someone else made of it', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    setValue(page.client.doc, '0.1', 'mijn keuze')
    await scene.answer({ status: 'busy', afterMs: 12_000 })
    const other = new Y.Doc()
    other.clientID = 900_000
    Y.applyUpdate(other, world.server.bytes)
    setValue(other, '0.1', 'hun keuze')
    scene.other((doc) => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other)))
    await world.relay()
    expect(page.store.get('0.1')).toEqual(value('hun keuze'))
    await world.clock.advance(9_000)
    setValue(page.client.doc, '0.1', 'nog een keuze')
    await world.quiet()
    expect(scene.held('0.1')).toEqual(value('nog een keuze'))
    expect(page.list).toEqual([])
  })

  it('leaves a removed row there in which someone typed', async () => {
    const scene = await blind(
      (doc) => removeInstance(doc, '2.1', 1),
      (doc) => setText(doc, ROW_TEXT, 'uitleg van hen'),
    )
    const { page, world } = scene
    const stored = { '2.1[1]/2.1.1': value('naam'), [ROW_TEXT]: text('uitleg van hen') }
    await world.quiet()
    expect(page.list).toMatchObject([{ entry: { kind: 'row', address: ROW, mine: false }, reason: 'changed', stored }])
    expect(rowContent(world.server.doc, ROW)).toEqual(stored)
    expect(rowContent(page.client.doc, ROW)).toEqual(stored)
    expect(page.client.status).toEqual(SAVED)
    page.expectInStep()
  })

  it.each(['in the same page', 'in the next page', 'after a refusal'])(
    'gives back what was filled in there and not stored when that row stays: %s',
    async (how) => {
      const scene = await Scene.open()
      const { world } = scene
      let { page } = scene
      page.type(ROW_TEXT, 0, 'mijn ')
      setValue(page.client.doc, '2.1[1]/2.1.2', 'mijn keuze')
      await world.clock.advance(0)
      removeInstance(page.client.doc, '2.1', 1)
      scene.other((doc) => setValue(doc, '2.1[1]/2.1.1', 'hun naam'))
      if (how === 'after a refusal') await scene.refuse('update-refused')
      else await scene.lose()
      if (how === 'in the next page') {
        for (const last of page.end()) await world.lose(last)
        await world.clock.advance(11_000)
        page = await world.page('sam', ['9.1', ROW_TEXT], page.storage)
      }
      if (how === 'in the same page') await scene.lose(5_000)
      await world.clock.advance(11_000)
      await world.quiet()
      expect(page.list).toMatchObject([
        { entry: { kind: 'row', address: ROW, mine: false }, reason: 'changed' },
        { entry: { address: ROW_TEXT, base: text('uitleg'), mine: text('mijn uitleg') }, stored: text('uitleg') },
        { entry: { address: '2.1[1]/2.1.2', base: null, mine: value('mijn keuze') }, reason: 'changed', stored: null },
      ])
      expect(page.list[0]?.entry).not.toHaveProperty('lost')
      expect(scene.held('2.1[1]/2.1.1')).toEqual(value('hun naam'))
      expect(page.client.status).toEqual(SAVED)
    },
  )

  it('still knows what went with a removed row after the document was built anew', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    removeInstance(page.client.doc, '2.1', 1)
    world.server.rebuild()
    await scene.answer()
    await scene.answer()
    scene.other((doc) => setValue(doc, '2.1[1]/2.1.1', 'hun naam'))
    await scene.lose(1_000)
    await scene.lose(5_000)
    await world.clock.advance(11_000)
    await world.quiet()
    expect(page.list).toMatchObject([{ entry: { kind: 'row' } }, { entry: { mine: text('mijn uitleg') } }])
  })

  it('does not name what turns out to be stored of a removed row', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    const travelling = await scene.request()
    removeInstance(page.client.doc, '2.1', 1)
    await world.deliver(travelling)
    scene.other((doc) => setValue(doc, '2.1[1]/2.1.1', 'hun naam'))
    await world.clock.advance(11_000)
    await scene.lose()
    await world.quiet()
    expect(page.list).toMatchObject([{ entry: { kind: 'row', address: ROW }, reason: 'changed' }])
  })

  it('names what was typed in a removed row after the request that stored a part of it', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    const travelling = await scene.request()
    page.type(ROW_TEXT, 0, 'Ook ')
    removeInstance(page.client.doc, '2.1', 1)
    await world.deliver(travelling)
    scene.other((doc) => setValue(doc, '2.1[1]/2.1.1', 'hun naam'))
    await world.clock.advance(11_000)
    await scene.lose()
    await world.quiet()
    expect(page.list).toMatchObject([
      { entry: { kind: 'row', address: ROW }, reason: 'changed' },
      { entry: { address: ROW_TEXT, mine: text('Ook mijn uitleg') } },
    ])
  })

  describe('and what was in a removed row turns out to be stored', () => {
    /** Sam types in a row and removes it. The server has the text, and nobody hears its answer. */
    const removed = async (more = ''): Promise<Scene> => {
      const scene = await Scene.open()
      const { page, world } = scene
      page.type(ROW_TEXT, 0, 'mijn ')
      const travelling = await scene.request()
      world.arrive(travelling)
      if (more !== '') page.type(ROW_TEXT, 0, more)
      removeInstance(page.client.doc, '2.1', 1)
      await world.clock.advance(9_000)
      await world.lose(travelling)
      scene.other((doc) => editText(doc, ROW_TEXT, [{ from: 0, to: 0, insert: 'hun ' }]))
      return scene
    }

    it('says nothing of that text', async () => {
      const { page, world } = await removed()
      await world.clock.advance(12_000)
      await world.quiet()
      expect(world.server.text(ROW_TEXT)).toBe('hun mijn uitleg')
      expect(page.list).toMatchObject([{ entry: { kind: 'row', address: ROW }, reason: 'changed' }])
      expect(page.checked).toEqual([])
    })

    it('says nothing of it either when another page finds out', async () => {
      const { page, world } = await removed()
      page.client.keep()
      page.kill()
      await world.clock.advance(12_000)
      const next = await world.page('sam', [ROW_TEXT], page.storage)
      expect(next.list).toMatchObject([{ entry: { kind: 'row', address: ROW }, reason: 'changed' }])
      expect(next.checked).toEqual([])
    })

    it('asks for a look when a part of it was not', async () => {
      const { page, world } = await removed('Ook ')
      await world.clock.advance(12_000)
      await world.quiet()
      expect(page.list).toMatchObject([{ entry: { kind: 'row' } }, { entry: { mine: text('Ook mijn uitleg') } }])
      expect(page.checked).toEqual([ROW_TEXT])
    })

    it('asks for a look when the document was built anew, because nobody can tell', async () => {
      const { page, world } = await removed()
      world.server.rebuild()
      await world.quiet()
      expect(page.list).toMatchObject([{ entry: { kind: 'row' } }, { entry: { mine: text('mijn uitleg') } }])
      expect(page.checked).toEqual([ROW_TEXT])
    })
  })

  it('removes the row after all when only this person changed it', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    removeAnswer(page.client.doc, '2.1[1]/2.1.1')
    const travelling = await scene.request()
    removeInstance(page.client.doc, '2.1', 1)
    await world.clock.advance(11_000)
    await world.deliver(travelling)
    await world.quiet()
    expect(page.list).toEqual([])
    expect(rowContent(world.server.doc, ROW)).toBeNull()
  })

  it('does not go along with the last request of a page', async () => {
    const scene = await blind(
      (doc) => setValue(doc, '0.1', 'mijn keuze'),
      (doc) => setValue(doc, '0.1', 'hun keuze'),
    )
    expect(scene.page.end()).toEqual([])
    expect(readKept(scene.page.storage.text, Infinity).works).toHaveLength(1)
  })
})

describe('work that is put back over what someone else changed', () => {
  it.each([
    [
      'a value',
      (doc: Y.Doc): unknown => setValue(doc, '0.1', 'mijn keuze'),
      (doc: Y.Doc): unknown => setValue(doc, '0.1', 'hun keuze'),
    ],
    [
      'a removed row',
      (doc: Y.Doc): unknown => removeInstance(doc, '2.1', 1),
      (doc: Y.Doc): unknown => setText(doc, ROW_TEXT, 'uitleg van hen'),
    ],
  ])('leaves theirs, and gives the host %s', async (_name, mine, theirs) => {
    const scene = await Scene.open()
    const { page, world } = scene
    mine(page.client.doc)
    scene.other(theirs)
    world.server.rebuild()
    const before = world.server.bytes
    await world.quiet()
    expect(page.list).toMatchObject([{ reason: 'changed' }])
    expect(page.list[0]?.stored).toEqual(standingAt(world.server.doc, page.list[0]?.entry as KeptEntry))
    expect(world.server.bytes).toEqual(before)
    expect(page.client.status).toEqual(SAVED)
    expect(readKept(page.storage.text, Infinity)).toEqual({ works: [], unplaced: page.list })
    page.expectInStep()
  })
})

describe('the list of what has no place', () => {
  /** A page that typed in a row that someone else took away. */
  const withItem = async (storage = new TabStorage(), typed = 'mijn '): Promise<Scene> => {
    const scene = await Scene.open(['9.1', ROW_TEXT], storage)
    const { page, world } = scene
    page.type(ROW_TEXT, 0, typed)
    scene.other((doc) => removeInstance(doc, '2.1', 1))
    await world.relay()
    await world.quiet()
    expect(page.list).toMatchObject([{ entry: { address: ROW_TEXT, mine: text(`${typed}uitleg`) }, reason: 'gone' }])
    return scene
  }
  const listIn = (storage: TabStorage): unknown => readKept(storage.text, Infinity).unplaced

  it('is there for the next page before it has the document, until the person is done with it', async () => {
    const { page, world } = await withItem()
    expect(page.client.status).toEqual(SAVED)
    page.end()
    const next = world.visit('sam', [], page.storage)
    expect(next.list).toEqual(page.list)
    expect(next.client.status).toEqual(SAVED)
    // Nor does it take an answer of the server.
    next.client.dismiss(next.list[0]?.id as number)
    expect(next.list).toEqual([])
    expect(page.storage.text).toBeNull()
    expect((await world.page('sam', [], page.storage)).list).toEqual([])
  })

  it('tells the host the whole of it at every change, and nothing when nothing changed', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const told: number[] = []
    const list = page.unplaced.bind(page)
    page.unplaced = (items) => {
      told.push(items.length)
      list(items)
    }
    page.type('9.1', 0, 'Nog ')
    page.type(ROW_TEXT, 0, 'mijn ')
    await scene.refuse('forbidden')
    await world.quiet()
    setValue(page.client.doc, '0.1', 'mijn keuze')
    await scene.refuse('forbidden', 750)
    await world.quiet()
    expect(page.list.map(({ entry }) => entry.address)).toEqual(['9.1', ROW_TEXT, '0.1'])
    const [first, second, third] = page.list as [Unplaced, Unplaced, Unplaced]
    page.client.dismiss(second.id)
    page.client.dismiss(second.id)
    page.client.dismiss(-1)
    expect(page.list).toEqual([first, third])
    expect(told).toEqual([2, 3, 2])
    expect(listIn(page.storage)).toEqual(page.list)
  })

  it('goes in the storage in the same write as the work leaves it', async () => {
    const storage = new TabStorage()
    const written: string[] = []
    const write = storage.write.bind(storage)
    storage.write = (text) => {
      written.push(text)
      write(text)
    }
    const scene = await Scene.open(['9.1', ROW_TEXT], storage)
    const { page, world } = scene
    page.type(ROW_TEXT, 0, 'mijn ')
    page.client.keep()
    await scene.refuse('update-refused')
    await scene.answer()
    await scene.refuse('update-refused', 750)
    await world.quiet()
    expect(page.list).toHaveLength(1)
    for (const text of written) expect(text).toContain('mijn uitleg')
    expect(readKept(storage.text, Infinity)).toEqual({ works: [], unplaced: page.list })
  })

  it('stays when the ordinary save takes over what is not stored', async () => {
    const { page } = await withItem()
    page.type('9.1', 0, 'Nog ')
    page.client.keep()
    page.client.discard()
    expect(page.client.status).toEqual(SAVED)
    expect(readKept(page.storage.text, Infinity)).toEqual({ works: [], unplaced: page.list })
  })

  it('is what is left in the storage when a change that is handed on says that the work is stored', async () => {
    const scene = await withItem()
    const { page, world } = scene
    page.type('9.1', 0, 'Nog ')
    page.client.keep()
    const travelling = await scene.request()
    world.arrive(travelling)
    const { bytes, seq } = world.server
    page.client.receive({ lineage: 'lineage 1', seq, update: bytes })
    expect(page.client.status.saved).toBe(true)
    await world.clock.advance(2_000)
    expect(readKept(page.storage.text, Infinity)).toEqual({ works: [], unplaced: page.list })
  })

  it('stays in one tab when someone is done with it in a copy of that tab', async () => {
    const { page, world } = await withItem()
    const copy = await world.page('sam', [], new TabStorage(page.storage.text))
    expect(copy.list).toEqual(page.list)
    copy.client.dismiss(copy.list[0]?.id as number)
    expect(copy.list).toEqual([])
    expect(page.list).toHaveLength(1)
    expect(listIn(page.storage)).toEqual(page.list)
  })

  it('is one list again when a page comes back after another one', async () => {
    const scene = await withItem()
    const { page, world } = scene
    const [first] = page.list as [Unplaced]
    page.end()
    const next = await world.page('sam', ['9.1'], page.storage)
    next.type('9.1', 0, 'Nog ')
    await world.clock.advance(0)
    const travelling = world.of(next) as Travelling
    travelling.answer = { status: 'refused', problem: 'forbidden' }
    await world.deliver(travelling)
    next.client.dismiss(first.id)
    const [second] = next.list as [Unplaced]
    next.end()
    page.isAlive = true
    page.client.open()
    expect(page.list).toEqual([first, second])
    await world.quiet()
    expect(listIn(page.storage)).toEqual([first, second])
  })

  it('loses nothing to a host that throws, which hears of it again after the next open', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const list = page.unplaced.bind(page)
    page.unplaced = () => {
      throw new Error('vol')
    }
    page.type('9.1', 0, 'Nog ')
    await scene.refuse('forbidden')
    await expect(world.clock.advance(0)).rejects.toThrow('vol')
    expect(page.client.status).toEqual(SAVED)
    expect(listIn(page.storage)).toMatchObject([{ entry: { mine: text('Nog Een tekst.') } }])
    page.unplaced = list
    page.client.open()
    expect(page.list).toMatchObject([{ entry: { mine: text('Nog Een tekst.') } }])
  })

  it('goes on in memory when the storage has no room for it, and the client says so', async () => {
    const { page, world } = await withItem(new TabStorage(null, 10))
    expect(page.client.status).toEqual({ ...SAVED, kept: false })
    expect(page.storage.text).toBeNull()
    page.storage.room = Infinity
    // Not all the time, because the list can be large.
    await world.clock.advance(60_000)
    expect(page.storage.text).toBeNull()
    page.client.keep()
    expect(page.client.status).toEqual(SAVED)
    expect(listIn(page.storage)).toEqual(page.list)
  })

  it('names what was too large to keep to the next page, and the client says so before', async () => {
    const { page, world } = await withItem(new TabStorage(null, 50_000), 'x'.repeat(100_001))
    expect(page.client.status).toEqual({ ...SAVED, kept: false })
    page.end()
    const next = await world.page('sam', [], page.storage)
    expect(next.list).toMatchObject([{ id: page.list[0]?.id, entry: { kind: 'left' }, reason: 'not-kept' }])
  })

  it('fits again once the large answer next to it is stored', async () => {
    const scene = await withItem(new TabStorage(null, 50_000))
    const { page, world } = scene
    page.type('9.1', 0, 'x'.repeat(100_001))
    page.client.keep()
    expect(page.client.status.kept).toBe(false)
    world.arrive(await scene.request())
    const { bytes, seq } = world.server
    page.client.receive({ lineage: 'lineage 1', seq, update: bytes })
    await world.clock.advance(2_000)
    expect(page.client.status).toEqual(SAVED)
    expect(readKept(page.storage.text, Infinity)).toEqual({ works: [], unplaced: page.list })
  })

  describe('what the host sets aside', () => {
    it('is on it over a reload, until the person is done with it', async () => {
      const { page, world } = await Scene.open()
      page.client.setAside({ address: '0.1', reason: 'changed', mine: value('mijn keuze') })
      expect(page.list).toEqual([
        {
          id: expect.any(Number),
          entry: { kind: 'answer', address: '0.1', since: world.clock.time, mine: value('mijn keuze') },
          reason: 'changed',
          stored: value('begin'),
        },
      ])
      expect(page.client.status).toEqual(SAVED)
      page.kill()
      const next = await world.page('sam', [], page.storage)
      expect(next.list).toEqual(page.list)
      next.client.dismiss(next.list[0]?.id as number)
      expect((await world.page('sam', [], page.storage)).list).toEqual([])
    })

    it('can be what this tab typed in a text, which then leaves the document', async () => {
      const scene = await Scene.open()
      const { page, world } = scene
      page.type('9.1', 0, 'Mijn ')
      page.client.keep()
      page.kill()
      const next = await world.page('sam', ['9.1'], page.storage)
      await world.quiet()
      scene.other((doc) => editText(doc, '9.1', [{ from: 5, to: 5, insert: 'haar ' }]))
      while (world.server.relayed.length > 0) await world.relay()
      next.type('9.1', 'Mijn haar Een tekst.'.length, ' Slot.')
      const origins: unknown[] = []
      next.client.doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin))
      next.client.setAside({ address: '9.1', reason: 'hidden', by: '0.1' }, 'form')
      expect(origins).toEqual(['form'])
      expect(next.editors.get('9.1')?.value).toBe('haar Een tekst.')
      expect(next.list).toMatchObject([
        {
          entry: { address: '9.1', mine: text('Mijn  Slot.') },
          reason: 'hidden',
          by: '0.1',
          stored: text('haar Een tekst.'),
        },
      ])
      expect(listIn(next.storage)).toEqual(next.list)
      next.client.setAside({ address: '9.1', reason: 'hidden', by: '0.1' })
      expect(next.list).toHaveLength(1)
      await world.clock.advance(750)
      await world.quiet()
      expect(scene.held('9.1')).toEqual(text('haar Een tekst.'))
    })

    it('leaves no answer when nobody else wrote in the text', async () => {
      const scene = await Scene.open(['9.2'])
      const { page, world } = scene
      page.type('9.2', 0, 'Alles van mij.')
      await world.quiet()
      page.client.setAside({ address: '9.2', reason: 'hidden', by: '0.1' })
      expect(page.list).toMatchObject([{ entry: { mine: text('Alles van mij.') }, stored: null }])
      await world.clock.advance(750)
      await world.quiet()
      expect(scene.held('9.2')).toBeNull()
    })

    it('can go there at the moment the answer that hides it comes in', async () => {
      const scene = await Scene.open()
      const { page, world } = scene
      page.type('9.1', 0, 'Mijn ')
      const changed = page.changed.bind(page)
      page.changed = (changes) => {
        changed(changes)
        if (changes.answers.has('0.1')) page.client.setAside({ address: '9.1', reason: 'hidden', by: '0.1' })
      }
      scene.other((doc) => setValue(doc, '0.1', 'nee'))
      await world.relay()
      expect(page.editors.get('9.1')?.value).toBe('Een tekst.')
      expect(page.list).toMatchObject([{ entry: { mine: text('Mijn ') }, stored: text('Een tekst.') }])
      await world.quiet()
      expect(page.client.status).toEqual(SAVED)
      expect(scene.held('9.1')).toEqual(text('Een tekst.'))
      expect(listIn(page.storage)).toEqual(page.list)
    })

    it('needs a look when the document is built anew before the text left it', async () => {
      const scene = await Scene.open()
      const { page, world } = scene
      page.type('9.1', 'Een tekst.'.length, ' Van mij.')
      world.arrive(await scene.request())
      await scene.lose()
      page.client.setAside({ address: '9.1', reason: 'hidden', by: '0.1' })
      world.server.rebuild()
      await world.quiet()
      expect(scene.held('9.1')).toEqual(text('Een tekst. Van mij.'))
      expect(page.list).toMatchObject([{ entry: { mine: text(' Van mij.') } }])
      expect(page.checked).toEqual(['9.1'])
    })

    describe('after the document was built anew', () => {
      const rebuilt = async (
        from: string,
        theirs: (doc: Y.Doc) => void,
        mine: string,
        isSent = true,
      ): Promise<Scene> => {
        const scene = new Scene()
        scene.other((doc) => setText(doc, '9.2', from))
        scene.page = await scene.world.page('sam', ['9.2'])
        const { page, world } = scene
        page.type('9.2', 0, mine, from.length)
        scene.other(theirs)
        world.server.rebuild()
        await scene.answer()
        await scene.answer()
        if (isSent) await world.quiet()
        return scene
      }

      it('is only what this person added', async () => {
        const at = 'Klaar'.length
        const scene = await rebuilt(
          'Klaar',
          (doc) => editText(doc, '9.2', [{ from: at, to: at, insert: ' en af.' }]),
          'Klaar Nog meer.',
        )
        const { page, world } = scene
        expect(world.server.text('9.2')).toContain('Nog meer.')
        page.client.setAside({ address: '9.2', reason: 'hidden' })
        await world.quiet()
        expect(scene.held('9.2')).toEqual(text('Klaar en af.'))
        expect(page.list).toMatchObject([{ entry: { mine: text(' Nog meer.') } }])
      })

      it.each([
        ['in the same page', 'none'],
        ['once the page fetched the document again', 'same'],
        ['on the next page', 'next'],
      ])('leaves the text there when words of others were written again with it, %s', async (_name, visit) => {
        const at = 'Klaar'.length
        const scene = await rebuilt(
          'Klaar',
          (doc) => editText(doc, '9.2', [{ from: at, to: at, insert: ' en af' }]),
          'OnKlaar nu',
          visit === 'none',
        )
        const { world } = scene
        let { page } = scene
        if (visit === 'same') {
          page.client.open()
          await world.quiet()
        }
        if (visit === 'next') {
          page.client.keep()
          page.kill()
          page = await world.page('sam', ['9.2'], page.storage)
        }
        const before = world.server.text('9.2')
        expect(before).toContain(' en af')
        page.client.setAside({ address: '9.2', reason: 'hidden' })
        await world.quiet()
        expect(page.list).toEqual([])
        expect(scene.held('9.2')).toEqual(text(before))
        // What is typed from here on is this person's own.
        page.type('9.2', before.length, ' Slot.')
        page.client.setAside({ address: '9.2', reason: 'hidden' })
        expect(page.list).toMatchObject([{ entry: { mine: text(' Slot.') } }])
      })
    })

    it('is still new text in another answer after a second rebuild', async () => {
      const scene = await Scene.open(['9.1', '9.2'])
      const { page, world } = scene
      page.type('9.1', 0, 'On', 'Een'.length)
      scene.other((doc) => editText(doc, '9.1', [{ from: 3, to: 3, insert: 'maal' }]))
      world.server.rebuild()
      await world.quiet()
      const before = world.server.text('9.1')
      page.type('9.1', 0, 'x')
      page.type('9.2', 0, 'Een nieuwe alinea.')
      world.server.rebuild()
      await world.quiet()
      page.client.setAside({ address: '9.2', reason: 'hidden' })
      page.client.setAside({ address: '9.1', reason: 'hidden' })
      await world.quiet()
      expect(page.list).toMatchObject([{ entry: { address: '9.2', mine: text('Een nieuwe alinea.') } }])
      expect(scene.held('9.2')).toBeNull()
      expect(scene.held('9.1')).toEqual(text(`x${before}`))
    })

    it('needs a look when the server refuses twice to take the text out', async () => {
      const scene = await Scene.open()
      const { page, world } = scene
      page.type('9.1', 'Een tekst.'.length, ' Van mij.')
      await world.quiet()
      page.client.setAside({ address: '9.1', reason: 'hidden', by: '0.1' })
      await scene.refuse('update-refused', 2_000)
      await scene.answer()
      page.checked = []
      await scene.refuse('update-refused', 2_000)
      await world.quiet()
      expect(scene.held('9.1')).toEqual(text('Een tekst. Van mij.'))
      expect(page.list[0]).toMatchObject({ entry: { mine: text(' Van mij.') }, reason: 'hidden' })
      expect(page.checked).toEqual(['9.1'])
    })

    it('is nothing when it holds nothing', async () => {
      const { page } = await Scene.open()
      page.client.setAside({ address: '9.1', reason: 'hidden' })
      page.client.setAside({ address: '0.1', reason: 'changed', mine: text('') })
      expect(page.list).toEqual([])
      expect(page.client.status).toEqual(SAVED)
    })
  })

  it('gives every item an id of its own', async () => {
    const world = new World(start)
    const list: Unplaced[][] = []
    const ids = [70_000, 5, 5, 6]
    const ignore = (): void => {}
    const client = new DocumentClient({
      transport: {
        open: () => Promise.resolve(world.server.open()),
        exchange: () => Promise.resolve({ status: 'refused', problem: 'forbidden' }),
      },
      storage: new TabStorage(),
      clock: world.clock,
      randomId: () => ids.shift() ?? 80_000,
      host: {
        changed: ignore,
        replaced: ignore,
        statusChanged: ignore,
        check: ignore,
        unplaced: (items) => list.push(items),
      },
    })
    client.open()
    await world.clock.advance(0)
    client.doc.transact(() => {
      setValue(client.doc, '0.1', 'een')
      setValue(client.doc, '0.2', 'twee')
    })
    await world.clock.advance(0)
    expect(list).toMatchObject([[{ id: 5 }, { id: 6 }]])
  })
})

describe('the storage', () => {
  it('holds work that is unsent for two seconds, and nothing once it is stored', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    await world.clock.advance(1_999)
    expect(page.storage.text).toBeNull()
    await world.clock.advance(1)
    expect(readKept(page.storage.text, Infinity).works).toMatchObject([
      { lineage: 'lineage 1', entries: [{ address: '9.1', mine: text('aEen tekst.') }] },
    ])
    await scene.answer()
    expect(page.storage.text).toBeNull()
  })

  it('says so when it is full, and tries again at a next change', async () => {
    const scene = await Scene.open(undefined, new TabStorage(null, 10))
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    await world.clock.advance(2_000)
    expect(page.client.status.kept).toBe(false)
    page.storage.room = Infinity
    await world.clock.advance(2_000)
    page.type('9.1', 0, 'b')
    expect(page.client.status.kept).toBe(true)
    expect(page.storage.text).not.toBeNull()
  })

  it('says so when it has room for the address of a large answer only', async () => {
    const { page, world } = await Scene.open(undefined, new TabStorage(null, 50_000))
    page.type('9.1', 0, 'x'.repeat(100_001))
    await world.clock.advance(2_000)
    expect(page.client.status).toMatchObject({ saved: false, kept: false })
    // The machine goes off.
    const next = await world.page('sam', [], new TabStorage(page.storage.text))
    expect(next.list).toMatchObject([{ entry: { kind: 'left', address: '9.1' }, reason: 'not-kept' }])
    // The request of the first page did arrive.
    expect(page.client.status).toEqual(SAVED)
  })

  it('that is blocked keeps nobody from typing, and the client says that nothing is kept', async () => {
    const storage = new TabStorage('van een vorige pagina')
    storage.isBlocked = true
    const scene = await Scene.open(undefined, storage)
    const { page, world } = scene
    expect(page.client.status).toEqual({ ...SAVED, kept: false })
    page.type('9.1', 0, 'a')
    page.client.keep()
    await world.quiet()
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
    expect(page.client.status).toEqual({ ...SAVED, kept: false })
    storage.isBlocked = false
    storage.text = null
    page.client.open()
    await world.quiet()
    expect(page.client.status).toEqual(SAVED)
  })

  it('that cannot be cleared is cleared at a next step', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    await world.clock.advance(2_000)
    page.storage.isBlocked = true
    await scene.answer()
    expect(page.client.status).toEqual({ ...SAVED, kept: false })
    expect(page.storage.text).not.toBeNull()
    page.storage.isBlocked = false
    page.client.pull()
    expect(page.client.status).toEqual(SAVED)
    expect(page.storage.text).toBeNull()
  })

  it('takes what is unsent at once when the page goes out of sight, without a request', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.client.keep()
    expect(page.storage.text).toBeNull()
    page.type('9.1', 0, 'a')
    page.client.keep()
    expect(readKept(page.storage.text, Infinity).works).toMatchObject([{ entries: [{ address: '9.1' }] }])
    expect(world.requests).toEqual([])
    await world.quiet()
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
    expect(page.storage.text).toBeNull()
  })

  describe('of a client that left', () => {
    const uses: [string, (page: Page) => void][] = [
      ['goes out of sight', ({ client }) => client.keep()],
      ['goes away again', ({ client }) => client.leave()],
      ['types on', (page) => page.type('9.1', 0, 'b')],
      ['is done with something on the list', ({ client, list }) => client.dismiss(list[0]?.id as number)],
      ['forgets what is unsent', ({ client }) => client.discard()],
    ]
    const setUp = async (): Promise<Scene> => {
      const scene = await Scene.open()
      const { page } = scene
      page.type('9.1', 0, 'a')
      await scene.refuse('forbidden')
      page.client.open()
      await scene.answer()
      page.type('9.1', 0, 'a')
      page.end()
      expect(readKept(page.storage.text, Infinity)).toMatchObject({ works: [{}], unplaced: [{}] })
      return scene
    }

    it.each(uses)('stays empty when the host cleared it and the page %s', async (_what, use) => {
      const { page, world } = await setUp()
      page.storage.text = null
      use(page)
      await world.clock.advance(60_000)
      expect(page.storage.text).toBeNull()
    })

    it.each(uses)('holds what the next page put there when the page %s', async (_what, use) => {
      const { page, world } = await setUp()
      const next = await world.page('sam', ['9.1'], page.storage)
      next.type('9.1', 0, 'van de volgende ')
      next.client.keep()
      const { text } = page.storage
      use(page)
      page.client.keep()
      expect(page.storage.text).toBe(text)
    })

    it('is in use again after the next open, with what was typed in between', async () => {
      const { page, world } = await setUp()
      page.type('9.1', 0, 'b')
      page.isAlive = true
      page.client.open()
      page.client.keep()
      expect(readKept(page.storage.text, Infinity).works).toMatchObject([
        { entries: [{ address: '9.1', mine: text('baEen tekst.') }] },
      ])
      await world.quiet()
      expect(world.server.text('9.1')).toBe('baEen tekst.')
    })
  })

  it('gives its work to the next page, once', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    const [last] = page.end()
    const next = await world.page('sam', ['9.1'], page.storage)
    expect(next.editors.get('9.1')?.value).toBe('aEen tekst.')
    world.arrive(last as Travelling)
    await world.quiet()
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
    expect(page.storage.text).toBeNull()

    // The first page comes back. The next one did its work.
    page.isAlive = true
    page.client.open()
    await world.quiet()
    expect(page.editors.get('9.1')?.value).toBe('aEen tekst.')
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
  })

  it('is read again when a page comes back whose own work was all stored', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    await world.quiet()
    page.end()
    const next = await world.page('sam', ['9.1'], page.storage)
    next.type('9.1', 0, 'b')
    for (const last of next.end()) await world.lose(last)
    page.isAlive = true
    page.client.open()
    expect(page.client.status.saved).toBe(false)
    await world.quiet()
    expect(scene.held('9.1')).toEqual(text('baEen tekst.'))
    expect(page.storage.text).toBeNull()
  })

  it('leaves a removal alone that comes after work the server has already', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'abc')
    for (const last of page.end()) world.arrive(last)
    scene.page = world.visit('sam', ['9.1'], page.storage)
    await scene.answer()
    scene.other((doc) => setValue(doc, '0.1', 'noor'))
    scene.page.client.pull()
    const pull = await scene.request()
    removeInstance(scene.page.client.doc, '2.1', 1)
    await world.deliver(pull)
    expect(scene.page.client.unsentWork()).toMatchObject([{ kind: 'row' }])
    await world.quiet()
    expect(rowContent(world.server.doc, ROW)).toBeNull()
  })

  it('keeps a removal that is younger than a request that arrives after all', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'abc')
    await world.delay(await scene.request())
    page.type('9.1', 0, '', 5)
    page.end()
    scene.page = world.visit('sam', ['9.1'], page.storage)
    await scene.answer()
    world.arriveLate(0)
    await world.relay()
    expect(world.server.text('9.1')).toBe('abcEen tekst.')
    expect(scene.page.client.status.saved).toBe(false)
    await world.quiet()
    expect(world.server.text('9.1')).toBe('n tekst.')
  })

  it('is put back by its entries when the updates do not go with the document', async () => {
    const world = new World(start)
    const entry = {
      kind: 'answer',
      address: '0.1',
      since: world.clock.now(),
      base: value('begin'),
      mine: value('mijn'),
    }
    const other = new Y.Doc()
    setText(other, '9.2', 'niet hier')
    setText(other, '9.2', 'niet hier, en meer')
    const gap = Y.encodeStateAsUpdate(other, Y.encodeStateVector(new Y.Doc()))
    const later = Y.diffUpdate(gap, new Uint8Array([1, ...encoded(other.clientID), 3]))
    for (const updates of [[], [later], ...DAMAGED.map(([, update]) => [update])]) {
      const kept = {
        format: 1,
        works: [
          {
            lineage: 'lineage 1',
            updates: updates.map((bytes) => btoa(String.fromCharCode(...bytes))),
            relayed: [],
            isRefused: false,
            entries: [entry],
          },
        ],
      }
      const page = await world.page('sam', [], new TabStorage(JSON.stringify(kept)))
      expect(page.checked).toEqual(['0.1'])
      await world.quiet()
      expect(heldAt(world.server.doc, '0.1')).toEqual(value('mijn'))
      world.server.write((doc) => setValue(doc, '0.1', 'begin'))
    }
  })

  it('names an answer that was too large to keep', async () => {
    const world = new World(start)
    const left = { kind: 'left', address: '9.1', since: 1 }
    const kept = {
      format: 1,
      works: [{ lineage: 'lineage 0', updates: [], relayed: [], isRefused: false, entries: [left] }],
    }
    const page = await world.page('sam', [], new TabStorage(JSON.stringify(kept)))
    const stored = text('Een tekst.')
    expect(page.list).toEqual([{ id: expect.any(Number), entry: left, reason: 'not-kept', stored }])
    expect(page.client.status).toEqual(SAVED)
  })

  it('is sent when the storage had room for its updates only, also when it is a value', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const long = 'a'.repeat(110_000)
    page.storage.room = 200_000
    setValue(page.client.doc, '0.1', long)
    page.end()
    expect(readKept(page.storage.text, Infinity).works[0]?.entries).toMatchObject([{ kind: 'left' }])
    const next = await world.page('sam', [], page.storage)
    expect(scene.held('0.1')).toEqual(value(long))
    expect(next.list).toEqual([])
  })

  it('goes to the list when someone made a choice of the text', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    const stored = { kind: 'value', value: ['gekozen'] }
    page.type('9.1', 0, 'a')
    await scene.refuse('update-refused')
    scene.other((doc) => setValue(doc, '9.1', stored.value))
    await world.quiet()
    expect(page.list).toMatchObject([{ entry: { mine: text('aEen tekst.') }, reason: 'changed', stored }])
  })

  it('sends an answer that was too large to keep by itself when its update is there', async () => {
    const long = 'x'.repeat(100_001)
    const { page, world } = await Scene.open()
    page.storage.room = 200_000
    page.type('9.1', 0, long)
    page.end()
    expect(readKept(page.storage.text, Infinity).works[0]?.entries).toMatchObject([{ kind: 'left' }])
    const next = await world.page('sam', ['9.1'], page.storage)
    expect(next.list).toEqual([])
    expect(world.server.text('9.1')).toBe(`${long}Een tekst.`)
  })

  it('hands over what was in a row that went in the meantime, whoever removed it', async () => {
    const long = 'x'.repeat(100_001)
    const scene = await Scene.open()
    const { page, world } = scene
    page.storage.room = 200_000
    page.type(ROW_TEXT, 0, long)
    setValue(page.client.doc, '2.1[1]/2.1.1', 'mijn naam')
    const [last] = page.end()
    expect(readKept(page.storage.text, Infinity).works[0]?.entries).toMatchObject([
      { kind: 'left' },
      { kind: 'answer' },
    ])
    scene.other((doc) => removeInstance(doc, '2.1', 1))
    world.arrive(last as Travelling)
    const next = await world.page('sam', [], page.storage)
    expect(next.list).toMatchObject([
      { entry: { address: ROW_TEXT }, reason: 'not-kept' },
      { entry: { address: '2.1[1]/2.1.1', mine: value('mijn naam') }, reason: 'gone' },
    ])
    expect(next.client.status).toEqual(SAVED)
    next.expectInStep()
  })

  it('knows after a reload how old a choice is', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    setValue(page.client.doc, '0.1', 'mijn keuze')
    for (const last of page.end()) await world.lose(last)
    scene.other((doc) => setValue(doc, '0.1', 'hun keuze'))
    await world.clock.advance(11_000)
    const next = await world.page('sam', [], page.storage)
    expect(next.list).toMatchObject([{ entry: { mine: value('mijn keuze') }, stored: value('hun keuze') }])
  })

  it('leaves a removed row there after a reload when it held too much to remember', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    scene.other((doc) => setText(doc, ROW_TEXT, 'x'.repeat(100_001)))
    await world.relay()
    removeInstance(page.client.doc, '2.1', 1)
    for (const last of page.end()) await world.lose(last)
    await world.clock.advance(11_000)
    const next = await world.page('sam', [], page.storage)
    expect(next.list).toMatchObject([{ entry: { kind: 'row', address: ROW, mine: false }, reason: 'changed' }])
    expect(next.list[0]?.entry).not.toHaveProperty('base')
    expect(rowContent(world.server.doc, ROW)).not.toBeNull()
  })

  it('is taken over from a page that never had the document', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    for (const last of page.end()) await world.lose(last)
    const between = world.visit('sam', ['9.1'], page.storage)
    between.end()
    const next = await world.page('sam', ['9.1'], page.storage)
    expect(next.client.status).toEqual(SAVED)
    between.isAlive = true
    between.client.open()
    await world.quiet()
    expect(between.editors.get('9.1')?.value).toBe('aEen tekst.')
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
  })
})

describe('the time', () => {
  it('goes on when the clock is set back', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    await world.clock.advance(100)
    world.clock.set(-3_600_000)
    page.type('9.1', 0, 'b')
    await scene.answer()
    await scene.answer(undefined, 1_500)
    expect(scene.held('9.1')).toEqual(text('baEen tekst.'))
    expect(page.client.status).toEqual(SAVED)
  })

  it('makes nothing young that waited before the clock was set back', async () => {
    const scene = await Scene.open()
    const { page, world } = scene
    setValue(page.client.doc, '0.1', 'mijn keuze')
    for (const last of page.end()) await world.lose(last)
    scene.other((doc) => setValue(doc, '0.1', 'hun keuze'))
    world.clock.set(-3_600_000)
    await world.clock.advance(11_000)
    const next = await world.page('sam', [], page.storage)
    expect(next.list).toMatchObject([{ entry: { mine: value('mijn keuze') }, stored: value('hun keuze') }])
  })

  it.each([NaN, -1, 0, 3e9, Infinity])('does not run when a busy server says to wait %s ms', async (afterMs) => {
    const scene = await Scene.open()
    scene.page.type('9.1', 0, 'a')
    await scene.answer({ status: 'busy', afterMs })
    await scene.world.clock.advance(749)
    expect(scene.isQuiet).toBe(true)
    await scene.answer(undefined, 5_000)
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))
  })

  it.each([NaN, -1, 3e9, Infinity])('keeps its own pace when the server names one of %s ms', async (nextAfterMs) => {
    const scene = await Scene.open()
    const { page, world } = scene
    page.type('9.1', 0, 'a')
    const travelling = await scene.request()
    world.arrive(travelling)
    travelling.answer = { ...travelling.answer, nextAfterMs } as Reply
    await world.deliver(travelling)
    page.type('9.1', 0, 'b')
    await world.clock.advance(749)
    expect(scene.isQuiet).toBe(true)
    await scene.answer(undefined, 1)
    expect(scene.held('9.1')).toEqual(text('baEen tekst.'))
  })
})

describe('the last request', () => {
  it('carries everything, and says whether the browser lets it live on', async () => {
    const scene = await Scene.open()
    scene.page.type('9.1', 0, 'a')
    const [small] = scene.page.end()
    expect(small?.last).toEqual({ keepalive: true })
    scene.world.arrive(small as Travelling)
    expect(scene.held('9.1')).toEqual(text('aEen tekst.'))

    const next = await Scene.open()
    next.page.type('9.1', 0, 'x'.repeat(60_000))
    const [large] = next.page.end()
    expect(large?.last).toEqual({ keepalive: false })
    // Nobody waits for the answer.
    await next.world.lose(large as Travelling)
  })

  it('is not there when nothing is unsent, or before the document is', async () => {
    const scene = await Scene.open()
    expect(scene.page.end()).toEqual([])
    const page = scene.world.visit('sam')
    expect(page.end()).toEqual([])
    await scene.world.clock.advance(60_000)
    expect(scene.world.requests).toEqual([])
  })
})

describe('the host', () => {
  it('hears of every change, with the origin it gave to it', async () => {
    const scene = await Scene.open()
    const heard: unknown[] = []
    scene.page.changed = (changes: DocChanges, origin?: unknown): void =>
      void heard.push([[...changes.answers], origin])
    const { doc } = scene.page.client
    doc.transact(() => setValue(doc, '0.1', 'x'), 'het formulier')
    expect(heard).toEqual([[['0.1'], 'het formulier']])
  })

  it('that throws does not stop the exchange, and its error comes out by itself', async () => {
    const clock = new VirtualClock()
    const { server } = new World(start)
    const told: string[] = []
    const fail = (name: string) => (): never => {
      told.push(name)
      throw new Error(name)
    }
    const host: ClientHost = {
      changed: fail('changed'),
      replaced: fail('replaced'),
      statusChanged: fail('statusChanged'),
      check: fail('check'),
      unplaced: fail('unplaced'),
    }
    const client = new DocumentClient({
      transport: {
        open: () => Promise.resolve(server.open()),
        exchange: (request) => Promise.resolve(server.exchange('sam', request, null)),
      },
      storage: new TabStorage(),
      clock,
      randomId: () => 100_000,
      host,
    })
    const errors: string[] = []
    const run = async (ms: number): Promise<void> => {
      for (;;) {
        try {
          await clock.advance(ms)
          return
        } catch (error) {
          errors.push((error as Error).message)
        }
      }
    }
    client.open()
    await run(0)
    setValue(client.doc, '0.1', 'mijn keuze')
    await run(1_000)
    await settled()
    expect(heldAt(server.doc, '0.1')).toEqual(value('mijn keuze'))
    expect(errors).toEqual(told)
    expect(new Set(told)).toEqual(new Set(['changed', 'replaced', 'statusChanged']))
  })

  it('shows nothing in an editor when only the kind of its answer changed', async () => {
    const scene = await Scene.open(['9.2'])
    setText(scene.page.client.doc, '9.2', '')
    expect(scene.page.editors.get('9.2')?.value).toBe('')
    setValue(scene.page.client.doc, '9.2', 'een waarde')
    expect(scene.page.editors.get('9.2')?.value).toBe('een waarde')
  })

  it('can let go of an editor', async () => {
    const scene = await Scene.open()
    scene.page.editors.get('9.1')?.binding.release()
    setText(scene.page.client.doc, '9.1', 'Een andere tekst.')
    expect(scene.page.editors.get('9.1')?.value).toBe('Een tekst.')
    expect(rawText(scene.page.client.doc, '9.1')).toBe('Een andere tekst.')
  })
})

/** A number the way Yjs writes it. */
function encoded(number: number): number[] {
  const bytes: number[] = []
  let rest = number
  for (; rest > 127; rest = Math.floor(rest / 128)) bytes.push(128 | (rest % 128))
  return [...bytes, rest]
}
