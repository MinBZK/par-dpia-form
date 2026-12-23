#!/usr/bin/env node
// Guard for the built standalone form: its CSP must allow the one script and
// the styles it consists of. A hash that is off by one character opens as an
// empty page, and no test of the sources sees it.
//
// The HTML parser may change script text (U+0000 becomes U+FFFD, CRLF becomes
// LF) and the browser hashes what the parser returns. So this compares the
// hashes with the parsed text, not with the bytes in the file.
//
// Run after the build of apps/standalone-form. Takes another build directory
// as an optional argument.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const { JSDOM } = createRequire(join(repoRoot, 'apps/standalone-form/package.json'))('jsdom')

const DIRECTIVES = { script: 'script-src', style: 'style-src' }

function hashesIn(policy, directive) {
  const sources = policy.split(';').map((part) => part.trim().split(/\s+/)).find(([name]) => name === directive)
  return new Set((sources ?? []).filter((source) => source.startsWith("'sha256-")))
}

export function headerPolicy(conf) {
  return /^add_header Content-Security-Policy "([^"]*)" always;$/m.exec(conf)?.[1]
}

/** `html` is a string or, to include the encoding sniffing, the bytes of the file. */
export function findCspViolations(html, conf) {
  const { document } = new JSDOM(html).window
  const policies = {
    'the <meta> in index.html': document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content,
    'csp-standalone.conf': headerPolicy(conf),
  }
  const violations = []

  if (document.querySelectorAll('script:not([src])').length === 0) {
    violations.push('index.html has no inline script')
  }

  for (const [where, policy] of Object.entries(policies)) {
    if (!policy) {
      violations.push(`no Content-Security-Policy in ${where}`)
      continue
    }
    for (const [tag, directive] of Object.entries(DIRECTIVES)) {
      const allowed = hashesIn(policy, directive)
      document.querySelectorAll(`${tag}:not([src])`).forEach((element, index) => {
        const hash = `'sha256-${createHash('sha256').update(element.textContent).digest('base64')}'`
        if (!allowed.has(hash)) {
          violations.push(`${where} blocks inline ${tag} ${index + 1}: the browser computes ${hash}`)
        }
      })
    }
  }

  return violations
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2] ?? join(repoRoot, 'apps/standalone-form/dist')
  const violations = findCspViolations(
    readFileSync(join(dist, 'index.html')),
    readFileSync(join(dist, 'csp-standalone.conf'), 'utf8'),
  )

  if (violations.length > 0) {
    console.error('The built standalone form does not match its own CSP and opens as an empty page:\n')
    for (const violation of violations) console.error(`  ${violation}`)
    process.exit(1)
  }

  console.log('Standalone form: every inline script and style matches the CSP in index.html and csp-standalone.conf.')
}
