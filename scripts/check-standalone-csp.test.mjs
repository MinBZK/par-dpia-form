import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { findCspViolations } from './check-standalone-csp.mjs'

const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`
const policy = (script, style) => `default-src 'self'; script-src 'self' ${hash(script)}; style-src 'self' ${hash(style)};`
const page = (csp, script, style) =>
  `<html><head><meta http-equiv="Content-Security-Policy" content="${csp}"><style>${style}</style></head><body><script type="module">${script}</script></body></html>`
const conf = (csp) => `add_header Content-Security-Policy "${csp}" always;\n`

const SCRIPT = 'a(`é`)'
const STYLE = '.a{color:red}'
const GOOD = policy(SCRIPT, STYLE)

test('accepts a page whose hashes match', () => {
  assert.deepEqual(findCspViolations(page(GOOD, SCRIPT, STYLE), conf(GOOD)), [])
})

// The fault this guard exists for: hashed as written, read back differently.
for (const [name, char] of [['U+0000', '\0'], ['CRLF', '\r\n']]) {
  test(`flags a script that is hashed with a raw ${name} in it`, () => {
    const script = `a(\`${char}\`)`
    const csp = policy(script, STYLE)
    const violations = findCspViolations(page(csp, script, STYLE), conf(csp))
    assert.equal(violations.length, 2)
    assert.match(violations[0], /<meta> in index\.html blocks inline script 1/)
    assert.match(violations[1], /csp-standalone\.conf blocks inline script 1/)
  })
}

test('flags a style that does not match', () => {
  const violations = findCspViolations(page(GOOD, SCRIPT, '.b{}'), conf(GOOD))
  assert.equal(violations.length, 2)
  assert.match(violations[0], /blocks inline style 1/)
})

test('flags a nginx header that differs from the page', () => {
  const violations = findCspViolations(page(GOOD, SCRIPT, STYLE), conf(policy('other', STYLE)))
  assert.equal(violations.length, 1)
  assert.match(violations[0], /^csp-standalone\.conf blocks inline script/)
})

// A style hash does not allow a script.
test('flags a hash that is in the wrong directive', () => {
  const csp = `script-src 'self'; style-src 'self' ${hash(SCRIPT)} ${hash(STYLE)};`
  assert.equal(findCspViolations(page(csp, SCRIPT, STYLE), conf(csp)).length, 2)
})

test('flags a missing policy and a page without a script', () => {
  assert.deepEqual(findCspViolations('<html><head></head><body></body></html>', ''), [
    'index.html has no inline script',
    'no Content-Security-Policy in the <meta> in index.html',
    'no Content-Security-Policy in csp-standalone.conf',
  ])
})
