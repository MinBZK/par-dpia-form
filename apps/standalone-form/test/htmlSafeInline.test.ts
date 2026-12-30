import { describe, expect, it } from 'vitest'

import { makeInlineHtmlSafe } from '../build/htmlSafeInline'

const NUL = '\0'
const script = (code: string) => `<head><script type="module">${code}</script></head>`
const safeCode = (code: string) => {
  const html = makeInlineHtmlSafe(script(code))
  // What the browser runs: jsdom's parser follows the same spec.
  const parsed = new DOMParser().parseFromString(html, 'text/html').querySelector('script')!
  expect(html).toBe(script(parsed.textContent!))
  return parsed.textContent!
}
const run = (code: string) => new Function(`return ${code}`)()

describe('makeInlineHtmlSafe', () => {
  it('leaves a document without rewritten characters untouched', () => {
    const html = `<head><style>.a{content:"\\0"}</style></head><body><script>x=\`\\x00\u2028\ufffd\`</script></body>`
    expect(makeInlineHtmlSafe(html)).toBe(html)
  })

  it('escapes U+0000 in a template literal, also after non-ASCII text', () => {
    const code = `['é€😀',((a,b)=>\`\${a}${NUL}\${b}\`)(1,2)][1]`
    expect(safeCode(code)).toBe(code.replace(NUL, '\\x00'))
    expect(run(safeCode(code))).toBe(`1${NUL}2`)
  })

  it('escapes U+0000 in a string, also when a digit follows', () => {
    expect(safeCode(`"a${NUL}1"`)).toBe('"a\\x001"')
    expect(run(safeCode(`"a${NUL}1"`))).toBe(`a${NUL}1`)
  })

  it('escapes U+0000 in a regex', () => {
    const re = run(safeCode(`/^[${NUL}-\\x02]$/`)) as RegExp
    expect(re.test(NUL)).toBe(true)
    expect(re.test('\x03')).toBe(false)
    expect(re.test('x')).toBe(false)
  })

  it.each(['\\', '\\\\', '\\\\\\'])('keeps the value after the backslashes %s', (slashes) => {
    const code = `"${slashes}${NUL}"`
    expect(run(safeCode(code))).toBe(run(code))
  })

  it('turns CRLF and CR into LF in scripts and styles', () => {
    expect(safeCode('a=`x\r\ny\rz`\r\n')).toBe('a=`x\ny\nz`\n')
    expect(makeInlineHtmlSafe('<style>a{}\r\nb{}\r</style>')).toBe('<style>a{}\nb{}\n</style>')
  })

  it('refuses U+0000 outside a literal and names the offset', () => {
    expect(() => makeInlineHtmlSafe(script(`"é";a;${NUL}b`))).toThrow(
      'inline script: U+0000 at offset 6 does not parse: "\\"é\\";a;\\u0000b"',
    )
  })

  it.each([
    ['a tagged template', `String.raw\`${NUL}\``, 11],
    ['a comment', `/*${NUL}*/`, 2],
  ])('refuses U+0000 in %s', (_where, code, offset) => {
    expect(() => makeInlineHtmlSafe(script(code))).toThrow(
      `U+0000 at offset ${offset} is not in a plain string, template or regex literal`,
    )
  })

  it('refuses U+0000 in a style', () => {
    expect(() => makeInlineHtmlSafe(`<style>a${NUL}{}</style>`)).toThrow(
      'inline style: U+0000 at offset 1 is replaced by the HTML parser',
    )
  })

  it('refuses <!-- in a script', () => {
    expect(() => makeInlineHtmlSafe(script('a="<!--"'))).toThrow(
      'inline script: U+003C at offset 3 can hide the closing tag',
    )
  })

  it.each([script('a="</SCRIPT >"'), `<style>a{b:url("data:,<style></style>")}</style>`])(
    'refuses text that closes its own element: %s',
    (html) => {
      expect(() => makeInlineHtmlSafe(html)).toThrow(
        `html: U+003C at offset ${html.lastIndexOf('</s')} closes an element`,
      )
    },
  )
})
