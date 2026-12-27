import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import * as Y from 'yjs'
import { removeAnswer, setText } from '@overheid-assessment/sync'
import { createInterruptions } from '../../src/documents/interruptions'

const LONG_MS = 10_001

function page() {
  const doc = new Y.Doc()
  setText(doc, '1.1', 'Het begin')
  const isConnected = ref(true)
  const clock = { at: 0 }
  const unsent: object[] = []
  const client = { doc, unsentWork: () => unsent }
  const interruptions = createInterruptions({ client: client as any, isConnected: () => isConnected.value, now: () => clock.at })
  const typed = (value: string) => unsent.push({ kind: 'answer', address: '1.1', since: clock.at, mine: { kind: 'text', value } })
  return { doc, isConnected, clock, unsent, interruptions, typed }
}

describe('an interruption', () => {
  it('is about what somebody typed after the connection went, once that takes long', () => {
    const { isConnected, clock, interruptions } = page()
    interruptions.heard()
    interruptions.edited('1.1')
    expect(interruptions.isPutTogether('1.1')).toBe(false)

    isConnected.value = false
    interruptions.edited('1.1')
    clock.at = LONG_MS - 1
    interruptions.edited('1.1')
    expect(interruptions.isPutTogether('1.1')).toBe(false)
    clock.at = LONG_MS
    expect(interruptions.isPutTogether('1.1')).toBe(true)
    expect(interruptions.isPutTogether('1.2')).toBe(false)

    isConnected.value = true
    expect(interruptions.isPutTogether('1.1')).toBe(true)
    interruptions.heard()
    expect(interruptions.isPutTogether('1.1')).toBe(false)
  })

  it('goes on for what is not sent yet when the server is heard without a connection', () => {
    const { isConnected, clock, interruptions, typed, unsent } = page()
    isConnected.value = false
    typed('Het begin en meer')
    unsent.push({ kind: 'answer', address: '1.2', since: 0, mine: { kind: 'value', value: 'ja' } }, { kind: 'completed', id: '1' })
    clock.at = LONG_MS
    interruptions.heard()
    expect(interruptions.isPutTogether('1.1')).toBe(true)
    expect(interruptions.isPutTogether('1.2')).toBe(false)
  })

  it('leaves out a text that is gone', () => {
    const { doc, isConnected, clock, interruptions, typed } = page()
    isConnected.value = false
    typed('Het begin en meer')
    interruptions.edited('1.1')
    clock.at = LONG_MS
    interruptions.opens()
    removeAnswer(doc, '1.1')
    expect(interruptions.isPutTogether('1.1')).toBe(false)
    expect(interruptions.putTogether()).toEqual([])
  })

  it('names the texts that are different in another document, once', () => {
    const { doc, clock, interruptions, typed } = page()
    typed('Het begin en meer')
    interruptions.opens()
    expect(interruptions.putTogether()).toEqual([])

    clock.at = LONG_MS
    interruptions.opens()
    setText(doc, '1.1', 'Een ander begin en meer')
    expect(interruptions.putTogether()).toEqual(['1.1'])
    expect(interruptions.putTogether()).toEqual([])

    interruptions.opens()
    setText(doc, '1.1', 'Het begin en meer')
    expect(interruptions.putTogether()).toEqual([])
  })
})
