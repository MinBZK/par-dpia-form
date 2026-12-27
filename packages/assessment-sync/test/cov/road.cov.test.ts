import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { DocumentClient } from '../../src/client.js'
import { readKept } from '../../src/kept.js'
import { LAYOUT_VERSION, rawText } from '../../src/layout.js'
import type { Refusal, RoadEvent } from '../../src/protocol.js'
import { addInstance, removeInstance, setText, setValue } from '../../src/write.js'
import { DAMAGED, MISFIT, UNPLACEABLE } from '../helpers/damaged.js'
import type { RoomModel } from '../helpers/roomModel.js'
import { answer, stateOf } from '../helpers/states.js'
import { TabStorage } from '../helpers/tabStorage.js'
import { settled } from '../helpers/virtualClock.js'
import { vectorOf, World } from '../helpers/world.js'
import type { Connection, Page, Travelling } from '../helpers/world.js'

const TEXT = '9.1'
const ROW_TEXT = '2.1[1]/2.1.t'
const start = stateOf({
  '0.1': answer('begin'),
  '9.1': answer('Een tekst.'),
  '2.1': [{ _index: 1, '2.1.t': answer('uitleg') }],
})
const text = (of: string): { kind: 'text'; value: string } => ({ kind: 'text', value: of })

/** Two people with the document open, both connected to one live server. From here on nothing moves by itself. */
class Scene {
  readonly world = new World(start, 1)
  sam!: Page
  noor!: Page

  static async open(): Promise<Scene> {
    const scene = new Scene()
    scene.sam = await scene.world.page('sam', [TEXT, ROW_TEXT])
    scene.noor = await scene.world.page('noor', [TEXT, ROW_TEXT])
    // Past the looks a page takes after an open, and the time in which it does not start over for someone else.
    await scene.world.pass(12)
    return scene
  }

  get room(): RoomModel {
    return this.world.rooms[0] as RoomModel
  }

  get stored(): string {
    return this.world.server.text(TEXT)
  }

  later(ms: number): Promise<void> {
    return this.world.clock.advance(ms)
  }

  /** The messages of a page that did not reach the server yet. */
  sent(page: Page): Connection['up'] {
    return (page.connection as Connection).up
  }

  /** What a page has to say reaches the server. */
  async carry(page: Page): Promise<void> {
    await this.later(0)
    while (page.connection?.carry());
  }

  /** A page hears what the server has to tell it. */
  async hear(page: Page): Promise<void> {
    while (page.connection?.deliver());
    await settled()
  }

  async tell(page: Page, event: RoadEvent): Promise<void> {
    page.hearRoad(event)
    await settled()
  }

  request(page: Page): Travelling | undefined {
    return this.world.of(page)
  }

  async answer(page: Page): Promise<void> {
    await this.world.deliver(this.request(page) as Travelling)
  }

  /** The server does not store the first message that waits. It does store the others. */
  refuse(problem: Refusal): void {
    Object.assign(this.room.queue[0] as object, { problem })
    this.room.flush()
  }
}

const shown = (page: Page): string | undefined => page.editors.get(TEXT)?.value

