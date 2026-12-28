import { describe, it, expect } from 'vitest'
import { markdownToPdfContent } from '../../src/utils/markdown'

interface PdfNode {
  text?: string | PdfNode | PdfPart[]
  stack?: PdfNode[]
  ul?: PdfNode[]
  ol?: PdfNode[]
  bold?: boolean
  italics?: boolean
  background?: string
  link?: string
  color?: string
  decoration?: string | string[]
  margin?: number[]
  fontSize?: number
  layout?: string
  canvas?: unknown
  fillColor?: string
  border?: boolean[]
  table?: { widths?: string[]; body: PdfNode[][] }
}
type PdfPart = string | PdfNode

// Helper: normalize the `text` field of a pdfmake content node into an array.
function textArray(content: PdfNode): PdfPart[] {
  return Array.isArray(content.text) ? content.text : [content.text as PdfPart]
}

describe('markdownToPdfContent — empty and aggregation branches', () => {
  it('returns empty text for empty input (falsy branch)', () => {
    expect(markdownToPdfContent('')).toEqual({ text: '' })
  })

  it('returns empty text when parsing yields no block content', () => {
    expect(markdownToPdfContent('   \n\n   ')).toEqual({ text: '' })
  })

  it('returns the single node directly for one block (length === 1 branch)', () => {
    const content = markdownToPdfContent('Hello') as PdfNode
    expect(content.stack).toBeUndefined()
    expect(textArray(content)).toContain('Hello')
  })

  it('wraps multiple blocks in a stack (length > 1 branch)', () => {
    const content = markdownToPdfContent('Paragraph 1\n\nParagraph 2') as PdfNode
    expect(content.stack).toBeDefined()
    expect(content.stack).toHaveLength(2)
  })
})

