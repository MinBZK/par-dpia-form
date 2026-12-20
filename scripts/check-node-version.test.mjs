import { test } from 'node:test'
import assert from 'node:assert/strict'

import { findNodeVersionViolations, parseNodeVersionFile, parseContainerfileMajors } from './check-node-version.mjs'

const DIGEST = 'sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5'

test('parses .node-version with newline, v prefix and full versions', () => {
  assert.equal(parseNodeVersionFile('26\n'), '26')
  assert.equal(parseNodeVersionFile('v26\n'), '26')
  assert.equal(parseNodeVersionFile('  26.1.0  \n'), '26')
  assert.equal(parseNodeVersionFile('lts/*'), null)
  assert.equal(parseNodeVersionFile(''), null)
})

test('parses FROM lines with minor version, digest, alias and platform flag', () => {
  assert.deepEqual(parseContainerfileMajors('FROM node:26.1-alpine\n'), ['26'])
  assert.deepEqual(parseContainerfileMajors(`FROM node:26-alpine@${DIGEST} AS build\n`), ['26'])
  assert.deepEqual(parseContainerfileMajors('FROM --platform=linux/amd64 node:22-alpine\n'), ['22'])
  assert.deepEqual(parseContainerfileMajors('FROM node:26\n'), ['26'])
  assert.deepEqual(parseContainerfileMajors('from node:26-alpine\n'), ['26'])
})

test('ignores other images, comments and COPY --from', () => {
  assert.deepEqual(parseContainerfileMajors('FROM nginx:1.27\n# FROM node:18\nCOPY --from=node:20 /a /b\n'), [])
})

test('passes when every Containerfile matches', () => {
  const files = {
    'containers/a/Containerfile': `FROM node:26-alpine@${DIGEST} AS build\nFROM node:26-alpine@${DIGEST}\n`,
    'containers/b/Containerfile.dev': 'FROM node:26.1-alpine\n',
  }
  assert.deepEqual(findNodeVersionViolations('v26\n', files), [])
})

test('names the file and both majors on a mismatch', () => {
  const files = {
    'containers/a/Containerfile': 'FROM node:26-alpine\n',
    'containers/b/Containerfile.dev': 'FROM node:24-alpine\n',
  }
  assert.deepEqual(findNodeVersionViolations('26\n', files), [
    'containers/b/Containerfile.dev: FROM node:24 but .node-version says 26',
  ])
})

test('reports an unreadable .node-version', () => {
  const [msg] = findNodeVersionViolations('lts/*\n', {})
  assert.match(msg, /^\.node-version: cannot read a Node major/)
})