describe('a change over the road', () => {
  it('reaches a colleague at once, and counts as saved when the server says that it is stored', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    sam.type(TEXT, 3, ' korte')
    await scene.carry(sam)
    await scene.hear(noor)
    expect(shown(noor)).toBe('Een korte tekst.')
    expect(noor.client.status.saved).toBe(true)
    expect(sam.client.status.saved).toBe(false)
    expect(sam.client.unsentWork()).toMatchObject([{ base: text('Een tekst.'), mine: text('Een korte tekst.') }])

    scene.room.flush()
    await scene.hear(sam)
    expect(scene.stored).toBe('Een korte tekst.')
    expect(sam.client.status.saved).toBe(true)
    expect(scene.request(sam)).toBeUndefined()
  })

  it('does not wait for the one before it, and takes along what is typed in a tenth of a second', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    sam.type(TEXT, 1, 'b')
    await scene.later(99)
    sam.type(TEXT, 2, 'c')
    expect(scene.sent(sam)).toHaveLength(1)
    await scene.later(1)
    const [first, second] = scene.sent(sam).map(({ message }) => message)
    expect(first).toEqual({ n: first?.n, lineage: 'lineage 1', layout: LAYOUT_VERSION, update: expect.any(Uint8Array) })
    expect(second?.n).toBeGreaterThan(first?.n as number)

    await scene.carry(sam)
    scene.room.flush()
    sam.connection?.deliver()
    expect(sam.client.status.saved).toBe(false)
    expect(sam.client.unsentWork()).toMatchObject([{ base: text('aEen tekst.'), mine: text('abcEen tekst.') }])
    sam.connection?.deliver()
    expect(sam.client.status.saved).toBe(true)
    expect(scene.stored).toBe('abcEen tekst.')
  })

  it('does not wait for the answer to a pull', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    sam.type(TEXT, 1, 'b')
    sam.client.pull()
    await scene.later(100)
    expect(scene.request(sam)).toBeDefined()
    expect(scene.sent(sam)).toHaveLength(2)
  })

  it('goes by request when it is too large, after what is under way and before what comes next', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    sam.type(TEXT, 1, 'x'.repeat(600))
    await scene.later(1_000)
    expect(scene.sent(sam)).toHaveLength(1)
    expect(scene.request(sam)).toBeUndefined()

    await scene.carry(sam)
    scene.room.flush()
    await scene.hear(sam)
    await scene.later(0)
    expect(scene.request(sam)?.request?.update).toBeDefined()
    sam.type(TEXT, 0, 'b')
    await scene.later(1_000)
    expect(scene.sent(sam)).toEqual([])
    // A road that closes does not concern the request.
    await scene.tell(sam, { type: 'closed' })
    await scene.tell(sam, { type: 'opened' })
    expect(scene.sent(sam)).toEqual([])

    await scene.answer(sam)
    await scene.later(0)
    expect(scene.sent(sam)).toHaveLength(1)
  })

  it('goes by request when the road gives no answer for five seconds', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.later(4_999)
    expect(scene.request(sam)).toBeUndefined()
    await scene.later(1)
    expect(scene.request(sam)?.request?.update).toBeDefined()

    // The answer of the road comes after all. The one to the request says as much.
    scene.room.flush()
    await scene.hear(sam)
    expect(sam.client.status.saved).toBe(false)
    await scene.answer(sam)
    expect(sam.client.status.saved).toBe(true)
    expect(scene.stored).toBe('aEen tekst.')
    sam.type(TEXT, 0, 'b')
    await scene.later(0)
    expect(scene.sent(sam)).toHaveLength(1)
  })

  it('counts the five seconds from the last answer', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.later(3_000)
    sam.type(TEXT, 0, 'b')
    await scene.later(0)
    scene.room.flush()
    await scene.hear(sam)
    await scene.later(4_999)
    expect(scene.request(sam)).toBeUndefined()
    await scene.later(1)
    expect(scene.request(sam)).toBeDefined()
  })

  it('goes by request at once when the road closes, and over the road again when that opens', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    await world.cut(sam)
    await scene.later(0)
    expect(scene.request(sam)?.request?.update).toBeDefined()
    await scene.answer(sam)
    expect(sam.client.status.saved).toBe(true)

    sam.type(TEXT, 0, 'b')
    await scene.later(750)
    await scene.answer(sam)
    expect(scene.stored).toBe('baEen tekst.')
    world.connect(sam)
    await scene.hear(sam)
    sam.type(TEXT, 0, 'c')
    await scene.later(0)
    expect(scene.sent(sam)).toHaveLength(1)
  })

  it('leaves the storage once it is stored, and what comes after it stays', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.later(2_000)
    const both = sam.storage.text
    expect(both).not.toBeNull()
    sam.type(TEXT, 0, 'b')
    scene.room.flush()
    await scene.hear(sam)
    expect(sam.storage.text).not.toBe(both)
    await scene.carry(sam)
    scene.room.flush()
    await scene.hear(sam)
    expect(sam.storage.text).toBeNull()
  })

  it('in a row that is gone by now comes in the list, once', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    world.server.write((doc) => removeInstance(doc, '2.1', 1))
    sam.type(ROW_TEXT, 0, 'nieuwe ')
    await scene.carry(sam)
    scene.room.flush()
    await scene.hear(sam)
    expect(sam.list).toMatchObject([{ entry: { mine: text('nieuwe uitleg') }, reason: 'gone' }])
    expect(sam.client.status.saved).toBe(true)
    await scene.later(0)
    await scene.answer(sam)
    expect(sam.editors.has(ROW_TEXT)).toBe(false)
    expect(sam.list).toHaveLength(1)
  })

  it.each(['in the same page', 'in the next page'])(
    'in such a row is on the list when a colleague who heard it first cleared the row: %s',
    async (how) => {
      const scene = await Scene.open()
      const { noor, world } = scene
      let { sam } = scene
      sam.type(ROW_TEXT, 6, 'A')
      await scene.carry(sam)
      await scene.hear(noor)
      noor.type(ROW_TEXT, 7, 'B')
      await scene.carry(noor)
      await scene.hear(sam)
      expect(sam.editors.get(ROW_TEXT)?.value).toBe('uitlegAB')

      world.server.write((doc) => removeInstance(doc, '2.1', 1))
      noor.client.pull()
      await scene.later(0)
      await scene.answer(noor)
      expect(noor.list).toMatchObject([{ entry: { mine: text('uitlegAB') }, reason: 'gone' }])
      await scene.later(100)
      await scene.carry(noor)
      await scene.hear(sam)
      expect(sam.editors.get(ROW_TEXT)?.value).toBe('uitleg')
      expect(sam.client.status.saved).toBe(false)
      if (how === 'in the next page') {
        sam.end()
        await world.cut(sam)
        sam = await world.page('sam', [TEXT, ROW_TEXT], sam.storage)
      } else {
        scene.room.flush()
        await scene.hear(sam)
      }
      await world.quiet()
      expect(sam.client.status.saved).toBe(true)
      expect(sam.list).toMatchObject([{ entry: { address: ROW_TEXT, mine: text('uitlegA') }, reason: 'gone' }])
      sam.expectInStep()
    },
  )

  it('that only took something out of a text says what a colleague put there instead', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    sam.type(TEXT, 0, '', 4)
    await scene.carry(sam)
    await scene.hear(noor)
    setValue(noor.client.doc, TEXT, 'hun keuze')
    await scene.later(100)
    await scene.carry(noor)
    await scene.hear(sam)
    const mine = { kind: 'value', value: 'hun keuze' }
    expect(sam.client.unsentWork()).toMatchObject([{ address: TEXT, base: text('Een '), mine }])
  })

  it('in such a row is on the list too when the answer got lost and the request after it is refused', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    world.server.write((doc) => removeInstance(doc, '2.1', 1))
    sam.type(ROW_TEXT, 0, 'nieuwe ')
    await scene.carry(sam)
    scene.room.flush()
    await world.cut(sam)
    await scene.later(0)
    const request = scene.request(sam) as Travelling
    request.answer = { status: 'refused', problem: 'too-large' }
    await scene.answer(sam)
    await world.quiet()
    expect(sam.list).toMatchObject([{ entry: { mine: text('nieuwe uitleg') }, reason: 'gone' }])
    expect(sam.client.status.saved).toBe(true)
  })

  it('that deletes something is sent again when only what went after it is known to be stored', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    sam.type(TEXT, 0, '', 4)
    await scene.later(0)
    sam.type(TEXT, 0, 'x')
    await scene.later(100)
    await scene.carry(sam)
    scene.refuse('ahead')
    expect(scene.stored).toBe('Een xtekst.')
    await world.cut(sam)
    await world.pass(3)
    expect(scene.stored).toBe('xtekst.')
    expect(sam.client.status.saved).toBe(true)
  })

  it('leaves no hole in the next request when that stays behind with what was typed before it', async () => {
    const scene = await Scene.open()
    const { noor, world } = scene
    noor.type(TEXT, 0, 'ab')
    await scene.later(0)
    // Within the tenth of a second in which it waits for its turn, and keeping it makes one item of it.
    noor.type(TEXT, 2, 'cd')
    noor.type(TEXT, 3, '', 1)
    noor.client.keep()
    await scene.later(100)
    noor.type(TEXT, 3, 'e')
    await scene.later(100)
    await scene.carry(noor)
    scene.room.flush()
    // A pull tells that all of it is stored, and then the road closes before it could say the same.
    noor.client.pull()
    await scene.later(0)
    await scene.answer(noor)
    await world.cut(noor)
    noor.type(TEXT, 4, 'f')
    await world.quiet()
    expect(world.server.gaps).toBe(0)
    expect(world.server.refusals).toEqual([])
    expect(scene.stored).toBe('abcefEen tekst.')
    expect(shown(noor)).toBe(scene.stored)
  })

  it('leaves no hole after a reload when only what it deletes is not stored', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    sam.type(TEXT, 0, '', 4)
    await scene.later(0)
    sam.type(TEXT, 0, 'x')
    await scene.later(100)
    await scene.carry(sam)
    // Each builds on a next text of noor, so these are kept as updates of their own.
    for (const [theirs, own] of [
      ['no', 'y'],
      ['pq', 'z'],
    ] as const) {
      noor.type(TEXT, 0, theirs)
      await scene.later(100)
      await scene.carry(noor)
      await scene.hear(sam)
      await scene.carry(sam)
      sam.type(TEXT, (shown(sam) as string).indexOf(theirs) + 1, own)
      await scene.later(100)
    }
    sam.client.keep()
    scene.refuse('update-refused')
    // Its last message does not arrive.
    sam.kill()
    await world.cut(sam)
    const next = world.visit('sam', [TEXT, ROW_TEXT], sam.storage)
    await world.quiet()
    expect(world.server.gaps).toBe(0)
    expect(world.server.refusals).toEqual([])
    for (const typed of ['x', 'nyo', 'pzq']) expect(scene.stored).toContain(typed)
    expect(scene.stored).toHaveLength(13)
    expect(shown(next)).toBe(scene.stored)
  })
})

