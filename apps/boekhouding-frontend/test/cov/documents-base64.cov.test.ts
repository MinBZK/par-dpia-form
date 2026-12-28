import { describe, expect, it } from 'vitest'
import { fromBase64, toBase64 } from '../../src/documents/base64'

describe('base64', () => {
  it('gives the bytes back, also of a picture', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256)
    const text = toBase64(bytes)

    expect(text).toBe(Buffer.from(bytes).toString('base64'))
    expect(fromBase64(text)).toEqual(bytes)
  })

  it('takes nothing for an empty text', () => {
    expect(toBase64(new Uint8Array())).toBe('')
    expect(fromBase64('')).toEqual(new Uint8Array())
  })

  it('refuses what is not base64', () => {
    expect(() => fromBase64('geen base64!')).toThrow()
  })
})
