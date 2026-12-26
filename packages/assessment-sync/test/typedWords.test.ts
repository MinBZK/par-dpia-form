import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { diffTextAt } from '../src/diff.js'
import { rebaseText } from '../src/rebase.js'
import { repetitive } from './helpers/arbitraries.js'
import { holds } from './helpers/property.js'
import { exchange, replicaOf } from './helpers/replicas.js'
import { OLD, Typist, betweenItems, edit, keptWords, numbered, oldText, timesIn } from './helpers/typist.js'

/** Write an edit into the text of a document. */
function write(doc: Y.Doc, after: string, caret: number): void {
  const text = doc.getText()
  doc.transact(() => {
    for (const { from, to, insert } of diffTextAt(text.toString(), after, caret).reverse()) {
      text.delete(from, to - from)
      text.insert(from, insert)
    }
  })
  expect(text.toString()).toBe(after)
}

const round = fc.tuple(fc.array(edit, { maxLength: 2 }), fc.array(edit, { maxLength: 2 }))

describe.each([[[2, 3]], [[3, 2]]] as [[number, number]][])('two people in one text, client ids %j', (ids) => {
  it('every word somebody typed stands there whole and once, and no other word is lost', () =>
    holds(
      fc.property(oldText, fc.array(round, { minLength: 1, maxLength: 3 }), (start, rounds) => {
        const origin = new Y.Doc()
        origin.clientID = 1
        origin.getText().insert(0, start)
        const docs = [replicaOf(origin, ids[0]), replicaOf(origin, ids[1])] as const
        const people = [new Typist(0), new Typist(1)] as const
        for (const edits of rounds) {
          const before = docs[0].getText().toString()
          for (const who of [0, 1] as const) {
            for (const one of edits[who]) {
              const { text, caret } = people[who].edit(docs[who].getText().toString(), one)
              write(docs[who], text, caret)
            }
          }
          const kept = keptWords(before, docs[0].getText().toString(), docs[1].getText().toString())
          exchange(...docs)
          const result = docs[0].getText().toString()
          expect(docs[1].getText().toString()).toBe(result)
          for (const word of [...people[0].typed, ...people[1].typed]) {
            expect({ word, times: timesIn(result, word) }).toEqual({ word, times: 1 })
          }
          for (const word of kept) expect({ word, times: timesIn(result, word) }).not.toEqual({ word, times: 0 })
        }
      }),
      10,
    ))

  const items = fc.uniqueArray(fc.constantFrom<string>('a', 'ja', 'nee', 'naam', 'adres', 'inkomen', 'de foto'), {
    minLength: 2,
  })
  const list = fc.record({
    items,
    between: betweenItems,
    first: fc.integer({ min: 1, max: 12 }),
    enter: fc.nat(),
    at: fc.nat(),
    place: fc.nat(),
    removes: fc.boolean(),
  })

  it('Enter in a numbered list leaves what a colleague types or removes to the item it was in', () =>
    holds(
      fc.property(list, ({ items, between, first, enter, at, place, removes }) => {
        const lines = items.map((item, index) => `${first + index}. ${item}`)
        const item = enter % (items.length - 1)
        const caret = lines.slice(0, item + 1).join(between).length
        const start = lines.join(between)
        const mark = `${between}${first + item + 1}. `
        const entered = numbered(start.slice(0, caret) + mark + start.slice(caret), caret + mark.length)

        const words = items[at % items.length] as string
        const inItem = place % (words.length + 1)
        const [head, tail] = removes ? ['', ''] : [`${words.slice(0, inItem)} erbij `, words.slice(inItem)]
        const theirs = lines.with(at % items.length, `${first + (at % items.length)}. ${head}${tail}`)
        const caretThere = theirs.slice(0, (at % items.length) + 1).join(between).length - tail.length

        const origin = new Y.Doc()
        origin.clientID = 1
        origin.getText().insert(0, start)
        const [anna, bram] = [replicaOf(origin, ids[0]), replicaOf(origin, ids[1])]
        write(anna, entered.text, entered.caret)
        write(bram, theirs.join(between), caretThere)
        exchange(anna, bram)
        const expected = items.with(at % items.length, head + tail).toSpliced(item + 1, 0, '')
        const { text } = numbered(expected.map((text) => `${first}. ${text}`).join(between), 0)
        expect(anna.getText().toString()).toBe(text)
      }),
      10,
    ))
})

describe('rebaseText (T3)', () => {
  const edits = fc.array(edit, { maxLength: 4 })

  it('holds every word either side typed whole and once, and loses no other word', () =>
    holds(
      fc.property(oldText, edits, edits, (base, minesteps, theirsteps) => {
        const [me, them] = [new Typist(0), new Typist(1)]
        const mine = minesteps.reduce((text, one) => me.edit(text, one, true).text, base)
        const theirs = theirsteps.reduce((text, one) => them.edit(text, one, true).text, base)
        const result = rebaseText(base, mine, theirs)
        for (const word of [...me.typed, ...them.typed]) {
          expect({ word, times: timesIn(result, word) }).toEqual({ word, times: 1 })
        }
        for (const word of keptWords(base, mine, theirs)) {
          expect({ word, times: timesIn(result, word) }).not.toEqual({ word, times: 0 })
        }
      }),
      30,
    ))

  const grown = fc.record({
    old: fc.shuffledSubarray(OLD, { minLength: 1 }),
    at: fc.nat(),
    behind: fc.boolean(),
    grow: fc.constantFrom(
      (word: string) => `${word}lijk`,
      (word: string) => `on${word}`,
    ),
    from: fc.nat(),
    size: fc.nat(),
    instead: fc.constantFrom<string[]>([], ['burgers']),
  })

  it('keeps a new word whole that begins or ends like the word beside it', () =>
    holds(
      fc.property(grown, ({ old, at, behind, grow, from, size, instead }) => {
        const place = at % old.length
        const word = grow(old[place] as string)
        const mine = old.toSpliced(place + Number(behind), 0, word)
        const theirs = old.toSpliced(from % old.length, size % (old.length + 1), ...instead)
        const result = rebaseText(old.join(' '), mine.join(' '), theirs.join(' '))
        expect({ word, times: timesIn(result, word) }).toEqual({ word, times: 1 })
      }),
      10,
    ))

  it('gives well-formed text for any three', () =>
    holds(
      fc.property(repetitive, repetitive, repetitive, (base, mine, theirs) => {
        const result = rebaseText(base, mine, theirs)
        expect(result.isWellFormed()).toBe(true)
        if (mine === base) expect(result).toBe(theirs)
        if (theirs === base || theirs === mine) expect(result).toBe(mine)
      }),
      30,
    ))
})