describe('what a colleague did and is not stored yet', () => {
  it('is in no question of what to put back, nor in the position', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    noor.type(TEXT, 1, 'b')
    await scene.carry(noor)
    await scene.hear(sam)
    // Right behind what noor typed, so this has a place next to it only.
    sam.type(TEXT, 2, 'c')
    await scene.later(100)
    await scene.carry(sam)
    await scene.hear(noor)
    expect(noor.client.unsentWork()).toMatchObject([{ base: text('acEen tekst.'), mine: text('abcEen tekst.') }])
    expect(Y.decodeStateVector(noor.client.position.vector)).toEqual(vectorOf(world.server.doc))
  })

  it('is looked for ten seconds later, and not after that', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    scene.room.flush()
    await scene.hear(sam)
    await scene.later(9_900)
    expect(scene.request(noor)).toBeUndefined()
    sam.type(TEXT, 0, 'b')
    await scene.carry(sam)
    await scene.hear(noor)
    await scene.later(100)
    await scene.answer(noor)
    // The second one is not stored at that moment, and gets as long as the first.
    scene.room.flush()
    await scene.later(9_899)
    expect(scene.request(noor)).toBeUndefined()
    await scene.later(1)
    await scene.answer(noor)
    await scene.later(60_000)
    expect(scene.request(noor)).toBeUndefined()
    expect(noor.replacements).toBe(1)
    expect(shown(noor)).toBe('baEen tekst.')
  })

  it('goes when it is not stored by then, and what was typed next to it stays', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    noor.type(TEXT, 1, 'b')
    sam.end()
    await world.crash(scene.room)
    await world.pass(9)
    expect(shown(noor)).toBe('abEen tekst.')
    expect(world.server.refusals.length).toBeGreaterThan(2)
    expect(new Set(world.server.refusals)).toEqual(new Set(['ahead']))
    await world.pass(4)
    expect(shown(noor)).toBe('bEen tekst.')
    expect(scene.stored).toBe('bEen tekst.')
    expect(noor.checked).toEqual([TEXT])
  })

  it('goes for someone who did nothing too, without a word from the server', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    const [sent] = scene.sent(sam)
    await scene.tell(noor, { type: 'update', lineage: 'lineage 1', update: sent?.message.update as Uint8Array })
    await scene.later(10_000)
    await scene.answer(noor)
    await scene.later(0)
    expect(scene.request(noor)?.request).toBeNull()
    await scene.answer(noor)
    expect(shown(noor)).toBe('Een tekst.')
    expect(noor.checked).toEqual([])
  })

  it('makes a page look at once when something before it is missing', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    sam.type(TEXT, 1, 'b')
    await scene.later(100)
    const [, second] = scene.sent(sam)
    await scene.tell(noor, { type: 'update', lineage: 'lineage 1', update: second?.message.update as Uint8Array })
    await scene.later(0)
    await scene.answer(noor)
    await scene.later(1_999)
    expect(scene.request(noor)).toBeUndefined()
    await scene.carry(sam)
    scene.room.flush()
    await scene.later(1)
    await scene.answer(noor)
    expect(shown(noor)).toBe('abEen tekst.')
  })

  it('in a document from another beginning is not taken in', async () => {
    const scene = await Scene.open()
    const { noor } = scene
    await scene.tell(noor, { type: 'update', lineage: 'lineage 2', update: Y.encodeStateAsUpdate(new Y.Doc()) })
    await scene.later(0)
    expect(scene.request(noor)?.request?.update).toBeUndefined()
    expect(scene.request(noor)).toBeDefined()
  })

  it('waits for the document when it comes in during an open', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    const kim = world.visit('kim', [TEXT])
    world.connect(kim)
    await scene.hear(kim)
    await scene.later(0)
    world.arrive(scene.request(kim) as Travelling)
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(kim)
    await scene.answer(kim)
    expect(shown(kim)).toBe('aEen tekst.')

    // It is stored soon after, or never.
    scene.room.flush()
    await scene.later(1_999)
    expect(scene.request(kim)).toBeUndefined()
    await scene.later(1)
    await scene.answer(kim)
    await scene.later(60_000)
    expect(scene.request(kim)).toBeUndefined()
  })

  it('is looked for by a page that came after it', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    const kim = world.visit('kim', [TEXT])
    world.connect(kim)
    await scene.hear(kim)
    await scene.later(0)
    await scene.answer(kim)
    expect(shown(kim)).toBe('Een tekst.')
    scene.room.flush()
    await scene.later(2_000)
    await scene.answer(kim)
    expect(shown(kim)).toBe('aEen tekst.')
  })

  it('waits no longer when the opened document holds it', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    const kim = world.visit('kim', [TEXT])
    world.connect(kim)
    sam.type(TEXT, 0, 'a')
    sam.type(TEXT, 5, '', 4)
    await scene.carry(sam)
    await scene.hear(kim)
    scene.room.flush()
    await world.pass(60)
    expect(shown(kim)).toBe('aEen t.')
    expect(kim.replacements).toBe(1)
  })

  it('waits no longer either when an earlier page kept it', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    noor.type(TEXT, 1, 'b')
    const last = noor.end()
    scene.room.flush()
    for (const travelling of last) world.arrive(travelling)
    const next = world.visit('noor', [TEXT], noor.storage)
    await world.pass(60)
    expect(shown(next)).toBe('abEen tekst.')
    expect(next.replacements).toBe(1)
  })

  it('is kept with the own work that builds on it', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    noor.type(TEXT, 1, 'b')
    noor.end()
    const next = world.visit('noor', [TEXT], noor.storage)
    await scene.later(0)
    await scene.answer(next)
    expect(shown(next)).toBe('abEen tekst.')
    expect(next.client.status.saved).toBe(false)
    expect(next.checked).toEqual([])
    scene.room.flush()
    await world.pass(1)
    expect(scene.stored).toBe('abEen tekst.')
    expect(next.client.status.saved).toBe(true)
  })

  it('goes from the next page of a colleague too when it is not stored', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    sam.type(TEXT, 10, ' van sam')
    await scene.carry(sam)
    await scene.hear(noor)
    noor.type(TEXT, 0, 'b')
    noor.end()
    sam.end()
    await world.crash(scene.room)
    const next = world.visit('noor', [TEXT], noor.storage)
    await world.pass(3)
    expect(shown(next)).toBe('bEen tekst. van sam')
    expect(scene.stored).toBe('bEen tekst.')
    await world.pass(15)
    expect(shown(next)).toBe('bEen tekst.')
  })
})

