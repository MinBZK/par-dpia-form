import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyChanges } from '../../src/diff.js'
import { changesForEditor, changesFromEditor, textView, viewOf } from '../../src/view.js'
import type { TextDelta } from '../../src/view.js'

const WJ = '\u2060'

describe('viewOf', () => {
  it('gives what the editor shows: one kind of line break and no word joiner', () => {
    expect(viewOf('a\nb')).toBe('a\nb')
    expect(viewOf('a\r\nb\rc')).toBe('a\nb\nc')
    expect(viewOf(`a${WJ}b${WJ}`)).toBe('ab')
    expect(viewOf(`a\r${WJ}${WJ}\nb`)).toBe('a\nb')
    expect(viewOf('\n\r\r\n')).toBe('\n\n\n')
  })

  it('leaves every other character alone', () => {
    const text = 'tab\t nbsp\u00a0 zwj\u200d ls\u2028 bom\ufeff e\u0301 😀'
    expect(viewOf(text)).toBe(text)
  })
})

describe('applyChanges', () => {
  it('reads every offset in the text before the changes', () => {
    expect(
      applyChanges('abcdef', [
        { from: 1, to: 2, insert: 'BB' },
        { from: 4, to: 4, insert: '-' },
      ]),
    ).toBe('aBBcd-ef')
    expect(applyChanges('abc', [])).toBe('abc')
  })
})

describe('textView', () => {
  it('gives equal positions for a text the editor shows as it is', () => {
    const view = textView('a\nb')
    expect(view.text).toBe('a\nb')
    expect(view.toRaw(1, 2)).toEqual({ from: 1, to: 2 })
    expect(view.toRaw(0, 0)).toEqual({ from: 0, to: 0 })
    expect(view.toView(2)).toBe(2)
  })

  it('finds the raw characters behind a stretch of the view', () => {
    // 0 a, 1-2 \r\n, 3 b, 4 word joiner, 5 c, 6 \r, 7 d
    const view = textView(`a\r\nb${WJ}c\rd`)
    expect(view.text).toBe('a\nbc\nd')
    expect(view.toRaw(1, 2)).toEqual({ from: 1, to: 3 })
    expect(view.toRaw(2, 4)).toEqual({ from: 3, to: 6 })
    expect(view.toRaw(3, 3)).toEqual({ from: 4, to: 4 })
    expect(view.toRaw(3, 4)).toEqual({ from: 5, to: 6 })
    expect(view.toRaw(4, 5)).toEqual({ from: 6, to: 7 })
    expect(view.toRaw(6, 6)).toEqual({ from: 8, to: 8 })
  })

  it('finds the position in the view of every raw position', () => {
    const view = textView(`a\r\nb${WJ}c\rd`)
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((at) => view.toView(at))).toEqual([0, 1, 2, 2, 3, 3, 4, 5, 6])
  })
})

describe('changesFromEditor', () => {
  const edit = (raw: string, value: string, caret: number): string =>
    applyChanges(raw, changesFromEditor(raw, value, caret))

  it('writes nothing for a text that was only opened', () => {
    const raw = `a\r\nb${WJ}c\rd`
    expect(changesFromEditor(raw, viewOf(raw), 0)).toEqual([])
  })

  it('changes only what was typed', () => {
    expect(edit(`a\r\nb${WJ}c\rd`, 'a\nbXc\nd', 4)).toBe(`a\r\nbX${WJ}c\rd`)
    expect(edit('a\r\nb', 'ab', 1)).toBe('ab')
    expect(edit('a\r\nb', 'a\n\nb', 3)).toBe('a\r\n\nb')
  })

  it('stores the text as the editor shows it when a \\n would join a \\r', () => {
    expect(edit('a\rb', 'a\n\nb', 3)).toBe('a\n\nb')
    expect(edit(`a\r\r${WJ}b\r\n`, 'a\n\n\nb\n', 4)).toBe('a\n\n\nb\n')
    expect(edit('a\rX\nb', 'a\n\nb', 2)).toBe('a\n\nb')
    expect(edit('a\rXb', 'a\nb', 2)).toBe('a\rb')
  })

  it('writes half a surrogate pair as Yjs will send it', () => {
    expect(edit('ab', 'a\uD83Db', 2)).toBe('a\uFFFDb')
    expect(edit('a\uFFFDb', 'a😀b', 3)).toBe('a😀b')
  })
})

describe('changesForEditor', () => {
  // Carries out `act` in a real Y.Text, for the delta Yjs makes of it.
  function changed(before: string, act: (text: Y.Text) => void): [string, string, TextDelta] {
    const text = new Y.Doc().getText()
    text.insert(0, before)
    let delta: TextDelta = []
    text.observe((event) => {
      delta = event.delta
    })
    text.doc?.transact(() => act(text))
    return [before, text.toString(), delta]
  }

  it('gives an insert, a removal and a replacement in the positions of the view', () => {
    const [before, after, delta] = changed('a\r\nbcd\refg', (text) => {
      text.insert(10, '!')
      text.delete(7, 1)
      text.insert(4, 'X\r\nY')
      text.delete(3, 1)
    })
    const changes = changesForEditor(before, after, delta)
    expect(applyChanges(viewOf(before), changes)).toBe(viewOf(after))
    expect(changes).toEqual([
      { from: 2, to: 3, insert: 'X\nY' },
      { from: 6, to: 7, insert: '' },
      { from: 9, to: 9, insert: '!' },
    ])
  })

  it('gives nothing for what the editor does not show', () => {
    expect(changesForEditor(...changed('ab', (text) => text.insert(1, WJ)))).toEqual([])
    expect(changesForEditor(...changed(`a${WJ}b`, (text) => text.delete(1, 1)))).toEqual([])
    expect(changesForEditor(...changed('a\r\nb', (text) => text.delete(2, 1)))).toEqual([])
    expect(changesForEditor(...changed('a\r\nb', (text) => text.delete(1, 1)))).toEqual([])
  })

  it('compares the two views when a line break falls apart or two become one', () => {
    expect(changesForEditor(...changed('a\rb', (text) => text.insert(2, '\nc')))).toEqual([
      { from: 2, to: 2, insert: 'c' },
    ])
    expect(changesForEditor(...changed('a\r\nb', (text) => text.insert(2, 'c')))).toEqual([
      { from: 2, to: 2, insert: 'c\n' },
    ])
    expect(changesForEditor(...changed('a\rx\nb', (text) => text.delete(2, 1)))).toEqual([
      { from: 2, to: 4, insert: '' },
    ])
  })

  it('compares the two views without a delta, or with one that holds something else than text', () => {
    expect(changesForEditor('een zin', 'een lange zin', [])).toEqual([{ from: 4, to: 4, insert: 'lange ' }])
    expect(changesForEditor('de wet', 'de wettelijke wet', [])).toEqual([{ from: 3, to: 3, insert: 'wettelijke ' }])
    expect(changesForEditor('ab', 'ab', [{ retain: 1 }, { insert: { beeld: 1 } }])).toEqual([])
  })
})
