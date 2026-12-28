import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { addInstance, answerAddress, removeInstance, setText } from '@overheid-assessment/sync'
import { questionnaireFor } from '../../src/documents/questions.js'
import { rowNumbersOf, Rows } from '../../src/documents/rows.js'

// In a DPIA `6.1` has a row for each row of `3.1`, and `6.1.1` is a group in
// it. `5.1.1` is a question that can be answered more than once in a row of
// `5.1`, which follows `3.1` too.
const dpia = questionnaireFor('urn:nl:dpia:3.0')!

function documentWith(...markers: [group: string, index: number, parent?: number][]) {
  const doc = new Y.Doc()
  for (const [group, index, parent] of markers) {
    addInstance(doc, group, index)
    if (parent !== undefined) doc.getMap('answers').set(answerAddress('6.1', { group, index }), { r: parent })
  }
  return { doc, rows: new Rows(doc, dpia) }
}

describe('the rows of a document', () => {
  it('are the ones with a marker, those that follow one, and a first one that nobody used', () => {
    const { rows } = documentWith(['2.1', 4], ['3.1', 2])
    expect(rows.exists('2.1', 4)).toBe(true)
    expect(rows.exists('2.1', 0)).toBe(false)
    expect(rows.exists('6.1', 2)).toBe(true)
    expect(rows.exists('6.1', 0)).toBe(false)
    expect(rows.exists('16.1', 0)).toBe(true)
    expect(rows.exists('16.1', 1)).toBe(false)
  })

  it('have a first one in each row of the group around them, under the number of that row', () => {
    const { rows } = documentWith(['3.1', 0], ['3.1', 2])
    expect(rows.exists('6.1.1', 0)).toBe(true)
    expect(rows.exists('6.1.1', 2)).toBe(true)
    expect(rows.exists('6.1.1', 1)).toBe(false)
  })

  it('have none there once a row links to it, or stands under its number', () => {
    const { rows } = documentWith(['3.1', 0], ['3.1', 2], ['3.1', 3], ['6.1.1', 5, 2], ['6.1.1', 0])
    expect(rows.isUnusedFirst('6.1.1', 2)).toBe(false)
    expect(rows.isUnusedFirst('6.1.1', 0)).toBe(false)
    expect(rows.isUnusedFirst('6.1.1', 3)).toBe(true)
  })

  it('have a first one again once the others are gone, also when it was removed itself', () => {
    const { doc } = documentWith(['16.1', 0], ['16.1', 4])
    removeInstance(doc, '16.1', 0)
    const rows = new Rows(doc, dpia)
    expect(rows.wasEverThere('16.1', 0)).toBe(true)
    expect(rows.exists('16.1', 0)).toBe(false)
    rows.remove('16.1', 4)
    expect(rows.exists('16.1', 0)).toBe(true)
    expect(rows.exists('16.1', 4)).toBe(false)
  })

  it('are loose when the row around them, or the one they follow, is not there', () => {
    const { rows } = documentWith(['3.1', 1], ['3.1', 4], ['6.1', 4], ['6.1', 7], ['6.1.1', 9, 4], ['6.1.1', 8, 7], ['6.1.1', 4], ['7.1', 9], ['7.1', 5])
    const loose = (group: string, index: number) => rows.isLoose({ group, index })
    expect([loose('3.1', 1), loose('6.1', 4), loose('6.1.1', 9), loose('6.1.1', 4), loose('7.1', 9)]).toEqual(Array(5).fill(false))
    expect([loose('6.1', 7), loose('6.1.1', 8), loose('7.1', 5)]).toEqual(Array(3).fill(true))
    // One under a link that is no row number, and one of a group that no questionnaire has.
    expect(documentWith(['6.1.1', 9, 10_000_000]).rows.isLoose({ group: '6.1.1', index: 9 })).toBe(true)
    expect(documentWith(['99', 3]).rows.isLoose({ group: '99', index: 3 })).toBe(false)
  })

  it('take the answers of a question that can be answered more than once under the number of the answer', () => {
    const { rows } = documentWith(['3.1', 0], ['5.1.1', 7])
    expect(rows.exists('5.1', 7)).toBe(false)
    expect(rows.takesAnswers('5.1', 7)).toBe(true)
    expect(rows.takesAnswers('5.1', 0)).toBe(true)
    expect(rows.takesAnswers('5.1', 8)).toBe(false)
    // The questions of a group inside it have a row of their own.
    expect(documentWith(['6.1.1', 7]).rows.takesAnswers('6.1', 7)).toBe(false)
  })

  it('take an answer without a marker where the form shows them, and as a first one that never had a marker', () => {
    const { doc } = documentWith(['3.1', 0], ['3.1', 2], ['6.1', 2], ['2.1', 4], ['16.1', 0], ['16.1', 4])
    removeInstance(doc, '6.1', 2)
    removeInstance(doc, '16.1', 0)
    const rows = new Rows(doc, dpia)
    const takes = (group: string, index: number) => rows.takesUnmarked(group, index)
    expect([takes('6.1', 2), takes('6.1.1', 2), takes('2.1', 0)]).toEqual([true, true, true])
    // One that went while there is another, one without a row around it, and one of a group that no questionnaire has.
    expect([takes('16.1', 0), takes('6.1.1', 3), takes('99', 0)]).toEqual([false, false, false])
    rows.remove('16.1', 4)
    expect(takes('16.1', 0)).toBe(true)
  })

  it('take none without a marker under the number of one that was in another row', () => {
    const { doc } = documentWith(['3.1', 0], ['3.1', 1], ['3.1', 2], ['6.1.1', 1, 0], ['7.1', 1], ['5.1.1', 1])
    doc.getMap('answers').set('5.1.1[1]/5.1', { r: 0 })
    setText(doc, '5.1[1]/5.1.1', 'Tekst')
    doc.transact(() => {
      doc.getMap('answers').set('geen adres', 1)
      doc.getMap('answers').delete('geen adres')
    })
    expect(new Rows(doc, dpia).leftBehind()).toEqual([])
    removeInstance(doc, '6.1.1', 1)
    removeInstance(doc, '5.1.1', 1)

    const rows = new Rows(doc, dpia)
    expect([rows.takesUnmarked('6.1.1', 1), rows.exists('7.1', 1), rows.isLoose({ group: '7.1', index: 1 })]).toEqual([false, false, true])
    expect(rows.leftBehind()).toEqual(['5.1[1]/5.1.1'])
    expect([rows.takesUnmarked('6.1.1', 2), rows.exists('7.1', 2)]).toEqual([true, true])
    // The form shows one there, which a page may bring.
    expect([rows.isUnusedFirst('6.1.1', 1), rows.mayAdd('6.1.1', 1)]).toEqual([true, true])
    rows.add('6.1.1', 1)
    expect(rows.exists('7.1', 1)).toBe(true)
  })

  it('are counted once for any number of questions about them', () => {
    const rows = Array.from({ length: 400 }, (_, n) => n)
    const { doc, rows: held } = documentWith(
      ...rows.map(n => ['3.1', n] as [string, number]),
      ...rows.map(n => ['6.1.1', 1_000 + n, n] as [string, number, number]),
    )
    const walks = vi.spyOn(doc.getMap('instances'), 'keys')
    const links = vi.spyOn(doc.getMap('answers'), 'get')

    for (const n of rows) {
      expect(held.exists('6.1.1', n)).toBe(false)
      expect(held.mayAdd('5.1', n)).toBe(true)
    }

    expect(walks).toHaveBeenCalledTimes(1)
    expect(links).toHaveBeenCalledTimes(rows.length)
  })

  it('stay counted while they are added and removed', () => {
    const { doc, rows } = documentWith(['3.1', 0], ['3.1', 2], ['6.1.1', 5, 2])
    expect(rows.exists('6.1.1', 2)).toBe(false)
    const walks = vi.spyOn(doc.getMap('instances'), 'keys')

    rows.remove('6.1.1', 5)
    expect(rows.exists('6.1.1', 2)).toBe(true)
    rows.add('6.1.1', 0)
    rows.add('6.1.1', 0)
    expect(rows.isUnusedFirst('6.1.1', 0)).toBe(false)
    rows.remove('6.1.1', 0)
    expect(rows.exists('6.1.1', 0)).toBe(true)
    expect(walks).not.toHaveBeenCalled()
  })

  it('have the numbers of what is there and of what is gone', () => {
    const { doc } = documentWith(['2.1', 4], ['3.1', 7])
    removeInstance(doc, '3.1', 7)
    setText(doc, '5.1[9]/5.1.1', 'Tekst')
    setText(doc, '4', 'Buiten een rij')
    expect([...rowNumbersOf(doc)].sort()).toEqual([4, 7, 9])
  })

  it('that a browser may add are a first one, one that follows, and one in a row that is there', () => {
    const { rows } = documentWith(['3.1', 2])
    expect(rows.mayAdd('2.1', 0)).toBe(true)
    expect(rows.mayAdd('2.1', 1)).toBe(false)
    expect(rows.mayAdd('5.1', 2)).toBe(true)
    expect(rows.mayAdd('5.1', 3)).toBe(false)
    expect(rows.mayAdd('6.1.1', 2)).toBe(true)
    expect(rows.mayAdd('6.1.1', 3)).toBe(false)
  })
})
