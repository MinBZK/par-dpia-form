import { describe, expect, it } from 'vitest'
import { applyChanges, diffTextAt } from '../../src/diff.js'
import type { TextChange } from '../../src/types.js'

const HIGH = '\uD83D'
const GRIN = '\uDE00'
const BEAM = '\uDE01'

/** What an edit changes, with the caret of the person who made it as "|". */
const edit = (before: string, after: string): TextChange[] =>
  diffTextAt(before, after.replace('|', ''), after.indexOf('|'))

describe('diffTextAt', () => {
  it('reports nothing for equal text', () => {
    expect(diffTextAt('gelijk', 'gelijk', 3)).toEqual([])
  })

  it('puts an edit between equal characters where the caret is', () => {
    expect(edit('A\n\nB', 'A\n|\n\nB')).toEqual([{ from: 1, to: 1, insert: '\n' }])
    expect(edit('A\n\nB', 'A\n\n|\nB')).toEqual([{ from: 2, to: 2, insert: '\n' }])
    expect(edit('A\n\nB', 'A\n\n\n|B')).toEqual([{ from: 3, to: 3, insert: '\n' }])
    expect(edit('aaa', '|aa')).toEqual([{ from: 0, to: 1, insert: '' }])
    expect(edit('aaa', 'a|a')).toEqual([{ from: 1, to: 2, insert: '' }])
  })

  it('gives a letter in a word as a letter, and another word as a word', () => {
    expect(edit('een persoon', 'een persoo|on')).toEqual([{ from: 9, to: 9, insert: 'o' }])
    expect(edit('een persoon', 'een pers|on')).toEqual([{ from: 8, to: 9, insert: '' }])
    expect(edit('een persoon mag', 'een personeel| mag')).toEqual([{ from: 4, to: 11, insert: 'personeel' }])
    expect(edit('in 2025 al', 'in 2026| al')).toEqual([{ from: 3, to: 7, insert: '2026' }])
    expect(edit('burger mag', 'burgers kan|')).toEqual([{ from: 0, to: 10, insert: 'burgers kan' }])
  })

  it('leaves the word behind the caret alone', () => {
    expect(edit('worden burgers', 'betrokkene|burgers')).toEqual([{ from: 0, to: 7, insert: 'betrokkene' }])
  })

  it('gives the letter as a letter too when the list is numbered anew with it', () => {
    expect(edit('1. a\n1. persoon\n2. b', '1. a\n2. persoo|on\n3. b')).toEqual([
      { from: 5, to: 6, insert: '2' },
      { from: 13, to: 13, insert: 'o' },
      { from: 16, to: 17, insert: '3' },
    ])
    expect(edit('1. a\n1. een burger\n2. b', '1. a\n2. een lange, lange| burger\n3. b')).toEqual([
      { from: 5, to: 6, insert: '2' },
      { from: 11, to: 11, insert: ' lange, lange' },
      { from: 19, to: 20, insert: '3' },
    ])
  })

  it('takes a sentence in the place of another as one change, also where they share a comma or a space', () => {
    expect(edit('Ja, want de wet eist het.', 'Nee, dat is niet nodig.|')).toEqual([
      { from: 0, to: 24, insert: 'Nee, dat is niet nodig' },
    ])
    expect(edit('Een\n\nTwee\n\nDrie', 'Vier\n\nVijf\n\nZes|')).toEqual([
      { from: 0, to: 15, insert: 'Vier\n\nVijf\n\nZes' },
    ])
    expect(edit('op 12-06-2025', 'op 14-07-2026|')).toEqual([{ from: 3, to: 13, insert: '14-07-2026' }])
  })

  it('leaves text between two changes that is longer than one of them', () => {
    expect(edit('De gemeente bewaart het lang.', 'De provincie bewaart het kort.|')).toEqual([
      { from: 3, to: 11, insert: 'provincie' },
      { from: 24, to: 28, insert: 'kort' },
    ])
  })

  it('finds the edit when the caret stands somewhere else', () => {
    expect(diffTextAt('een kat', 'een hond', 0)).toEqual([{ from: 4, to: 7, insert: 'hond' }])
    expect(diffTextAt('een zin.', 'een (zin).', 1)).toEqual([
      { from: 4, to: 4, insert: '(' },
      { from: 7, to: 7, insert: ')' },
    ])
    expect(diffTextAt('een zin.', 'een lange zin.', 99)).toEqual([{ from: 4, to: 4, insert: 'lange ' }])
  })

  it('moves an insert or a removal that is not at the caret to the edge of a word', () => {
    const typed = 'een burger bewaard'
    expect(diffTextAt('een bewaard', typed, typed.length)).toEqual([{ from: 4, to: 4, insert: 'burger ' }])
    expect(diffTextAt(typed, 'een bewaard', 11)).toEqual([{ from: 4, to: 11, insert: '' }])
    expect(diffTextAt('een ', 'een een ', 8)).toEqual([{ from: 4, to: 4, insert: 'een ' }])
  })

  it('keeps a word whole that begins or ends like the word beside it when nobody knows the caret', () => {
    expect(diffTextAt('geeft in juni', 'geeft inzage in juni')).toEqual([{ from: 6, to: 6, insert: 'inzage ' }])
    expect(diffTextAt('geeft inzage in juni', 'geeft in juni')).toEqual([{ from: 6, to: 13, insert: '' }])
    expect(diffTextAt('geeft in juni', 'geeft in begin juni')).toEqual([{ from: 9, to: 9, insert: 'begin ' }])
    expect(diffTextAt('de wet', 'de wettelijke wet')).toEqual([{ from: 3, to: 3, insert: 'wettelijke ' }])
    expect(diffTextAt('nummer 1', 'nummer 11')).toEqual([{ from: 8, to: 8, insert: '1' }])
  })

  it('changes the numbers of a list and leaves its items', () => {
    expect(edit('1. een\n2. twee\n3. drie', '1. een\n2. |\n3. twee\n4. drie')).toEqual([
      { from: 9, to: 9, insert: ' \n3.' },
      { from: 15, to: 16, insert: '4' },
    ])
    expect(edit('8. x\n9. a\n10. b', '8. x\n9. |\n10. a\n11. b')).toEqual([
      { from: 7, to: 7, insert: ' \n10.' },
      { from: 10, to: 12, insert: '11' },
    ])
    expect(edit('1. een\n\n2. twee\n\n3. drie', '1. een\n\n2. |\n\n3. twee\n\n4. drie')).toEqual([
      { from: 10, to: 10, insert: ' \n\n3.' },
      { from: 17, to: 18, insert: '4' },
    ])
  })

  it('leaves the lines alone that get a mark or lose one', () => {
    expect(edit('a\nb\nc', '- a\n- b\n- c|')).toEqual([
      { from: 0, to: 0, insert: '- ' },
      { from: 2, to: 2, insert: '- ' },
      { from: 4, to: 4, insert: '- ' },
    ])
    expect(edit('1. ja\n2. nee', 'ja\nnee|')).toEqual([
      { from: 0, to: 3, insert: '' },
      { from: 6, to: 9, insert: '' },
    ])
    expect(edit('ja', '**ja|**')).toEqual([
      { from: 0, to: 0, insert: '**' },
      { from: 2, to: 2, insert: '**' },
    ])
  })

  it('keeps a surrogate pair whole when two emoji share a half', () => {
    expect(diffTextAt(`a${HIGH}${GRIN}b`, `a${HIGH}${BEAM}b`, 3)).toEqual([
      { from: 1, to: 3, insert: `${HIGH}${BEAM}` },
    ])
    expect(diffTextAt(`a${HIGH}${GRIN}b`, `a\uD83E${GRIN}b`, 3)).toEqual([{ from: 1, to: 3, insert: `\uD83E${GRIN}` }])
    expect(diffTextAt('😁', '😀😁', 0)).toEqual([{ from: 0, to: 0, insert: '😀' }])
  })
})

