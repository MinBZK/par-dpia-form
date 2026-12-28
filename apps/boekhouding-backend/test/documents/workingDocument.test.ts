// What the checks before the lock already keep out, and Yjs itself does when
// they let something through.
import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { answerText, docFromState, setValue, stateFromDoc } from '@overheid-assessment/sync'
import { inspectUpdate, MAX_NEW_ROWS, MAX_TEXT_LENGTH } from '../../src/documents/browserUpdate.js'
import { questionnaireFor } from '../../src/documents/questions.js'
import { WorkingDocument } from '../../src/documents/workingDocument.js'
import { updateOf } from '../helpers/documentClient.js'
import { content, rawUpdate } from '../helpers/rawUpdate.js'
import { answer, stateOf } from '../helpers/savesClient.js'

const working = (answers = {}) => {
  const state = stateOf(answers)
  const doc = docFromState(state, { isText: () => false })
  return new WorkingDocument(doc, Y.encodeStateAsUpdate(doc), questionnaireFor('urn:nl:dpia:3.0')!, state, read => stateFromDoc(read))
}

describe('a working document', () => {
  it('walks over its rows as often for many new rows as for one', () => {
    const walksFor = (count: number) => {
      const document = working({ '3.1': Array.from({ length: 300 }, (_, _index) => ({ _index })) })
      const page = new Y.Doc()
      Y.applyUpdate(page, document.encode())
      page.clientID = 90_000
      const update = updateOf(page, doc => doc.transact(() => {
        for (let n = 0; n < count; n++) {
          setValue(doc, `6.1.1[${n}]/6.1.1.1`, 'De afdeling')
          // Not one that a page adds by itself, so it goes again.
          setValue(doc, `17.1[${n + 1}]/17.1.1`, 'Een maatregel')
        }
      }))
      const walks = vi.spyOn(document.doc.getMap('instances'), 'keys')
      expect(document.take(inspectUpdate(update), new Set(Array.from({ length: count }, (_, n) => n + 1)))).toHaveLength(count)
      return walks.mock.calls.length
    }
    expect(walksFor(250)).toBe(walksFor(1))
  })
})

describe('a document at the highest clock', () => {
  it('holds the same after it is stored and read again, and goes on from there', () => {
    const document = working({ '1.1': answer('Een systeem') })
    // Pieces that are gone up to there, and an answer in the last characters.
    const HIGHEST = 2 ** 31
    const text = 'Tot het einde'
    const pieces = Math.floor((HIGHEST - text.length - 1) / MAX_TEXT_LENGTH)
    const rest = HIGHEST - text.length - 1 - pieces * MAX_TEXT_LENGTH
    document.take(inspectUpdate(rawUpdate({ items: [
      ...Array.from({ length: pieces }, () => ({ holds: content.deleted(MAX_TEXT_LENGTH) })),
      { holds: content.deleted(rest) },
      { holds: content.trues(1), root: 'completed', key: '1' },
      { holds: content.string(text), origin: [90_000, 5] },
    ] })), new Set())

    const stored = document.encode()
    const read = new Y.Doc()
    Y.applyUpdate(read, stored)
    expect(Y.decodeStateVector(Y.encodeStateVector(read)).get(90_000)).toBe(HIGHEST)
    expect(stateFromDoc(read)).toEqual(stateFromDoc(document.doc))
    expect(answerText(read, '4').toString()).toBe(text)
    expect(Y.encodeStateAsUpdate(read)).toEqual(stored)

    read.clientID = 90_001
    document.take(inspectUpdate(updateOf(read, doc => answerText(doc, '4').delete(3, 10))), new Set())
    document.take(inspectUpdate(updateOf(read, doc => answerText(doc, '4').insert(3, ' hier'))), new Set())
    expect(answerText(document.doc, '4').toString()).toBe('Tot hier')
    expect(() => inspectUpdate(rawUpdate({ clock: HIGHEST, items: [{ holds: content.string('x') }] }))).toThrow(expect.objectContaining({ check: 'clock' }))
  })
})

describe('a new row in an update', () => {
  const rows = (length: number, root = 'instances') =>
    Array.from({ length }, (_, n) => ({ holds: content.trues(1), root, key: `${n}` }))
  const refusal = expect.objectContaining({ reason: 'update-refused', check: 'rows' })

  it('is one of at most 5,000', () => {
    expect(MAX_NEW_ROWS).toBe(5_000)
    expect(() => inspectUpdate(rawUpdate({ items: rows(MAX_NEW_ROWS) }))).not.toThrow()
    expect(() => inspectUpdate(rawUpdate({ items: rows(MAX_NEW_ROWS + 1) }))).toThrow(refusal)
  })

  it('counts also when it comes back in the place of one that went', () => {
    const again = Array.from({ length: MAX_NEW_ROWS + 1 }, (_, n) => ({ holds: content.trues(1), origin: [70_000, n] as [number, number] }))
    expect(() => inspectUpdate(rawUpdate({ items: again }))).toThrow(refusal)
  })

  it('is not a completed chapter', () => {
    expect(() => inspectUpdate(rawUpdate({ items: rows(MAX_NEW_ROWS + 1, 'completed') }))).not.toThrow()
  })
})

describe('a working document refuses', () => {
  it('bytes that Yjs cannot take in', () => {
    const update = { update: Uint8Array.of(1, 2, 3), needs: new Map(), rowNumbers: new Set<number>() }
    expect(() => working().take(update, new Set())).toThrow(expect.objectContaining({ reason: 'update-refused', check: expect.stringMatching(/Error$/) }))
  })

  it.each([
    ['items', { items: [{ holds: content.string('x'), origin: [77_777, 0] as [number, number] }] }],
    ['deletes', { deletes: [[77_777, 0, 1] as [number, number, number]] }],
  ])('%s that Yjs keeps for later', (_what, parts) => {
    const update = { ...inspectUpdate(rawUpdate(parts)), needs: new Map() }
    expect(() => working().take(update, new Set())).toThrow(expect.objectContaining({ reason: 'update-refused', check: 'pending' }))
  })
})