describe.each([...DAMAGED, ['builds on something that is nowhere', MISFIT] as const])(
  'a change of a colleague that %s',
  (_what, update) => {
    /** Noor heard it instead of what Sam did, and has something of her own that is not stored. */
    const expectWhole = async ({ world }: Scene, page: Page, whole: string): Promise<void> => {
      await world.pass(20)
      expect(world.server.text(TEXT)).toBe(whole)
      expect(shown(page)).toBe(whole)
      expect(vectorOf(page.client.doc)).toEqual(vectorOf(world.server.doc))
      expect(page.client.doc.store.pendingStructs).toBeNull()
      expect(page.client.status).toEqual({ saved: true, failures: 0, kept: true, stopped: null })
      expect(page.list).toEqual([])
      page.expectInStep()
    }

    /** What Sam typed is stored, and only this reaches Noor. */
    const damage = async (scene: Scene): Promise<void> => {
      const { sam, noor, world } = scene
      sam.type(TEXT, 10, ' van sam')
      await scene.carry(sam)
      scene.room.flush()
      ;(noor.connection as Connection).down.length = 0
      await scene.tell(noor, { type: 'update', lineage: world.server.lineage, update })
    }

    it('is left out while the document is open', async () => {
      const scene = await Scene.open()
      const { noor } = scene
      noor.type(TEXT, 0, 'noor: ')
      await damage(scene)
      expect(noor.client.unsentWork()).toMatchObject([{ base: text('Een tekst.'), mine: text('noor: Een tekst.') }])
      await expectWhole(scene, noor, 'noor: Een tekst. van sam')
    })

    it('is left out when it comes during an open, and what came with it is not', async () => {
      const scene = await Scene.open()
      const { sam, noor } = scene
      noor.type(TEXT, 0, 'noor: ')
      noor.client.open()
      await damage(scene)
      sam.type(TEXT, 0, 'nog iets ')
      await scene.carry(sam)
      await scene.hear(noor)
      await scene.answer(noor)
      await expectWhole(scene, noor, 'nog iets noor: Een tekst. van sam')
    })

    it('does not come back with a next page', async () => {
      const scene = await Scene.open()
      const { noor, world } = scene
      noor.type(TEXT, 0, 'noor: ')
      await damage(scene)
      noor.end()
      await expectWhole(scene, world.visit('noor', [TEXT], noor.storage), 'noor: Een tekst. van sam')
    })
  },
)

describe('a relay that is damaged', () => {
  it('costs a look and no new document when it cannot even be read', async () => {
    const scene = await Scene.open()
    const { noor, world } = scene
    const damaged = { type: 'update', lineage: world.server.lineage, update: Uint8Array.of(9, 9, 9) } as const
    await scene.tell(noor, damaged)
    await scene.later(0)
    expect(scene.request(noor)?.request?.update).toBeUndefined()
    await world.pass(15)
    expect(noor.replacements).toBe(1)

    noor.client.open()
    await scene.tell(noor, damaged)
    await world.pass(15)
    expect(noor.replacements).toBe(2)
  })

  it('takes nothing along of what else came in during that open', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    noor.client.open()
    await scene.tell(noor, { type: 'update', lineage: world.server.lineage, update: UNPLACEABLE })
    sam.type(TEXT, 0, 'nog iets ')
    await scene.carry(sam)
    await scene.hear(noor)
    await scene.later(0)
    await scene.answer(noor)
    expect(noor.isOpen).toBe(true)
    await scene.later(5_000)
    await scene.answer(noor)
    // Not stored yet, so it does not come from the document.
    expect(scene.stored).toBe('Een tekst.')
    expect(shown(noor)).toBe('nog iets Een tekst.')
  })
})

describe('what the server does not store', () => {
  it('goes from every page, and whoever typed it puts it back', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    scene.refuse('update-refused')
    await scene.hear(noor)
    await scene.later(0)
    await scene.answer(noor)
    expect(shown(noor)).toBe('Een tekst.')

    const id = sam.client.doc.clientID
    await scene.hear(sam)
    await scene.later(0)
    await scene.answer(sam)
    expect(sam.client.doc.clientID).not.toBe(id)
    expect(shown(sam)).toBe('aEen tekst.')
    expect(sam.checked).toEqual([TEXT])
    await scene.later(100)
    await scene.carry(sam)
    scene.room.flush()
    await scene.hear(sam)
    expect(sam.client.status.saved).toBe(true)

    // A refusal of nothing that is under way says nothing.
    const { replacements } = sam
    await scene.tell(sam, { type: 'refused', n: 1, problem: 'update-refused' })
    await world.pass(1)
    expect(sam.replacements).toBe(replacements)
    expect(sam.list).toEqual([])
  })

  const refuseTwice = async (scene: Scene, page: Page): Promise<void> => {
    page.type(TEXT, 0, 'a')
    for (let time = 0; time < 2; time++) {
      await scene.later(100)
      await scene.carry(page)
      scene.refuse('update-refused')
      await scene.hear(page)
      await scene.later(0)
      await scene.answer(page)
    }
  }

  it('goes on the list when it is refused twice in a row, and the next message waits ten seconds', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    await refuseTwice(scene, sam)
    expect(sam.list).toMatchObject([{ entry: { mine: text('aEen tekst.') }, reason: 'update-refused' }])
    expect(sam.client.status.saved).toBe(true)
    expect(shown(sam)).toBe('Een tekst.')
    sam.type(TEXT, 0, 'b')
    await scene.later(9_999)
    expect(scene.sent(sam)).toEqual([])
    await scene.later(1)
    expect(scene.sent(sam)).toHaveLength(1)
  })

  it('does not hold up the next message when the person tries again', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    await refuseTwice(scene, sam)
    sam.type(TEXT, 0, 'b')
    sam.client.retry()
    await scene.later(0)
    expect(scene.sent(sam)).toHaveLength(1)
  })

  it('is put back once more when something was stored since the first time', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    for (const letter of ['a', 'b']) {
      sam.type(TEXT, 0, letter)
      await scene.later(100)
      await scene.carry(sam)
      scene.refuse('update-refused')
      await scene.hear(sam)
      await scene.later(0)
      await scene.answer(sam)
      await scene.later(100)
      await scene.carry(sam)
      scene.room.flush()
      await scene.hear(sam)
    }
    expect(sam.list).toEqual([])
    expect(world.server.text(TEXT)).toBe('baEen tekst.')
  })

  it('because it builds on something else goes again after two seconds, by request', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    scene.refuse('ahead')
    await scene.hear(sam)
    sam.type(TEXT, 0, 'b')
    await scene.later(1_999)
    expect(scene.sent(sam)).toEqual([])
    expect(scene.request(sam)).toBeUndefined()
    await scene.later(1)
    await scene.answer(sam)
    expect(scene.stored).toBe('baEen tekst.')
    expect(sam.replacements).toBe(1)
  })

  it('makes a page start over after ten seconds without a word that anything is stored', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    const refuseAgain = async (times: number): Promise<void> => {
      for (let time = 0; time < times; time++) {
        await scene.later(2_000)
        const request = scene.request(sam) as Travelling
        expect(request.request?.update).toBeDefined()
        request.answer = { status: 'refused', problem: 'ahead' }
        await scene.answer(sam)
      }
    }
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    scene.refuse('ahead')
    await scene.hear(sam)
    await refuseAgain(4)
    await scene.later(2_000)
    await scene.answer(sam)
    expect(scene.stored).toBe('aEen tekst.')
    // From here on the ten seconds count anew.
    sam.type(TEXT, 0, 'b')
    await scene.carry(sam)
    scene.refuse('ahead')
    await scene.hear(sam)
    await refuseAgain(5)
    expect(sam.replacements).toBe(1)
    await scene.later(0)
    expect(scene.request(sam)?.request).toBeNull()
    await scene.answer(sam)
    expect(sam.replacements).toBe(2)
    expect(shown(sam)).toBe('baEen tekst.')
    // And after it as well.
    await refuseAgain(1)
    await scene.later(1_999)
    expect(scene.request(sam)).toBeUndefined()
  })

  it('because its client id belongs to someone else does not make their work its own', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    const other = new Y.Doc()
    Y.applyUpdate(other, world.server.bytes)
    other.clientID = sam.client.doc.clientID
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    scene.refuse('client-id')
    await scene.hear(sam)
    await scene.later(0)
    await scene.answer(sam)
    other.getText(`t:${TEXT}`).insert(10, ' van een ander')
    await scene.tell(sam, { type: 'update', lineage: 'lineage 1', update: Y.encodeStateAsUpdate(other) })
    expect(shown(sam)).toBe('aEen tekst. van een ander')
  })

  it('makes a page forget what it heard during an open', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    const kim = world.visit('kim', [TEXT])
    world.connect(kim)
    await scene.hear(kim)
    await scene.later(0)
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    scene.refuse('update-refused')
    await scene.hear(kim)
    await scene.answer(kim)
    expect(shown(kim)).toBe('Een tekst.')
  })
})

