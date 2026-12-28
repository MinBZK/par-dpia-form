import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { createTypedValues } from '../../src/documents/typedValues'

/** Two tabs that see nothing of each other until `meet`. */
function twoTabs(first = 1, second = 2) {
  const tab = (id: number) => {
    const doc = new Y.Doc()
    doc.clientID = id
    const typed = createTypedValues<string>()
    const value = () => doc.getMap('answers').get('1') as string
    return {
      doc, value,
      write: (text: string) => {
        doc.getMap('answers').set('1', text)
        typed.wrote(doc, '1', text)
      },
      overtaken: () => typed.overtakenAt(doc, '1'),
      forget: typed.forget,
    }
  }
  return { a: tab(first), b: tab(second) }
}

it('gives the value that gave way to the tab that wrote it, once', () => {
  const { a, b } = twoTabs()
  a.write('Van a')
  b.write('Van b')
  const [ofA, ofB] = [Y.encodeStateAsUpdate(a.doc), Y.encodeStateAsUpdate(b.doc)]
  Y.applyUpdate(a.doc, ofB)
  Y.applyUpdate(b.doc, ofA)
  expect(a.value()).toBe('Van b')
  expect(b.overtaken()).toBeUndefined()
  expect(a.overtaken()).toBe('Van a')
  expect(a.overtaken()).toBeUndefined()
})

it('says nothing when the other saw it first', () => {
  const { a, b } = twoTabs()
  a.write('Van a')
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc))
  b.write('Daarna')
  b.write('Daarna van b')
  b.write('Daarna van b nog iets')
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
  expect(a.value()).toBe('Daarna van b nog iets')
  expect(a.overtaken()).toBeUndefined()
})

it('knows it after several values of both', () => {
  const { a, b } = twoTabs()
  a.write('Voor iedereen')
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc))
  for (const text of ['J', 'Ja', 'Jan']) a.write(text)
  for (const text of ['P', 'Pi', 'Pia']) b.write(text)
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
  expect(a.value()).toBe('Pia')
  expect(a.overtaken()).toBe('Jan')
})

it('goes on for a value that stays after it met another', () => {
  const [low, high] = [twoTabs(5, 3), twoTabs(5, 9)]
  low.a.write('Van a')
  low.b.write('Verliest')
  Y.applyUpdate(low.a.doc, Y.encodeStateAsUpdate(low.b.doc))
  expect(low.a.value()).toBe('Van a')
  expect(low.a.overtaken()).toBeUndefined()
  high.b.write('Wint')
  Y.applyUpdate(low.a.doc, Y.encodeStateAsUpdate(high.b.doc))
  expect(low.a.value()).toBe('Wint')
  expect(low.a.overtaken()).toBe('Van a')
})

it('says nothing about what it did not write, or what is gone', () => {
  const { a, b } = twoTabs()
  b.write('Van b')
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc))
  expect(a.overtaken()).toBeUndefined()
  b.forget()
  a.write('Van a')
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc))
  expect(b.overtaken()).toBeUndefined()
})
