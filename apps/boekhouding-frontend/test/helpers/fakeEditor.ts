import { vi } from 'vitest'
import type { HostWrites } from '@overheid-assessment/core'

type Changes = { from: number; to?: number; insert?: string }[]

/** What `bindText` uses of nldd-text-editor, with the same behaviour: only somebody who types gives an `input` event. */
export class FakeEditor extends EventTarget {
  value = ''
  hasUpdated = true
  readonly clearHistory = vi.fn()
  private caret = 0

  applyChanges(changes: Changes): void {
    if (!this.hasUpdated) return
    for (const { from, to = from, insert = '' } of [...changes].reverse()) this.replace(from, to, insert)
  }

  getSelection() {
    return { start: this.caret, end: this.caret }
  }

  /** Somebody puts something in, in the place of the letters up to `to`. */
  type(insert: string, from = this.value.length, to = from): void {
    this.replace(from, to, insert)
    this.caret = from + insert.length
    this.dispatchEvent(new CustomEvent('input', { detail: { value: this.value } }))
  }

  private replace(from: number, to: number, insert: string): void {
    this.value = this.value.slice(0, from) + insert + this.value.slice(to)
  }

  get asElement() {
    return this as unknown as Parameters<NonNullable<HostWrites['bindText']>>[0]
  }
}