describe('pages whose work builds on each other', () => {
  /** Sam, Noor and Sam again typed right behind each other, and the server that heard it is gone. */
  async function together(): Promise<Scene> {
    const scene = await Scene.open()
    const { sam, noor, world, room } = scene
    for (const [page, other, letter] of [
      [sam, noor, 'a'],
      [noor, sam, 'b'],
      [sam, noor, 'c'],
    ] as const) {
      page.type(TEXT, 'abc'.indexOf(letter), letter)
      await scene.later(100)
      await scene.carry(page)
      await scene.hear(other)
    }
    await world.crash(room)
    return scene
  }

  it('each send first what fits on what is stored', async () => {
    const scene = await together()
    const { sam, noor, world } = scene
    await scene.later(0)
    await scene.answer(sam)
    expect(scene.stored).toBe('aEen tekst.')
    expect(sam.client.status.saved).toBe(false)
    const replaced = [sam, noor].map(({ replacements }) => replacements)
    await world.pass(6)
    expect(scene.stored).toBe('abcEen tekst.')
    expect([sam, noor].map(({ client }) => client.status.saved)).toEqual([true, true])
    expect([sam, noor].map(({ replacements }) => replacements)).toEqual(replaced)
    expect(world.server.gaps).toBe(0)
  })

  it('do so too when it lay in the storage', async () => {
    const scene = await together()
    const { sam, noor, world } = scene
    sam.client.keep()
    const [work] = readKept(sam.storage.text, Infinity).works
    expect(work?.updates).toHaveLength(2)
    sam.kill()
    const next = await world.visit('sam', [TEXT], sam.storage)
    await scene.later(0)
    await scene.answer(next)
    await scene.later(0)
    await scene.answer(next)
    expect(scene.stored).toBe('aEen tekst.')
    await world.pass(6)
    expect(scene.stored).toBe('abcEen tekst.')
    expect(noor.replacements).toBe(1)
  })

  it('leave with what fits, and with all of it for when the rest is there', async () => {
    const scene = await together()
    const { sam, noor, world } = scene
    const [first, all, ...more] = sam.end()
    expect(more).toEqual([])
    world.arrive(first as Travelling)
    expect(scene.stored).toBe('aEen tekst.')
    await scene.later(5_000)
    await world.pass(4)
    expect(noor.client.status.saved).toBe(true)
    world.arrive(all as Travelling)
    expect(scene.stored).toBe('abcEen tekst.')
  })
})

describe('a page that builds on what a colleague never stored', () => {
  const setUp = async (): Promise<Scene> => {
    const scene = await Scene.open()
    const { sam, noor, world, room } = scene
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    noor.type(TEXT, 1, 'b')
    await scene.carry(noor)
    await world.crash(room)
    sam.kill()
    return scene
  }

  it('writes its own anew after ten seconds, also when it reloads in the meantime', async () => {
    const scene = await setUp()
    const { world } = scene
    let page = scene.noor
    for (let turn = 0; turn < 3; turn++) {
      await world.pass(4)
      expect(scene.stored).toBe('Een tekst.')
      page.end()
      page = world.visit('noor', [TEXT], page.storage)
    }
    await world.pass(4)
    expect(scene.stored).toBe('bEen tekst.')
    expect(page.client.status.saved).toBe(true)
  })

  it('leaves out what does not go in when it reloads after a refusal', async () => {
    const scene = await Scene.open()
    const { noor, world } = scene
    await scene.tell(noor, { type: 'update', lineage: 'lineage 1', update: MISFIT })
    noor.type(TEXT, 0, 'b')
    await scene.carry(noor)
    scene.refuse('update-refused')
    await scene.hear(noor)
    noor.end()
    const next = world.visit('noor', [TEXT], noor.storage)
    await world.pass(15)
    expect(shown(next)).toBe('bEen tekst.')
    expect(scene.stored).toBe('bEen tekst.')
  })
})

describe('a pull that is faster than the word that a text was dropped', () => {
  /** What Sam typed in a row is stored after someone else removed the row and added it again. */
  const setUp = async (...typed: string[]): Promise<Scene> => {
    const scene = await Scene.open()
    const { sam, world } = scene
    for (const letters of typed) {
      sam.type(ROW_TEXT, 0, letters)
      await scene.later(100)
    }
    await scene.carry(sam)
    world.server.write((doc) => removeInstance(doc, '2.1', 1))
    return scene
  }
  const pull = async (scene: Scene): Promise<void> => {
    scene.sam.client.pull()
    await scene.later(0)
    await scene.answer(scene.sam)
  }

  it.each([
    ['is empty', ''],
    ['has text of someone else', 'van noor'],
  ])('puts the text on the list when the row is there again and %s', async (_what, theirs) => {
    const scene = await setUp('van sam ')
    const { sam, world, room } = scene
    room.flush()
    world.server.write((doc) => {
      addInstance(doc, '2.1', 1)
      setText(doc, ROW_TEXT, theirs)
    })
    await pull(scene)
    expect(sam.editors.get(ROW_TEXT)?.value).toBe(theirs)
    await scene.hear(sam)
    expect(sam.list).toMatchObject([{ reason: 'gone', entry: { address: ROW_TEXT, mine: text('van sam uitleg') } }])
    await world.quiet()
    expect(sam.list).toHaveLength(1)
    expect(sam.client.status.saved).toBe(true)
  })

  it('does so once for two messages', async () => {
    const scene = await setUp('een ', 'twee ')
    const { sam, world, room } = scene
    room.flush()
    world.server.write((doc) => addInstance(doc, '2.1', 1))
    await pull(scene)
    await scene.hear(sam)
    expect(sam.list).toMatchObject([{ reason: 'gone', entry: { mine: text('twee een uitleg') } }])
  })

  it('keeps in the row what is typed there after the pull', async () => {
    const scene = await setUp('van sam ')
    const { sam, world, room } = scene
    room.flush()
    world.server.write((doc) => addInstance(doc, '2.1', 1))
    await pull(scene)
    sam.type(ROW_TEXT, 0, 'nieuw')
    await scene.hear(sam)
    expect(sam.list).toMatchObject([{ reason: 'gone', entry: { mine: text('van sam uitleg') } }])
    expect(sam.client.unsentWork()).toMatchObject([{ address: ROW_TEXT, mine: text('nieuw') }])
    await world.quiet()
    expect(world.server.text(ROW_TEXT)).toBe('nieuw')
    expect(sam.list).toHaveLength(1)
  })

  it('says nothing of a text that was not dropped', async () => {
    const scene = await setUp('van sam ')
    const { sam, world, room } = scene
    world.server.write((doc) => addInstance(doc, '2.1', 1))
    room.flush()
    await pull(scene)
    await scene.hear(sam)
    // What happens to it from here on is no work of this page any more.
    world.server.write((doc) => removeInstance(doc, '2.1', 1))
    await world.quiet()
    expect(sam.list).toEqual([])
  })
})

