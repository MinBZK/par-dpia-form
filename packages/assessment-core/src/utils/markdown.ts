import { Marked, type Tokens, type Token, type MarkedToken } from 'marked'
import type { Content } from 'pdfmake/interfaces'

// ---------------------------------------------------------------------------
// Markdown → pdfmake Content
// ---------------------------------------------------------------------------

type PdfText = string | { text: string | PdfText[]; bold?: boolean; italics?: boolean; link?: string; color?: string; decoration?: string; background?: string }

function flattenToString(tokens: Token[]): string {
  return tokens.map(token => {
    const t = token as MarkedToken
    if ('tokens' in t && t.tokens) return flattenToString(t.tokens)
    if ('text' in t) return (t as { text: string }).text
    return ''
  }).join('')
}

function processInlineTokens(tokens: Token[]): PdfText[] {
  const parts: PdfText[] = []
  for (const token of tokens) {
    const t = token as MarkedToken
    switch (t.type) {
      case 'strong':
        parts.push({ text: processInlineTokens(t.tokens), bold: true })
        break
      case 'em':
        parts.push({ text: processInlineTokens(t.tokens), italics: true })
        break
      case 'del':
        parts.push({ text: processInlineTokens(t.tokens), decoration: 'lineThrough' })
        break
      case 'codespan':
        parts.push({ text: t.text, background: '#e8e8e8' } as PdfText)
        break
      case 'link':
        // pdfmake requires link text to be a flat string for clickable links
        if (/^https?:\/\/|^mailto:/i.test(t.href)) {
          parts.push({ text: flattenToString(t.tokens), link: t.href, color: '#154273', decoration: 'underline' })
        } else {
          parts.push(...processInlineTokens(t.tokens))
        }
        break
      case 'br':
        parts.push('\n')
        break
      case 'text':
        if (t.tokens) {
          parts.push(...processInlineTokens(t.tokens))
        } else {
          parts.push(t.text)
        }
        break
      case 'escape':
        parts.push(t.text)
        break
      case 'html':
        // Raw HTML is dropped, not printed as literal markup.
        break
      case 'checkbox':
        // Not ☑/☐: RijksoverheidSansText carries 231 glyphs and no symbols, so a
        // unicode box comes out as a notdef block. The markdown markers render
        // and stay unambiguous.
        parts.push(t.checked ? '[x] ' : '[ ] ')
        break
      default:
        parts.push((t as { text: string }).text)
        break
    }
  }
  return parts
}

// A loose list item wraps its content in paragraphs, a tight one hands over the
// inline tokens directly. Unwrapping makes both shapes reach the inline
// handling, which is where a task marker becomes a checkbox; marked also keeps
// the literal marker in a loose paragraph's `text`, so that field must not be
// used as a fallback here.
function processListItemTokens(tokens: Token[]): PdfText[] {
  const parts: PdfText[] = []
  for (const token of tokens) {
    if (token.type === 'space') continue
    if (token.type === 'paragraph') {
      if (parts.length > 0) parts.push('\n')
      parts.push(...processInlineTokens((token as Tokens.Paragraph).tokens))
      continue
    }
    parts.push(...processInlineTokens([token]))
  }
  return parts
}

function processBlockTokens(tokens: Token[]): Content[] {
  const content: Content[] = []
  for (const token of tokens) {
    const t = token as MarkedToken
    switch (t.type) {
      case 'paragraph':
        content.push({ text: processInlineTokens(t.tokens) as any, margin: [0, 0, 0, 5] })
        break
      case 'heading': {
        const fontSize = Math.max(10, 16 - (t.depth - 1) * 2)
        content.push({ text: processInlineTokens(t.tokens) as any, bold: true, fontSize, margin: [0, 5, 0, 3] })
        break
      }
      case 'list':
        if (t.ordered) {
          content.push({
            ol: t.items.map(item => ({
              text: processListItemTokens(item.tokens) as any,
            })),
            margin: [0, 0, 0, 5],
          } as Content)
        } else {
          content.push({
            ul: t.items.map(item => ({
              text: processListItemTokens(item.tokens) as any,
            })),
            margin: [0, 0, 0, 5],
          } as Content)
        }
        break
      case 'code':
        content.push({
          margin: [0, 3, 0, 5],
          table: {
            widths: ['*'],
            body: [[{
              text: t.text,
              fillColor: '#e8e8e8',
              margin: [6, 4, 6, 4],
            }]],
          },
          layout: 'noBorders',
        } as Content)
        break
      case 'blockquote':
        content.push({
          margin: [0, 4, 0, 0],
          table: {
            widths: ['*'],
            body: [[{
              stack: processBlockTokens(t.tokens),
              fillColor: '#e8e8e8',
              color: '#333',
              margin: [6, 4, 6, 0],
            }]],
          },
          layout: 'noBorders',
        } as Content)
        break
      case 'hr':
        content.push({
          table: { widths: ['*'], body: [[{ text: '', border: [false, false, false, true] }]] },
          margin: [0, 5, 0, 5],
        } as Content)
        break
      case 'table':
        // No pdfmake table: the editor does not render a markdown table either,
        // so the PDF shows the same pipe lines the user typed.
        content.push({ text: t.raw.trimEnd(), margin: [0, 0, 0, 5] })
        break
      case 'space':
      case 'html':
        break
      default:
        // A link reference definition produces no output of its own.
        break
    }
  }
  return content
}

// A line indented four spaces is prose here, not a code block: nldd-text-editor
// shows it as text, and the PDF has to show what the editor showed. Marked has
// no disable(), so the tokenizer for indented code never matches; a fenced block
// is still code.
const noIndentedCode = { code: () => undefined }

/**
 * Parse markdown into pdfmake Content objects.
 * Handles paragraphs, bold, italic, ordered/unordered lists, task lists,
 * headings, fenced code blocks, blockquotes and horizontal rules. A table keeps
 * the pipe lines as plain text, which is what the editor shows too.
 */
export function markdownToPdfContent(markdown: string): Content {
  if (!markdown) return { text: '' }

  const tokens = new Marked({ breaks: true, tokenizer: noIndentedCode }).lexer(markdown)
  const content = processBlockTokens(tokens)

  if (content.length === 0) return { text: '' }
  if (content.length === 1) return content[0]
  return { stack: content }
}
