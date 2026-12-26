#!/usr/bin/env node
// Regression guard for NLDD design-system issue #558.
//
// nldd-modal-dialog, nldd-inline-dialog and nldd-banner render their
// slot="actions" children in an internal nldd-button-group, whose stylesheet
// hides ::slotted(:nth-child(n + 4)). :nth-child counts ALL element children of
// the host, default-slot content included, so three content elements in front
// of the buttons hide them. Every slot="actions" child must therefore come
// before every other direct element child.
//
// <template> wrappers (v-if/v-else/v-for) are transparent: Vue renders their
// children as siblings of the host's other children.
//
// Not checked: a fourth action, which the same rule hides whatever the order.

import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', 'generated'])
const TARGETS = ['apps', 'packages']
const GUARDED = new Set(['nldd-modal-dialog', 'nldd-inline-dialog', 'nldd-banner'])
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
const RAW_TEXT = new Set(['script', 'style'])

// Yields { type: 'open' | 'close', tag, line, selfClosing, attrs } for every tag.
// Attribute values may contain `>` inside quotes. Comments and the raw text of
// script/style blocks are skipped.
function* tokenize(src) {
  let i = 0
  let line = 1
  const advance = to => {
    for (; i < to; i++) if (src[i] === '\n') line++
  }
  while (i < src.length) {
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4)
      advance(end === -1 ? src.length : end + 3)
      continue
    }
    if (src.startsWith('{{', i)) {
      const end = src.indexOf('}}', i + 2)
      advance(end === -1 ? src.length : end + 2)
      continue
    }
    const close = /^<\/([A-Za-z][^\s>/]*)\s*>/.exec(src.slice(i, i + 200))
    if (close) {
      yield { type: 'close', tag: close[1].toLowerCase(), line }
      advance(i + close[0].length)
      continue
    }
    if (src[i] === '<' && /[A-Za-z]/.test(src[i + 1] ?? '')) {
      const startLine = line
      let j = i + 1
      while (j < src.length && !/[\s/>]/.test(src[j])) j++
      const tag = src.slice(i + 1, j).toLowerCase()
      const attrs = []
      let selfClosing = false
      while (j < src.length) {
        while (j < src.length && /\s/.test(src[j])) j++
        if (src[j] === '>') {
          j++
          break
        }
        if (src[j] === '/' && src[j + 1] === '>') {
          selfClosing = true
          j += 2
          break
        }
        let k = j
        while (k < src.length && !/[\s=>]/.test(src[k]) && !(src[k] === '/' && src[k + 1] === '>')) k++
        const name = src.slice(j, k)
        j = k
        let value = null
        while (j < src.length && /\s/.test(src[j])) j++
        if (src[j] === '=') {
          j++
          while (j < src.length && /\s/.test(src[j])) j++
          const q = src[j]
          if (q === '"' || q === "'") {
            const end = src.indexOf(q, j + 1)
            value = src.slice(j + 1, end === -1 ? src.length : end)
            j = end === -1 ? src.length : end + 1
          } else {
            k = j
            while (k < src.length && !/[\s>]/.test(src[k])) k++
            value = src.slice(j, k)
            j = k
          }
        }
        if (name) attrs.push({ name, value })
        else j++
      }
      advance(j)
      yield { type: 'open', tag, line: startLine, selfClosing, attrs }
      if (RAW_TEXT.has(tag) && !selfClosing) {
        const end = src.toLowerCase().indexOf(`</${tag}`, i)
        advance(end === -1 ? src.length : end)
      }
      continue
    }
    advance(i + 1)
  }
}

// Returns one violation per guarded element that has a non-action element
// child in front of a slot="actions" child.
export function findActionOrderViolations(src) {
  const violations = []
  const stack = []
  for (const tok of tokenize(src)) {
    if (tok.type === 'close') {
      const idx = stack.map(e => e.tag).lastIndexOf(tok.tag)
      if (idx !== -1) stack.length = idx
      continue
    }
    const parent = [...stack].reverse().find(e => e.tag !== 'template')
    const entry = { tag: tok.tag, line: tok.line, firstContent: null, reported: false }
    if (tok.tag !== 'template' && parent && GUARDED.has(parent.tag)) {
      const isAction = tok.attrs.some(a => a.name === 'slot' && a.value === 'actions')
      if (!isAction) parent.firstContent ??= tok.tag
      else if (parent.firstContent && !parent.reported) {
        parent.reported = true
        violations.push({ line: parent.line, tag: parent.tag, child: parent.firstContent })
      }
    }
    if (!tok.selfClosing && !VOID.has(tok.tag)) stack.push(entry)
  }
  return violations
}

function collectVueFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...collectVueFiles(join(dir, entry.name)))
    } else if (entry.name.endsWith('.vue')) {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

function main() {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const files = []
  for (const group of TARGETS) {
    const groupDir = join(root, group)
    if (!existsSync(groupDir)) continue
    for (const pkg of readdirSync(groupDir, { withFileTypes: true })) {
      const src = join(groupDir, pkg.name, 'src')
      if (pkg.isDirectory() && existsSync(src)) files.push(...collectVueFiles(src))
    }
  }

  const lines = []
  for (const file of files.sort()) {
    const rel = file.slice(root.length).replace(/\\/g, '/')
    for (const v of findActionOrderViolations(readFileSync(file, 'utf8'))) {
      lines.push(`${rel}:${v.line}: ${v.tag} has ${v.child} before its slot="actions" buttons`)
    }
  }

  if (lines.length === 0) {
    console.log(`✓ Dialog action order guard: ${files.length} file(s), no violations.`)
    return
  }
  console.error(`✗ Dialog action order guard: ${lines.length} violation(s).\n`)
  for (const l of lines) console.error(`  ${l}`)
  console.error('\nnldd-button-group hides ::slotted(:nth-child(n + 4)) and :nth-child counts the dialog\'s content too (NLDD issue #558). Put the slot="actions" elements first: they render in their own slot, so the visual and focus order does not change.')
  process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
}