describe('a row that a colleague removes, which is not stored yet', () => {
  /** Kim typed in it as well, and that is stored. Sam knows that, and types on. Noor did not know it. */
  const setUp = async (): Promise<[Scene, Page]> => {
    const scene = await Scene.open()
    const { sam, noor, world, room } = scene
    const kim = await world.page('kim', [TEXT, ROW_TEXT])
    await world.pass(12)
    removeInstance(noor.client.doc, '2.1', 1)
    await scene.later(0)
    kim.type(ROW_TEXT, 0, 'kim ')
    await scene.carry(kim)
    room.flush()
    await scene.hear(sam)
    sam.type(ROW_TEXT, 0, 'sam ')
    await scene.carry(noor)
    await scene.hear(sam)
    return [scene, kim]
  }
  const listed = [{ reason: 'gone', entry: { address: ROW_TEXT, mine: { value: expect.stringContaining('sam ') } } }]

  it.each(['stays', 'reloads'])('leaves the text of others alone when that is refused and the page %s', async (how) => {
    const [scene, kim] = await setUp()
    let { sam } = scene
    if (how === 'reloads') {
      sam.end()
      sam = scene.world.visit('sam', [TEXT, ROW_TEXT], sam.storage)
      await scene.later(0)
      await scene.answer(sam)
    }
    expect(sam.list).toMatchObject(listed)
    scene.refuse('update-refused')
    await scene.world.quiet()
    expect(scene.world.server.text(ROW_TEXT)).toContain('kim uitleg')
    expect(sam.list).toMatchObject(listed)
    expect(kim.list).toEqual([])
  })

  it('leaves nothing behind when that is stored', async () => {
    const [scene, kim] = await setUp()
    const { sam, noor, world } = scene
    // Past the look that follows on what is not stored after ten seconds.
    await world.pass(15)
    expect(sam.list).toMatchObject(listed)
    expect(kim.list).toEqual([])
    for (const { client } of [sam, noor, kim]) expect(rawText(client.doc, ROW_TEXT)).toBe('')
    expect(world.server.text(ROW_TEXT)).toBe('')
  })
})

describe('a wait after requests that failed', () => {
  const failing = async (answer: Travelling['answer'] | null): Promise<Scene> => {
    const scene = await Scene.open()
    const { noor, world } = scene
    await scene.tell(noor, { type: 'closed' })
    noor.type(TEXT, 0, 'a')
    for (let time = 0; time < 3; time++) {
      await scene.later(15_000)
      await world.lose(scene.request(noor) as Travelling)
    }
    if (answer !== null) {
      await scene.later(45_000)
      Object.assign(scene.request(noor) as Travelling, { answer })
      await scene.answer(noor)
    }
    expect(noor.client.status.failures).toBe(answer === null ? 3 : 0)
    return scene
  }

  it('ends when the road opens', async () => {
    const scene = await failing(null)
    await scene.later(1_000)
    expect(scene.request(scene.noor)).toBeUndefined()
    await scene.tell(scene.noor, { type: 'opened' })
    await scene.later(0)
    await scene.answer(scene.noor)
    await scene.world.pass(2)
    expect(scene.stored).toBe('aEen tekst.')
  })

  it('goes on when the server asked for it', async () => {
    const scene = await failing({ status: 'busy', afterMs: 20_000 })
    await scene.tell(scene.noor, { type: 'opened' })
    await scene.later(19_000)
    expect(scene.request(scene.noor)).toBeUndefined()
    await scene.later(1_000)
    expect(scene.request(scene.noor)).toBeDefined()
  })
})

describe('starting over', () => {
  it('for work of a colleague that keeps being refused happens once in ten seconds, and typing goes on', async () => {
    const scene = await Scene.open()
    const { noor, world } = scene
    const { replacements } = noor
    for (let second = 0; second < 30; second++) {
      await scene.tell(noor, { type: 'again' })
      noor.type(TEXT, 0, 'x')
      await world.pass(1)
    }
    expect(noor.replacements - replacements).toBe(3)
    expect(scene.stored).toBe(`${'x'.repeat(30)}Een tekst.`)
    expect(noor.checked).toEqual([])
  })

  it('waits for the answers to what is under way', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    noor.type(TEXT, 10, 'b')
    await scene.carry(noor)
    await scene.tell(noor, { type: 'again' })
    await scene.later(1_000)
    expect(scene.request(noor)).toBeUndefined()
    scene.room.flush()
    await scene.hear(noor)
    await scene.later(0)
    expect(scene.request(noor)?.request).toBeNull()
    await scene.answer(noor)
    expect(shown(noor)).toBe('Een tekst.b')
    expect(noor.checked).toEqual([])
    expect(sam.replacements).toBe(1)
  })

  it('waits until a server can store nothing more of what it gave no answer about', async () => {
    const scene = await Scene.open()
    const { noor, world } = scene
    noor.type(TEXT, 0, 'a')
    await scene.later(0)
    await scene.later(3_000)
    noor.type(TEXT, 0, 'b')
    await scene.later(0)
    await scene.tell(noor, { type: 'again' })
    await scene.later(2_000)
    expect(scene.request(noor)).toBeUndefined()
    await scene.later(2_999)
    expect(scene.request(noor)).toBeUndefined()
    await scene.later(1)
    expect(scene.request(noor)?.request).toBeNull()
    // Someone who logs in again, or comes back to the page, does not wait.
    noor.type(TEXT, 0, 'c')
    noor.client.open()
    await scene.later(0)
    expect(world.requests.filter(({ page, request }) => page === noor && request === null)).toHaveLength(2)
  })
})

describe('work that is refused in a request while a server still holds it', () => {
  /** What a page typed waits in the queue of a server, and the page has lost its connection. */
  const setUp = async (): Promise<Scene> => {
    const scene = await Scene.open()
    const { noor, world } = scene
    noor.type(TEXT, 0, 'a')
    await scene.carry(noor)
    await world.cut(noor)
    return scene
  }
  const refuse = async (scene: Scene, page: Page): Promise<void> => {
    await scene.later(0)
    const travelling = scene.request(page) as Travelling
    expect(travelling.request?.update).toBeDefined()
    travelling.answer = { status: 'refused', problem: 'too-large' }
    await scene.world.deliver(travelling)
  }
  const reload = async ({ world }: Scene, page: Page): Promise<Page> => {
    page.end()
    const next = world.visit(page.user, [TEXT], page.storage)
    await world.clock.advance(0)
    return next
  }

  it.each(['never', 'before it is refused', 'after it is refused'])(
    'is not written again before that server stored it, when the page reloads %s',
    async (when) => {
      const scene = await setUp()
      let page = scene.noor
      if (when === 'before it is refused') {
        page = await reload(scene, page)
        // Nothing was refused yet, so the document does not wait.
        await scene.answer(page)
      }
      await refuse(scene, page)
      if (when === 'after it is refused') page = await reload(scene, page)
      await scene.later(4_000)
      expect(scene.request(page)).toBeUndefined()
      scene.room.flush()
      await scene.later(1_000)
      await scene.answer(page)
      expect(shown(page)).toBe('aEen tekst.')
      await scene.world.pass(5)
      expect(scene.stored).toBe('aEen tekst.')
      expect(page.checked).toEqual([])
    },
  )

  it('is written again five seconds after a reload when the clock was set back', async () => {
    const scene = await setUp()
    await refuse(scene, scene.noor)
    scene.world.clock.set(-3_600_000)
    const page = await reload(scene, scene.noor)
    await scene.later(4_999)
    expect(scene.request(page)).toBeUndefined()
    await scene.later(1)
    expect(scene.request(page)?.request).toBeNull()
  })
})

