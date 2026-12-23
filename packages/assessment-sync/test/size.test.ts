import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { answerText } from '../src/layout.js'
import { applyStateToDoc, docFromState } from '../src/translate.js'
import { setText, setValue } from '../src/write.js'
import { answer, isText, stateOf } from './helpers/states.js'

// The README names these numbers. They depend on how Yjs stores what was
// replaced or deleted, so a Yjs upgrade that changes that fails here first.

const MB = 1024 * 1024
const image = (n: number, bytes: number): { data: string; title: string } => ({
  data: `data:image/png;base64,${String(n).padStart(8, '0')}${'A'.repeat(bytes)}`,
  title: 'Gegevensstromen',
})
const size = (doc: Y.Doc): number => Y.encodeStateAsUpdate(doc).length

const updatesOf = (doc: Y.Doc): number[] => {
  const sizes: number[] = []
  doc.on('update', (update: Uint8Array) => sizes.push(update.length))
  return sizes
}

describe('what the document costs', () => {
  it('a replaced image leaves nothing behind: 20 replacements of 2 MB stay 2 MB', () => {
    const doc = docFromState(stateOf({ '0.4': answer(image(0, 2 * MB)) }), { isText })
    const once = size(doc)
    for (let n = 1; n <= 20; n++) setValue(doc, '0.4', image(n, 2 * MB))
    expect(size(doc)).toBeLessThan(once + 100)
  })

  it('without garbage collection every replaced image stays in the document', () => {
    const doc = new Y.Doc({ gc: false })
    applyStateToDoc(doc, stateOf({ '0.4': answer(image(0, 100_000)) }), { isText })
    for (let n = 1; n <= 20; n++) setValue(doc, '0.4', image(n, 100_000))
    expect(size(doc)).toBeGreaterThan(21 * 100_000)
  })

  it('an image is one value: changing its title sends the whole image again', () => {
    const doc = docFromState(stateOf({ '0.4': answer(image(0, 2 * MB)) }), { isText })
    const updates = updatesOf(doc)
    setValue(doc, '0.4', { ...image(0, 2 * MB), title: 'Gegevensstromen, versie 2' })
    expect(updates).toHaveLength(1)
    expect(updates[0]).toBeGreaterThan(2 * MB)
  })

  it('one typed character in a long text is an update of a few dozen bytes, also when it arrives as a state', () => {
    const long = 'De verwerking is noodzakelijk voor de vervulling van een taak van algemeen belang. '.repeat(100)
    const doc = docFromState(stateOf({ '9.1': answer(long) }), { isText })
    const updates = updatesOf(doc)
    const typed = `${long.slice(0, 4000)}x${long.slice(4000)}`
    expect(applyStateToDoc(doc, stateOf({ '9.1': answer(typed) }), { isText })).toBe(1)
    setText(doc, '9.1', `${typed.slice(0, 5000)}y${typed.slice(5000)}`)
    expect(updates).toHaveLength(2)
    expect(Math.max(...updates)).toBeLessThan(40)
  })

  it('typing costs about a byte per character', () => {
    const doc = docFromState(stateOf({ '9.1': answer('') }), { isText })
    const empty = size(doc)
    let text = ''
    for (let n = 0; n < 2000; n++) {
      text += 'abcdefghij'[n % 10]
      setText(doc, '9.1', text)
    }
    expect(answerText(doc, '9.1').length).toBe(2000)
    expect(size(doc) - empty).toBeLessThan(2100)
  })

  it('text that was typed and deleted again leaves a few bytes', () => {
    const doc = docFromState(stateOf({ '9.1': answer('') }), { isText })
    const empty = size(doc)
    setText(doc, '9.1', 'Een alinea die later weer wordt weggehaald. '.repeat(200))
    setText(doc, '9.1', '')
    expect(size(doc) - empty).toBeLessThan(30)
  })

  it('a short field that one client overwrites fifty times holds one value', () => {
    const doc = docFromState(stateOf({ '0.1': answer('') }), { isText })
    const empty = size(doc)
    for (let n = 0; n < 50; n++) setValue(doc, '0.1', `Antwoord ${n}`)
    expect(size(doc) - empty).toBeLessThan(40)
  })

  it('every session that writes leaves a trace: some 20 bytes for one overwritten short field', () => {
    const server = docFromState(stateOf({ '1.2': answer('ja') }), { isText })
    const before = size(server)
    const sessions = 200
    for (let session = 0; session < sessions; session++) {
      const tab = new Y.Doc()
      // Yjs picks a random 32-bit client id for every new document.
      tab.clientID = 3_000_000_000 + session
      Y.applyUpdate(tab, Y.encodeStateAsUpdate(server))
      setValue(tab, '1.2', session % 2 === 0 ? 'nee' : 'ja')
      Y.applyUpdate(server, Y.encodeStateAsUpdate(tab, Y.encodeStateVector(server)))
    }
    const perSession = (size(server) - before) / sessions
    expect(perSession).toBeGreaterThan(15)
    expect(perSession).toBeLessThan(30)
  })
})