describe('markdownToPdfContent — inline token handling (processInlineTokens)', () => {
  it('handles strong (bold)', () => {
    const content = markdownToPdfContent('**bold**') as PdfNode
    const bold = textArray(content).find((t): t is PdfNode => typeof t === 'object' && Boolean(t.bold))
    expect(bold).toBeDefined()
  })

  it('handles em (italics)', () => {
    const content = markdownToPdfContent('*italic*') as PdfNode
    const italic = textArray(content).find((t): t is PdfNode => typeof t === 'object' && Boolean(t.italics))
    expect(italic).toBeDefined()
  })

  // pdfmake 0.3 flattens a node whose `text` is an array and drops that node's
  // styling (bpampuch/pdfmake#1174), so marks must sit on string-text leaves.
  it('puts bold and italics on string-text leaves, not on an array wrapper', () => {
    const parts = textArray(markdownToPdfContent('a **vet** *cursief* ***beide***') as PdfNode)
    expect(parts).toEqual([
      'a ',
      { text: 'vet', bold: true },
      ' ',
      { text: 'cursief', italics: true },
      ' ',
      { text: 'beide', bold: true, italics: true },
    ])
  })

  it('keeps a link inside bold clickable and bold', () => {
    const parts = textArray(markdownToPdfContent('**zie [site](https://example.org)**') as PdfNode)
    expect(parts).toEqual([
      { text: 'zie ', bold: true },
      { text: 'site', link: 'https://example.org', color: '#154273', decoration: 'underline', bold: true },
    ])
  })

  it('puts the strikethrough on string-text leaves, also inside bold and italics', () => {
    expect(textArray(markdownToPdfContent('~~weg~~') as PdfNode)).toEqual([{ text: 'weg', decoration: 'lineThrough' }])
    expect(textArray(markdownToPdfContent('**a ~~b~~ c**') as PdfNode)).toEqual([
      { text: 'a ', bold: true },
      { text: 'b', decoration: 'lineThrough', bold: true },
      { text: ' c', bold: true },
    ])
    expect(textArray(markdownToPdfContent('~~a *b*~~') as PdfNode)).toEqual([
      { text: 'a ', decoration: 'lineThrough' },
      { text: 'b', italics: true, decoration: 'lineThrough' },
    ])
  })

  it('keeps the underline of a link inside a strikethrough', () => {
    expect(textArray(markdownToPdfContent('~~zie [site](https://example.org)~~') as PdfNode)).toEqual([
      { text: 'zie ', decoration: 'lineThrough' },
      { text: 'site', link: 'https://example.org', color: '#154273', decoration: ['underline', 'lineThrough'] },
    ])
  })

  it('handles codespan with background colour', () => {
    const content = markdownToPdfContent('`code`') as PdfNode
    const span = textArray(content).find((t): t is PdfNode => typeof t === 'object' && t.background === '#e8e8e8')
    expect(span).toBeDefined()
    expect(span?.text).toBe('code')
  })

  it('handles http link as clickable styled text (allowlisted branch)', () => {
    const content = markdownToPdfContent('[**bold** plain\nmore](https://example.com)') as PdfNode
    const link = textArray(content).find((t): t is PdfNode => typeof t === 'object' && t.link === 'https://example.com')
    expect(link).toBeDefined()
    expect(link?.color).toBe('#154273')
    expect(link?.decoration).toBe('underline')
    expect(link?.text).toContain('bold')
    expect(link?.text).toContain('plain')
    expect(link?.text).toContain('more')
  })

  it('handles mailto link as clickable styled text', () => {
    const content = markdownToPdfContent('[mail](mailto:test@example.com)') as PdfNode
    const link = textArray(content).find((t): t is PdfNode => typeof t === 'object' && t.link === 'mailto:test@example.com')
    expect(link).toBeDefined()
    expect(link?.text).toBe('mail')
  })

  it('handles disallowed link by inlining its child tokens (rejected branch)', () => {
    const content = markdownToPdfContent('[plain link text](javascript:alert(1))') as PdfNode
    const parts = textArray(content)
    expect(parts.find((t): t is PdfNode => typeof t === 'object' && Boolean(t.link))).toBeUndefined()
    expect(parts.some((t: PdfPart) => typeof t === 'string' && t.includes('plain link text'))).toBe(true)
  })

  // The protocol allowlist used to be proven on the HTML renderer as well; these
  // two cases moved here when that renderer was removed.
  it('rejects a data: link', () => {
    const content = markdownToPdfContent('[klik](data:text/html,<script>alert(1)</script>)') as PdfNode
    const parts = textArray(content)
    expect(parts.find((t): t is PdfNode => typeof t === 'object' && Boolean(t.link))).toBeUndefined()
    expect(parts.every((t: PdfPart) => typeof t !== 'string' || !t.includes('data:'))).toBe(true)
  })

  it('rejects a vbscript: link', () => {
    const content = markdownToPdfContent('[klik](vbscript:alert(1))') as PdfNode
    const parts = textArray(content)
    expect(parts.find((t): t is PdfNode => typeof t === 'object' && Boolean(t.link))).toBeUndefined()
    expect(parts.every((t: PdfPart) => typeof t !== 'string' || !t.includes('vbscript:'))).toBe(true)
  })

  it('handles br as a newline', () => {
    const content = markdownToPdfContent('line one\nline two') as PdfNode
    expect(textArray(content)).toContain('\n')
  })

  it('handles text token that has nested tokens (text-with-tokens branch)', () => {
    const content = markdownToPdfContent('- alpha *beta* gamma') as PdfNode
    expect(content.ul).toBeDefined()
    const itemText = content.ul?.[0]?.text
    expect(Array.isArray(itemText)).toBe(true)
    expect((itemText as PdfPart[]).some((t: PdfPart) => typeof t === 'object' && t.italics)).toBe(true)
  })

  it('handles plain text token without nested tokens (text-without-tokens branch)', () => {
    const content = markdownToPdfContent('[just text](javascript:void(0))') as PdfNode
    expect(textArray(content).some((t: PdfPart) => typeof t === 'string' && t.includes('just text'))).toBe(true)
  })

  it('handles escaped characters (escape branch)', () => {
    const content = markdownToPdfContent('a \\* b') as PdfNode
    expect(textArray(content).some((t: PdfPart) => typeof t === 'string' && t.includes('*'))).toBe(true)
  })

  it('drops inline raw HTML instead of printing its markup', () => {
    const content = markdownToPdfContent('before <span class="x">inside</span> after') as PdfNode
    const parts = textArray(content).filter((t: PdfPart) => typeof t === 'string')
    expect(parts.some((t: string) => t.includes('<span'))).toBe(false)
    expect(parts.some((t: string) => t.includes('before'))).toBe(true)
  })

  it('handles an unknown inline token with text via the default branch (inline image)', () => {
    const content = markdownToPdfContent('see ![the alt](https://example.com/x.png) here') as PdfNode
    const parts = textArray(content)
    expect(parts.some((t: PdfPart) => typeof t === 'string' && t.includes('the alt'))).toBe(true)
    expect(parts.every((t: PdfPart) => typeof t !== 'string' || !t.includes('example.com'))).toBe(true)
  })
})