describe('a change over the road that is stored', () => {
  it('needs no more than its number', async () => {
    const scene = await Scene.open()
    const { sam } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    const n = scene.sent(sam)[0]?.message.n as number
    await scene.tell(sam, { type: 'stored', n: n + 1 })
    expect(sam.client.status.saved).toBe(false)
    await scene.tell(sam, { type: 'stored', n })
    expect(sam.client.status.saved).toBe(true)
    expect(Y.decodeStateVector(sam.client.position.vector)).toEqual(vectorOf(sam.client.doc))
  })
})

describe('own work that comes back over the next connection', () => {
  /** Sam works right behind what Noor typed. His road breaks and opens, and the server hands him his own message. */
  const comeBack = async (work: (sam: Page) => void): Promise<Scene> => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    noor.type(TEXT, 9, ' van noor')
    await scene.carry(noor)
    await scene.hear(sam)
    work(sam)
    await scene.later(100)
    await world.leaveBehind(sam)
    world.connect(sam)
    await scene.hear(sam)
    while (world.ghosts.length > 0) world.haunt(0)
    expect((sam.connection as Connection).down).toHaveLength(1)
    await scene.hear(sam)
    return scene
  }
  const works: [string, (sam: Page) => void, string][] = [
    ['text', (sam) => sam.type(TEXT, 18, ' en sam'), 'Een tekst en sam.'],
    ['a removal', (sam) => sam.type(TEXT, 0, '', 4), 'tekst.'],
    ['a removal in what a colleague typed', (sam) => sam.type(TEXT, 9, '', 4), 'Een tekst.'],
  ]

  it.each(works)('does not count as the work of a colleague: %s', async (_what, work) => {
    const scene = await comeBack(work)
    const { sam, noor } = scene
    expect(sam.client.status.saved).toBe(false)
    expect(sam.client.unsentWork()).toMatchObject([{ base: text('Een tekst van noor.'), mine: text(shown(sam) ?? '') }])
    scene.room.flush()
    await scene.world.pass(5)
    expect(scene.stored).toBe(shown(sam))
    expect(shown(noor)).toBe(shown(sam))
    expect(sam.client.status.saved).toBe(true)
    expect(sam.checked).toEqual([])
  })

  it.each(works)('stays when the work before it is not going to be stored: %s', async (_what, work, stored) => {
    const scene = await comeBack(work)
    const { sam, noor, world } = scene
    noor.end()
    await world.crash(scene.room)
    await world.pass(20)
    expect(scene.stored).toBe(stored)
    expect(shown(sam)).toBe(stored)
    expect(sam.client.status.saved).toBe(true)
  })

  it('is asked for when the update holds something this page does not have', async () => {
    const scene = await Scene.open()
    const { noor, world } = scene
    noor.type(TEXT, 0, 'noor: ')
    const other = new Y.Doc()
    other.clientID = noor.client.doc.clientID
    other.getText(`t:${TEXT}`).insert(0, 'iemand anders')
    const update = Y.encodeStateAsUpdate(other)
    await scene.tell(noor, { type: 'update', lineage: world.server.lineage, update })
    expect(shown(noor)).toBe('noor: Een tekst.')
    await scene.later(0)
    expect(scene.request(noor)?.request?.update).toBeUndefined()
    await world.pass(15)
    expect(scene.stored).toBe('noor: Een tekst.')
    expect(noor.replacements).toBe(1)
  })
})

describe('a removal two people made at the same time', () => {
  it('is stored when only one of them goes on', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    noor.type(TEXT, 0, '', 4)
    sam.type(TEXT, 0, '', 4)
    await scene.carry(noor)
    await scene.hear(sam)
    noor.end()
    await world.crash(scene.room)
    await world.pass(20)
    expect(scene.stored).toBe('tekst.')
    expect(sam.client.status.saved).toBe(true)
  })
})

describe('a connection', () => {
  it('that opens without a word that the one before it closed takes the work along', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    sam.type(TEXT, 0, '', 4)
    await scene.later(0)
    expect(scene.sent(sam)).toHaveLength(1)
    world.connect(sam)
    await scene.hear(sam)
    sam.type(TEXT, 0, 'x')
    await world.pass(3)
    expect(scene.stored).toBe('xtekst.')
    expect(sam.client.status.saved).toBe(true)
  })

  it('that opens and closes all the time makes a page look once in two seconds', async () => {
    const scene = await Scene.open()
    const { noor, world } = scene
    let looks = 0
    for (let time = 0; time < 100; time++) {
      await scene.tell(noor, { type: time % 2 === 0 ? 'opened' : 'closed' })
      await scene.later(100)
      if (scene.request(noor) === undefined) continue
      looks++
      await scene.answer(noor)
    }
    expect(looks).toBeLessThanOrEqual(6)
    expect(noor.replacements).toBe(1)
    await world.pass(20)
    expect(scene.request(noor)).toBeUndefined()
  })

  it('gives the next message its turn after a clock was set back while it waited', async () => {
    const scene = await Scene.open()
    const { sam, world } = scene
    sam.type(TEXT, 0, 'a')
    await scene.later(0)
    sam.type(TEXT, 0, 'b')
    world.clock.set(-3_600_000)
    await scene.later(100)
    expect(scene.sent(sam)).toHaveLength(1)
    await scene.later(100)
    expect(scene.sent(sam)).toHaveLength(2)
  })

  it('that opens just before a look is reason for another one, two seconds later', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    await scene.tell(noor, { type: 'closed' })
    await scene.later(0)
    await scene.answer(noor)
    await scene.later(1_900)
    // Handed on before Noor listened, and stored after her look.
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    ;(noor.connection as Connection).down.length = 0
    await scene.tell(noor, { type: 'opened' })
    await scene.later(100)
    await scene.answer(noor)
    scene.room.flush()
    await scene.later(2_000)
    await scene.answer(noor)
    expect(shown(noor)).toBe('aEen tekst.')
    await scene.later(60_000)
    expect(scene.request(noor)).toBeUndefined()
  })

  it('that cannot take a message leaves the work to a request, and its error comes out by itself', async () => {
    const world = new World(start)
    const page = await world.page('sam')
    const sent: unknown[] = []
    let hear: (event: RoadEvent) => void = () => {}
    const road = {
      maxBytes: 500,
      send: () => {
        throw new Error('geen verbinding')
      },
      listen: (listener: typeof hear) => void (hear = listener),
    }
    const client = new DocumentClient({
      transport: {
        road,
        open: () => Promise.resolve(world.server.open()),
        exchange: (request) => {
          sent.push(request.update)
          return Promise.resolve(world.server.exchange('sam', request, null))
        },
      },
      storage: new TabStorage(),
      clock: world.clock,
      randomId: () => world.nextId(),
      host: page,
    })
    client.open()
    await world.clock.advance(0)
    hear({ type: 'opened' })
    await world.clock.advance(3_000)
    sent.length = 0
    setText(client.doc, TEXT, 'Een andere tekst.')
    await expect(world.clock.advance(0)).rejects.toThrow('geen verbinding')
    await world.clock.advance(4_999)
    expect(sent).toEqual([])
    await world.clock.advance(1)
    expect(sent).toHaveLength(1)
    expect(client.status.saved).toBe(true)
    expect(world.server.text(TEXT)).toBe('Een andere tekst.')
  })
})

