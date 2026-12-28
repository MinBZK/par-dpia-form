import { describe, it, expect } from 'vitest'
import { markdownToPdfContent } from '../src/utils/markdown'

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
  decoration?: string
  margin?: number[]
  fontSize?: number
  layout?: string
  canvas?: unknown
  fillColor?: string
  border?: boolean[]
  table?: { widths?: string[]; body: PdfNode[][] }
}
type PdfPart = string | PdfNode

describe('markdownToPdfContent', () => {
  it('returns empty text for empty input', () => {
    expect(markdownToPdfContent('')).toEqual({ text: '' })
  })

  it('returns a paragraph for plain text', () => {
    const content = markdownToPdfContent('Hello') as PdfNode
    expect(content.text).toBeDefined()
    // The text array should contain 'Hello'
    const texts = Array.isArray(content.text) ? content.text : [content.text]
    expect(texts).toContain('Hello')
  })

  it('renders bold text with bold: true', () => {
    const content = markdownToPdfContent('**bold**') as PdfNode
    const texts = Array.isArray(content.text) ? content.text : [content.text]
    const boldItem = texts.find((t): t is PdfNode => typeof t === 'object' && Boolean(t.bold))
    expect(boldItem).toBeDefined()
  })

  it('renders italic text with italics: true', () => {
    const content = markdownToPdfContent('*italic*') as PdfNode
    const texts = Array.isArray(content.text) ? content.text : [content.text]
    const italicItem = texts.find((t): t is PdfNode => typeof t === 'object' && Boolean(t.italics))
    expect(italicItem).toBeDefined()
  })

  it('renders unordered list with ul property', () => {
    const content = markdownToPdfContent('- item 1\n- item 2') as PdfNode
    expect(content.ul).toBeDefined()
    expect(content.ul).toHaveLength(2)
  })

  it('renders ordered list with ol property', () => {
    const content = markdownToPdfContent('1. first\n2. second') as PdfNode
    expect(content.ol).toBeDefined()
    expect(content.ol).toHaveLength(2)
  })

  it('returns a stack for multiple block elements', () => {
    const content = markdownToPdfContent('Paragraph 1\n\nParagraph 2') as PdfNode
    expect(content.stack).toBeDefined()
    expect(content.stack).toHaveLength(2)
  })

  it('converts single newlines to line breaks', () => {
    const content = markdownToPdfContent('line one\nline two') as PdfNode
    const texts = Array.isArray(content.text) ? content.text : [content.text]
    expect(texts).toContain('\n')
  })

  it('handles mixed content', () => {
    const content = markdownToPdfContent('**bold** and *italic*') as PdfNode
    const texts = Array.isArray(content.text) ? content.text : [content.text]
    expect(texts.length).toBeGreaterThan(1)
  })
})