describe('markdownToPdfContent — block token handling (processBlockTokens)', () => {
  it('handles a paragraph block', () => {
    const content = markdownToPdfContent('a paragraph') as PdfNode
    expect(content.margin).toEqual([0, 0, 0, 5])
    expect(textArray(content)).toContain('a paragraph')
  })

  it('handles a heading block with computed font size', () => {
    const content = markdownToPdfContent('# Title') as PdfNode
    expect(content.bold).toBe(true)
    expect(content.fontSize).toBe(16)
    expect(content.margin).toEqual([0, 5, 0, 3])
  })

  it('clamps heading font size to a minimum of 10 for deep headings', () => {
    const content = markdownToPdfContent('###### Deep') as PdfNode
    expect(content.fontSize).toBe(10)
  })

  it('handles an ordered list (ordered branch)', () => {
    const content = markdownToPdfContent('1. first\n2. second') as PdfNode
    expect(content.ol).toBeDefined()
    expect(content.ol).toHaveLength(2)
    expect(content.ul).toBeUndefined()
  })

  it('handles an unordered list (unordered branch)', () => {
    const content = markdownToPdfContent('- one\n- two') as PdfNode
    expect(content.ul).toBeDefined()
    expect(content.ul).toHaveLength(2)
    expect(content.ol).toBeUndefined()
  })

  it('handles a fenced code block', () => {
    const content = markdownToPdfContent('```\nconst x = 1\n```') as PdfNode
    expect(content.layout).toBe('noBorders')
    expect(content.table?.body[0][0].text).toContain('const x = 1')
    expect(content.table?.body[0][0].fillColor).toBe('#e8e8e8')
  })

  it('handles a blockquote (recurses into processBlockTokens)', () => {
    const content = markdownToPdfContent('> quoted text') as PdfNode
    expect(content.layout).toBe('noBorders')
    const stack = content.table?.body[0][0].stack
    expect(Array.isArray(stack)).toBe(true)
    expect(stack?.length).toBeGreaterThan(0)
  })

  it('handles a horizontal rule as a width-adaptive bottom-border table', () => {
    const content = markdownToPdfContent('text\n\n---\n\nmore') as PdfNode
    const hr = content.stack?.find((c: PdfNode) => c.table)
    expect(hr).toBeDefined()
    expect(hr?.table?.widths).toEqual(['*'])
    expect(hr?.table?.body[0][0].border).toEqual([false, false, false, true])
    expect(hr?.canvas).toBeUndefined()
  })

  it('ignores space tokens (space branch produces no content)', () => {
    const content = markdownToPdfContent('para one\n\npara two') as PdfNode
    expect(content.stack).toHaveLength(2)
  })

  it('drops a raw HTML block instead of printing its markup', () => {
    const content = markdownToPdfContent('<div>raw block</div>')
    expect(content).toEqual({ text: '' })
  })

  it('handles an unknown block token without a string text (default false branch)', () => {
    const content = markdownToPdfContent('| a | b |\n|---|---|\n| 1 | 2 |')
    expect(content).toEqual({ text: '' })
  })
})