describe('a choice that waited too long', () => {
  it('gives way to what a colleague chose, also when that is not stored yet', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    noor.hasSession = false
    await world.cut(noor)
    noor.connection = null
    setValue(noor.client.doc, '0.1', 'van noor')
    await scene.later(12_000)
    setValue(sam.client.doc, '0.1', 'van sam')
    await scene.carry(sam)
    await scene.later(0)
    // Noor's page is on the road again, and hears of it before the server stores it.
    noor.hasSession = true
    world.requests = world.requests.filter(({ page }) => page !== noor)
    noor.client.open()
    world.connect(noor)
    const [part] = scene.room.queue
    await scene.later(0)
    await scene.answer(noor)
    await scene.tell(noor, { type: 'update', lineage: 'lineage 1', update: part?.message.update as Uint8Array })
    await world.pass(2)
    expect(noor.list).toMatchObject([
      { entry: { mine: { kind: 'value', value: 'van noor' } }, reason: 'changed', stored: { value: 'van sam' } },
    ])
    expect(noor.store.get('0.1')).toEqual({ kind: 'value', value: 'van sam' })
    await world.pass(15)
    expect(noor.client.status.saved).toBe(true)
    expect(world.server.values.map(({ to }) => to)).toEqual(['van sam'])
  })

  it('takes nothing along of what a colleague is typing', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    await scene.tell(noor, { type: 'closed' })
    await scene.later(0)
    await scene.answer(noor)
    setValue(noor.client.doc, '0.1', 'van noor')
    await scene.later(1_000)
    const write = scene.request(noor) as Travelling
    await scene.later(12_000)
    setValue(sam.client.doc, '0.1', 'van sam')
    await scene.carry(sam)
    scene.room.flush()
    sam.type(TEXT, 0, 'a')
    await scene.later(100)
    await scene.carry(sam)
    await scene.tell(noor, { type: 'opened' })
    await scene.hear(noor)
    await world.lose(write)
    await scene.later(5_000)
    await scene.answer(noor)
    await scene.later(0)
    await scene.answer(noor)
    expect(noor.list).toMatchObject([{ reason: 'changed', stored: { value: 'van sam' } }])
    expect(noor.replacements).toBe(2)
    expect(shown(noor)).toBe('aEen tekst.')
    expect(scene.stored).toBe('Een tekst.')
  })

  it('gives way once to the choice of a colleague that waits just as long', async () => {
    const scene = await Scene.open()
    const { sam, noor, world } = scene
    const pages = [sam, noor]
    for (const page of pages) setValue(page.client.doc, '0.1', `van ${page.user}`)
    for (const page of pages) await scene.carry(page)
    scene.room.queue = []
    await scene.later(4_000)
    for (const page of pages) await scene.hear(page)
    await scene.later(1_500)
    for (const page of pages) await world.lose(scene.request(page) as Travelling)
    for (let turn = 0; turn < 40; turn++) {
      await scene.later(500)
      for (const page of pages) if (scene.request(page) !== undefined) await scene.answer(page)
    }
    for (const page of pages) expect(page.replacements).toBeLessThanOrEqual(3)
    for (const page of pages) expect(page.list).toMatchObject([{ reason: 'changed', entry: { address: '0.1' } }])
    for (const page of pages) expect(page.client.status.saved).toBe(true)
  })
})

describe('a page that went away', () => {
  it('takes nothing in, and goes on over the same road when it comes back', async () => {
    const scene = await Scene.open()
    const { sam, noor } = scene
    noor.client.leave()
    sam.type(TEXT, 0, 'a')
    await scene.carry(sam)
    await scene.hear(noor)
    expect(shown(noor)).toBe('Een tekst.')
    scene.room.flush()
    noor.client.open()
    await scene.later(0)
    await scene.answer(noor)
    expect(shown(noor)).toBe('aEen tekst.')
    noor.type(TEXT, 0, 'b')
    await scene.later(0)
    expect(scene.sent(noor)).toHaveLength(1)
  })

  it('does not wait for an answer from before that', async () => {
    const scene = await Scene.open()
    const { noor } = scene
    noor.type(TEXT, 0, 'b')
    await scene.later(0)
    noor.client.leave()
    noor.client.open()
    await scene.later(0)
    await scene.answer(noor)
    expect(shown(noor)).toBe('bEen tekst.')
    expect(noor.replacements).toBe(2)
  })
})

describe('text of a colleague that was not stored when the document was built anew', () => {
  it.each([
    ['in the same page', false, false],
    ['on the next page', true, false],
    ['on the next page, from a storage that had no room for the updates', true, true],
  ])('stays when the host sets aside what was put back around it, %s', async (_name, isNext, isTight) => {
    const scene = await Scene.open()
    const { noor, world } = scene
    let { sam } = scene
    noor.type(TEXT, 'Een tekst.'.length, ' ')
    await world.pass(2)
    const at = 'Een tekst. '.length
    noor.type(TEXT, at, 'werk')
    await scene.carry(noor)
    await scene.hear(sam)
    sam.type(TEXT, at, 'ver')
    sam.type(TEXT, at + 'verwerk'.length, 'en')
    await scene.later(1_000)
    await scene.carry(sam)
    await scene.hear(noor)
    expect(shown(noor)).toBe('Een tekst. verwerken')
    await world.crash(scene.room)
    world.server.rebuild()
    if (isNext) {
      sam.client.keep()
      const { works } = readKept(sam.storage.text, Infinity)
      if (isTight) sam.storage.room = JSON.stringify(works.flatMap(({ entries }) => entries)).length + 200
      sam.client.keep()
      sam.kill()
      sam.storage.room = Infinity
      sam = world.visit('sam', [TEXT, ROW_TEXT], sam.storage)
    }
    sam.client.retry()
    for (let turn = 0; turn < 60 && !scene.stored.includes('verwerken'); turn++) {
      await scene.later(500)
      if (scene.request(sam) !== undefined) await scene.answer(sam)
    }
    noor.client.retry()
    await world.quiet()
    expect(scene.stored).toBe('Een tekst. verwerken')
    sam.client.setAside({ address: TEXT, reason: 'hidden' })
    await world.quiet()
    expect(scene.stored).toBe('Een tekst. verwerken')
    expect(sam.list).toEqual([])
  })
})
