import { Marked, type Token, type MarkedToken } from 'marked'
import type { Content } from 'pdfmake/interfaces'

// ---------------------------------------------------------------------------
// Markdown → pdfmake Content
// ---------------------------------------------------------------------------

type PdfText = string | { text: string | PdfText[]; bold?: boolean; italics?: boolean; link?: string; color?: string; decoration?: string | string[]; background?: string }

// pdfmake 0.3 flattens a node whose `text` is an array and drops that node's
// styling (bpampuch/pdfmake#1174), so a mark goes onto every leaf instead. A
// decoration is added to the one a leaf already has, so a link inside a
// strikethrough keeps its underline.
function applyMark(parts: PdfText[], mark: { bold?: true; italics?: true; decoration?: string }): PdfText[] {
  return parts.map(part => {
    const leaf = typeof part === 'string' ? { text: part } : { ...part }
    if (mark.bold) leaf.bold = true
    if (mark.italics) leaf.italics = true
    if (mark.decoration) {
      leaf.decoration = leaf.decoration ? ([] as string[]).concat(leaf.decoration, mark.decoration) : mark.decoration
    }
    return leaf
  })
}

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
        parts.push(...applyMark(processInlineTokens(t.tokens), { bold: true }))
        break
      case 'em':
        parts.push(...applyMark(processInlineTokens(t.tokens), { italics: true }))
        break
      case 'del':
        parts.push(...applyMark(processInlineTokens(t.tokens), { decoration: 'lineThrough' }))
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
      default:
        parts.push((t as { text: string }).text)
        break
    }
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
              text: processInlineTokens(item.tokens) as any,
            })),
            margin: [0, 0, 0, 5],
          } as Content)
        } else {
          content.push({
            ul: t.items.map(item => ({
              text: processInlineTokens(item.tokens) as any,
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
      case 'space':
      case 'html':
        break
      default:
        // Unknown block token (e.g. a table): no pdfmake equivalent.
        break
    }
  }
  return content
}

/**
 * Parse markdown into pdfmake Content objects.
 * Handles paragraphs, bold, italic, ordered/unordered lists, headings,
 * code blocks, blockquotes and horizontal rules.
 * Unsupported tokens fall back to plain text.
 */
export function markdownToPdfContent(markdown: string): Content {
  if (!markdown) return { text: '' }

  const tokens = new Marked({ breaks: true }).lexer(markdown)
  const content = processBlockTokens(tokens)

  if (content.length === 0) return { text: '' }
  if (content.length === 1) return content[0]
  return { stack: content }
}
