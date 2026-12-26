// The queue of an assessment is stored with the updates of one author
// together, in an order in which they could have come in.
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { settingsFrom } from '../../../packages/assessment-sync/test/helpers/property.js'
import { inspectUpdate } from '../src/documents/browserUpdate.js'
import { byAuthor } from '../src/live/byAuthor.js'
import { updateOf } from './helpers/documentClient.js'

interface Part {
  userId: string
  name: string
  update: ReturnType<typeof inspectUpdate>
}

// People in one document, each with a page of their own.
function room(...names: string[]) {
  const start = new Y.Doc()
  start.clientID = 1
  start.getText('t:4').insert(0, 'Een tekst die er al stond.')
  const first = Y.encodeStateAsUpdate(start)
  const pages = names.map((userId, n) => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, first)
    doc.clientID = 100_000 + n
    return { userId, doc }
  })
  const parts: Part[] = []
  return {
    first,
    pages,
    parts,
    write(who: number, change: (doc: Y.Doc) => void, seenByOthers = true) {
      const { userId, doc } = pages[who]
      const bytes = updateOf(doc, change)
      parts.push({ userId, name: `${userId}${parts.length}`, update: inspectUpdate(bytes) })
      if (seenByOthers) for (const page of pages) if (page.doc !== doc) Y.applyUpdate(page.doc, bytes)
    },
  }
}

const type = (at: number, text: string) => (doc: Y.Doc) => { doc.getText('t:4').insert(at, text) }
const namesOf = (parts: Part[]) => parts.map(({ name }) => name).join(' ')
const turns = (parts: Part[]) => parts.filter(({ userId }, n) => userId !== parts[n - 1]?.userId).length

function stored(first: Uint8Array, parts: Part[]) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, first)
  for (const { update } of parts) {
    Y.applyUpdate(doc, update.update)
    // Nothing waits for something that comes after it.
    expect(doc.store.pendingStructs).toBeNull()
    expect(doc.store.pendingDs).toBeNull()
  }
  return { text: doc.getText('t:4').toString(), answers: doc.getMap('answers').toJSON() }
}

describe('the updates of one author', () => {
  it('come together when two people type in turn, each in their own place', () => {
    const { parts, write } = room('a', 'b')
    for (let n = 0; n < 4; n++) {
      write(0, type(3 + n, 'x'))
      write(1, doc => doc.getText('t:4').insert(doc.getText('t:4').length, 'y'))
    }
    expect(namesOf(byAuthor(parts))).toBe('a0 a2 a4 a6 b1 b3 b5 b7')
  })

  it('stay behind what they build on', () => {
    const { parts, write } = room('a', 'b')
    write(0, type(3, 'x'))
    write(1, type(4, 'y'))
    write(0, type(5, 'x'))
    write(1, type(20, 'z'))
    write(0, type(0, '!'))
    // The second x stands behind the y, and what a page does later goes on from what it did before.
    expect(namesOf(byAuthor(parts))).toBe('a0 b1 b3 a2 a4')
  })

  it('stay behind the text that they take away', () => {
    const { parts, write } = room('a', 'b')
    write(0, type(3, 'x'))
    write(1, type(20, 'yyy'))
    write(0, doc => doc.getText('t:4').delete(21, 1))
    write(0, type(0, '!'))
    // What only takes away has no place of its own, so the next one does not wait for it.
    expect(namesOf(byAuthor(parts))).toBe('a0 a3 b1 a2')
  })

  it('of two pages of one person count as those of one author', () => {
    const { parts, write } = room('a', 'b', 'a')
    write(0, type(3, 'x'), false)
    write(1, type(9, 'y'), false)
    write(2, type(12, 'z'), false)
    expect(namesOf(byAuthor(parts))).toBe('a0 a2 b1')
  })

  it('lead to the same document in any order that this makes', async () => {
    const people = ['a', 'b', 'c']
    const step = fc.record({
      who: fc.nat({ max: 2 }),
      what: fc.constantFrom('type', 'remove', 'value'),
      at: fc.double({ min: 0, max: 1, noNaN: true }),
      isSeen: fc.boolean(),
    })
    let fewer = 0
    await fc.assert(fc.property(fc.array(step, { maxLength: 25 }), (steps) => {
      const { first, pages, parts, write } = room(...people)
      const unseen: Part[] = []
      for (const [n, { who, what, at, isSeen }] of steps.entries()) {
        write(who, (doc) => {
          const text = doc.getText('t:4')
          const from = Math.floor(at * text.length)
          if (what === 'type') text.insert(from, 'abc')
          else if (what === 'remove') text.delete(from, Math.min(4, text.length - from))
          else doc.getMap('answers').set('1.1', { v: n })
        }, false)
        unseen.push(parts.at(-1)!)
        // Everybody sees what was handed on, in the order in which it came in.
        if (isSeen) for (const { update } of unseen.splice(0)) for (const { doc } of pages) Y.applyUpdate(doc, update.update)
      }
      const together = byAuthor(parts)
      expect([...together].sort((x, y) => parts.indexOf(x) - parts.indexOf(y))).toEqual(parts)
      expect(stored(first, together)).toEqual(stored(first, parts))
      expect(turns(together)).toBeLessThanOrEqual(turns(parts))
      if (turns(together) < turns(parts)) fewer++
    }), settingsFrom(process.env))
    expect(fewer).toBeGreaterThan(0)
  })
})
