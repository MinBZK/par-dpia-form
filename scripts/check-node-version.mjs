#!/usr/bin/env node
// Guard: the Node major in .node-version (used by the CI workflows) must equal
// the `FROM node:<major>` of every Containerfile under containers/.
// Dependabot bumps the Containerfiles but cannot bump .node-version, so without
// this check CI and production drift apart again.

import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')

export function parseNodeVersionFile(text) {
  const match = /^v?(\d+)(?:\.\d+){0,2}$/.exec(text.trim())
  return match ? match[1] : null
}

export function parseContainerfileMajors(text) {
  const majors = []
  for (const line of text.split('\n')) {
    const match = /^\s*FROM\s+(?:--\S+\s+)*(?:docker\.io\/library\/)?node:v?(\d+)(?:[.\-@:\s]|$)/i.exec(line)
    if (match) majors.push(match[1])
  }
  return majors
}

export function findNodeVersionViolations(nodeVersionText, containerfiles) {
  const expected = parseNodeVersionFile(nodeVersionText)
  if (expected === null) {
    return [`.node-version: cannot read a Node major from ${JSON.stringify(nodeVersionText.trim())}`]
  }
  const violations = []
  for (const [file, text] of Object.entries(containerfiles)) {
    for (const major of parseContainerfileMajors(text)) {
      if (major !== expected) {
        violations.push(`${file}: FROM node:${major} but .node-version says ${expected}`)
      }
    }
  }
  return violations
}

function listContainerfiles(dir) {
  const found = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...listContainerfiles(path))
    else if (/^Containerfile(\..+)?$/.test(entry.name)) found.push(path)
  }
  return found
}

function main() {
  const containerfiles = {}
  for (const path of listContainerfiles(join(repoRoot, 'containers'))) {
    containerfiles[relative(repoRoot, path)] = readFileSync(path, 'utf8')
  }
  const violations = findNodeVersionViolations(readFileSync(join(repoRoot, '.node-version'), 'utf8'), containerfiles)
  if (violations.length > 0) {
    console.error('Node version drift:\n' + violations.map((v) => `  ${v}`).join('\n'))
    process.exit(1)
  }
  console.log(`Node major ${parseNodeVersionFile(readFileSync(join(repoRoot, '.node-version'), 'utf8'))} matches ${Object.keys(containerfiles).length} Containerfiles.`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
