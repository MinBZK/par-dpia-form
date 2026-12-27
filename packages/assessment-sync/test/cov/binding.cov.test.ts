import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { TextBinding } from '../../src/binding.js'
import { applyChanges } from '../../src/diff.js'
import { answerText, rawText } from '../../src/layout.js'
import { docFromState } from '../../src/translate.js'
import type { TextChange } from '../../src/types.js'
import type { TextDelta } from '../../src/view.js'
import { editText } from '../../src/write.js'
import { answer, isText, stateOf } from '../helpers/states.js'

const docWith = (text: string): Y.Doc => docFromState(stateOf({ '9.1': answer(text) }), { isText })

interface Editor {
  binding: TextBinding
  value: string
  shows: number
  released: boolean
}

/** An editor that shows what its binding says, and a client that tells the binding of every transaction. */
function editorOf(client: { doc: Y.Doc }): Editor {
  const show = (changes: TextChange[]): void => {
    editor.shows++
    editor.value = applyChanges(editor.value, changes)
  }
  const binding = new TextBinding(client, '9.1', show, () => (editor.released = true))
  const editor: Editor = { binding, value: binding.text, shows: 0, released: false }
  answerText(client.doc, '9.1').observe((event, { origin }) => binding.follow(event.delta as TextDelta, origin))
  return editor
}

describe('TextBinding', () => {
  it('starts with the view of the text and writes nothing', () => {
    const doc = docWith('een\r\ntwee')
    const before = Y.encodeStateAsUpdate(doc)
    expect(editorOf({ doc }).value).toBe('een\ntwee')
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })

  it('writes what a person typed, with itself as the origin', () => {
    const doc = docWith('een\r\ntwee')
    const origins: unknown[] = []
    doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin))
    const editor = editorOf({ doc })
    editor.binding.type('een\ntwee!', 9)
    expect(rawText(doc, '9.1')).toBe('een\r\ntwee!')
    expect(origins).toEqual([editor.binding])
    expect(editor.shows).toBe(0)
  })

  it('shows what someone else typed', () => {
    const doc = docWith('een twee')
    const editor = editorOf({ doc })
    editText(doc, '9.1', [{ from: 3, to: 3, insert: ' en' }])
    expect(editor.value).toBe('een en twee')
    editor.binding.type('een en twee drie', 16)
    expect(rawText(doc, '9.1')).toBe('een en twee drie')
  })

  it('goes on with another replica of the client', () => {
    const client = { doc: docWith('een') }
    const editor = editorOf(client)
    client.doc = docWith('een twee')
    editor.binding.follow([], 'another replica')
    expect(editor.value).toBe('een twee')
    editor.binding.follow([], 'another replica')
    expect(editor.shows).toBe(1)
  })

  it('gives the editor what a document made of half an emoji', () => {
    const doc = docWith('een')
    const editor = editorOf({ doc })
    editor.value = 'een \uD83D'
    editor.binding.type(editor.value, 5)
    expect(editor.value).toBe('een \uFFFD')
    expect(rawText(doc, '9.1')).toBe('een \uFFFD')
  })

  it('tells who made it that it is no longer used', () => {
    const editor = editorOf({ doc: docWith('') })
    editor.binding.release()
    expect(editor.released).toBe(true)
  })
})
