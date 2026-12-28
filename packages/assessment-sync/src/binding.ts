import type * as Y from 'yjs'
import { diffTextAt } from './diff.js'
import { rawText } from './layout.js'
import type { TextChange } from './types.js'
import { changesForEditor, viewOf } from './view.js'
import type { TextDelta } from './view.js'
import { typeInText } from './write.js'

/** Changes to the text an editor shows, in the shape `applyChanges` of nldd-text-editor takes. */
export type ShowChanges = (changes: TextChange[]) => void

/**
 * Keeps one editor equal to one answer, whoever changes it, also when the
 * client goes on with another replica. `text` is what the editor starts with.
 */
export class TextBinding {
  readonly address: string
  readonly release: () => void
  private readonly client: { readonly doc: Y.Doc }
  private readonly show: ShowChanges
  private raw: string

  constructor(client: { readonly doc: Y.Doc }, address: string, show: ShowChanges, release: () => void) {
    this.client = client
    this.address = address
    this.show = show
    this.release = release
    this.raw = rawText(client.doc, address)
  }

  /** What the editor shows. */
  get text(): string {
    return viewOf(this.raw)
  }

  /** Take over what the person made of the text. `caret` is where the caret stands after it. */
  type(value: string, caret: number): void {
    const { doc } = this.client
    doc.transact(() => typeInText(doc, this.address, value, caret), this)
    // Half an emoji can stand in an editor, but not in a document.
    if (this.text !== value) this.show(diffTextAt(value, this.text, caret))
  }

  /**
   * Take over what the document holds now. `delta` says how it got there, when
   * that is known. The client calls it at the end of every transaction that
   * changed the text, the ones of this editor included.
   */
  follow(delta: TextDelta, origin: unknown): void {
    const before = this.raw
    this.raw = rawText(this.client.doc, this.address)
    if (origin === this) return
    const changes = changesForEditor(before, this.raw, delta)
    if (changes.length > 0) this.show(changes)
  }
}
