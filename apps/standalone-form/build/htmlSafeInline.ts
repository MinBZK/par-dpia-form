import { parseAst, Visitor } from 'vite'

// The HTML parser rewrites two characters in script and style text before the
// browser hashes or runs it: CR and CRLF become LF, U+0000 becomes U+FFFD.

const INLINE = /(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2(?=[\s/>])[^>]*>)/gi

function refuse(where: string, text: string, offset: number, why: string): never {
  const char = text.charCodeAt(offset).toString(16).toUpperCase().padStart(4, '0')
  const excerpt = JSON.stringify(text.slice(Math.max(0, offset - 30), offset + 30))
  throw new Error(`${where}: U+${char} at offset ${offset} ${why}: ${excerpt}`)
}

// Start and end of every literal in which `\x00` means the same as a raw
// U+0000. Not in a tagged template: its tag can read the raw text.
function literalSpans(code: string): [number, number][] {
  let program
  try {
    program = parseAst(code)
  } catch (error) {
    // The parser's own message quotes the line, which is the whole bundle.
    return refuse('inline script', code, (error as { pos: number }).pos, 'does not parse')
  }
  const spans: [number, number][] = []
  const tagged = new Set<unknown>()
  new Visitor({
    TaggedTemplateExpression: (node) => {
      node.quasi.quasis.forEach((quasi) => tagged.add(quasi))
    },
    TemplateElement: (node) => {
      if (!tagged.has(node)) spans.push([node.start, node.end])
    },
    Literal: (node) => {
      spans.push([node.start, node.end])
    },
  }).visit(program)
  return spans
}

function safeScript(code: string): string {
  const comment = code.indexOf('<!--')
  if (comment !== -1) refuse('inline script', code, comment, 'can hide the closing tag')
  if (!code.includes('\0')) return code
  const spans = literalSpans(code)
  // An odd run of backslashes ends in one that escapes the U+0000 itself.
  return code.replace(/(\\*)\0/g, (_match, slashes: string, start: number) => {
    const offset = start + slashes.length
    if (!spans.some(([from, to]) => from <= offset && offset < to)) {
      refuse('inline script', code, offset, 'is not in a plain string, template or regex literal')
    }
    return `${slashes.slice(slashes.length % 2)}\\x00`
  })
}

function safeStyle(css: string): string {
  const nul = css.indexOf('\0')
  if (nul !== -1) refuse('inline style', css, nul, 'is replaced by the HTML parser')
  return css
}

/**
 * Rewrite the inline scripts and styles so that the HTML parser leaves their
 * text alone, without changing what they mean. Throws where it cannot.
 */
export function makeInlineHtmlSafe(html: string): string {
  const stray = html.replace(INLINE, (element) => ' '.repeat(element.length)).search(/<\/(script|style)/i)
  if (stray !== -1) refuse('html', html, stray, 'closes an element that an earlier tag already closed')

  return html.replace(INLINE, (_element, open: string, tag: string, text: string, close: string) => {
    // JavaScript and CSS both read CR and CRLF as LF themselves.
    const lf = text.replace(/\r\n?/g, '\n')
    return open + (tag.toLowerCase() === 'script' ? safeScript(lf) : safeStyle(lf)) + close
  })
}
