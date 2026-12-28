import { describe, expect, it } from 'vitest'
import { storableValue, withoutUnstorableCharacters } from '../../src/documents/storableText'

describe('what an answer cannot hold', () => {
  it.each([
    ['nul\0nul', 'nulnul'],
    ['half\ud83d', 'half'],
    ['\ude42half', 'half'],
    ['een 🙂 en é\tof\n', 'een 🙂 en é\tof\n'],
    ['', ''],
  ])('is left out of %j', (text, storable) => {
    expect(withoutUnstorableCharacters(text)).toBe(storable)
  })

  it('is left out of every text in an answer', () => {
    expect(storableValue('a\0')).toBe('a')
    expect(storableValue(['a\0', 'b'])).toEqual(['a', 'b'])
    expect(storableValue(null)).toBeNull()
    const image = { data: 'data:image/png;base64,AA', title: 'half\ud83d', description: undefined }
    expect(storableValue(image as any)).toEqual({ ...image, title: 'half' })
  })
})