describe('a comparison that takes too much work', () => {
  const words = (letter: string, count: number): string =>
    Array.from(
      { length: count },
      (_, at) => `${letter}${'abcdefghij'[at % 10]}${'abcdefghij'[(at * 7) % 10]}${at}`,
    ).join(' ')

  it('goes by line then, so that it is only about the lines that changed', () => {
    const before = `De inwoner geeft het door.\n\n${words('x', 1500)}\n\nDit blijft.\nDit ook.\n\nHet doel is hulp.`
    const after = `De burger geeft het door.\n\n${words('y', 1500)}\n\nDit blijft.\nNieuw.\nDit ook.\n\nHet doel is zorg.`
    const changes = diffTextAt(before, after, after.length)
    expect(changes.at(0)).toEqual({ from: 3, to: 10, insert: 'burger' })
    const added = before.indexOf('\nDit ook.')
    expect(changes.at(-2)).toEqual({ from: added, to: added, insert: '\nNieuw.' })
    expect(changes.at(-1)).toEqual({ from: before.length - 5, to: before.length - 1, insert: 'zorg' })
    expect(applyChanges(before, changes)).toBe(after)
  })

  it.each([
    [200, '\n'],
    [200, '\n\n'],
    [600, '\n\n'],
  ])(
    'keeps the items of a list that is numbered anew, after %i other words and with %j between them',
    (count, between) => {
      const items = ['naam', 'telefoon', 'inkomen']
      const list = (...texts: string[]): string => texts.map((text, at) => `${at + 1}. ${text}`).join(between)
      const before = list(words('x', count), ...items)
      const after = list(words('y', count), '', ...items)
      const changes = diffTextAt(before, after)
      expect(applyChanges(before, changes)).toBe(after)
      for (const item of items) {
        const from = before.indexOf(item)
        expect(changes.filter((change) => change.to > from && change.from < from + item.length)).toEqual([])
        const inFront = changes.filter((change) => change.to <= from)
        expect(applyChanges(before, inFront).indexOf(item)).toBe(after.indexOf(item))
      }
    },
  )

  it('leaves the item alone that a long text was pasted in front of', () => {
    const text = `${words('x', 600)}\n2. `
    expect(edit('1. naam\n2. adres', `1. ${text}|naam\n3. adres`)).toEqual([
      { from: 3, to: 3, insert: text },
      { from: 8, to: 9, insert: '3' },
    ])
  })

  it.each(['\n', '\n\n'])(
    'leaves the items alone below a long list that was pasted, with %j between them',
    (between) => {
      const pasted = Array.from({ length: 40 }, (_, at) => `${between}${at + 2}. ${words(`x${at}`, 30)}`).join('')
      const list = (first: number): string => `${between}${first}. adres${between}${first + 1}. telefoon`
      const before = `1. naam${list(2)}`
      const [adres, telefoon] = [before.indexOf(' adres'), before.indexOf('3.')]
      expect(edit(before, `1. naam${pasted}|${list(42)}`)).toEqual([
        { from: adres, to: adres, insert: `${pasted}${between}42.`.slice(`${between}2.`.length) },
        { from: telefoon, to: telefoon + 1, insert: '43' },
      ])
    },
  )

  it('counts a word no longer for two when that is too much in a long line', () => {
    const before = 'De inwoner geeft het door. Het doel is hulp.'
    const after = `De burger geeft het door. ${words('x', 400)} Het doel is zorg.`
    const changes = diffTextAt(before, after, after.length)
    expect(changes.at(0)).toEqual({ from: 3, to: 10, insert: 'burger' })
    expect(changes.at(-1)).toEqual({ from: 39, to: 43, insert: 'zorg' })
    expect(applyChanges(before, changes)).toBe(after)
  })

  it('makes a line one change when that is too much as well', () => {
    const before = `De inwoner geeft het door. ${words('x', 1500)}`
    const after = `De burger geeft het door. ${words('y', 1500)}.`
    expect(diffTextAt(before, after, 0)).toEqual([{ from: 3, to: before.length, insert: after.slice(3) }])
  })
})
