import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findActionOrderViolations as find } from './check-dialog-actions.mjs'

const tpl = body => `<template>\n${body}\n</template>\n`

test('actions first passes', () => {
  const src = tpl(`<nldd-modal-dialog>
  <nldd-button slot="actions" text="Ok" />
  <p>a</p><p>b</p><p>c</p>
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [])
})

test('content before actions fails with the dialog line and first offender', () => {
  const src = tpl(`<nldd-modal-dialog>
  <p>a</p>
  <nldd-button slot="actions" text="Ok" />
  <nldd-button slot="actions" text="Nee" />
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [{ line: 2, tag: 'nldd-modal-dialog', child: 'p' }])
})

test('content inside a template wrapper before the actions fails', () => {
  const src = tpl(`<nldd-modal-dialog>
  <template v-if="x"><p>a</p></template>
  <nldd-button slot="actions" />
</nldd-modal-dialog>`)
  assert.equal(find(src).length, 1)
  assert.equal(find(src)[0].child, 'p')
})

test('actions inside a template wrapper first passes', () => {
  const src = tpl(`<nldd-modal-dialog>
  <template v-if="x"><nldd-button slot="actions" /></template>
  <template v-else><nldd-button slot="actions" /></template>
  <p>a</p>
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [])
})

test('dialog with only actions passes', () => {
  assert.deepEqual(find(tpl(`<nldd-modal-dialog><nldd-button slot="actions" /></nldd-modal-dialog>`)), [])
})

test('dialog without actions passes', () => {
  assert.deepEqual(find(tpl(`<nldd-modal-dialog><p>a</p><p>b</p></nldd-modal-dialog>`)), [])
})

test('> inside a quoted attribute does not end the tag', () => {
  const src = tpl(`<nldd-modal-dialog :text="a > b ? 'x' : 'y'">
  <p>a</p>
  <nldd-button slot="actions" :text="c > d ? 'x' : 'y'" />
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [{ line: 2, tag: 'nldd-modal-dialog', child: 'p' }])
})

test('attributes spanning lines are handled', () => {
  const src = tpl(`<nldd-modal-dialog
  heading="x"
  :open="open"
>
  <nldd-button
    slot="actions"
    text="Ok"
  />
  <p>a</p>
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [])
})

test('comments between children are ignored', () => {
  const src = tpl(`<nldd-modal-dialog>
  <!-- <p>not an element</p> -->
  <nldd-button slot="actions" />
  <!-- note -->
  <p>a</p>
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [])
})

test('text does not count as content', () => {
  assert.deepEqual(find(tpl(`<nldd-modal-dialog>hello {{ a < b }}<nldd-button slot="actions" /></nldd-modal-dialog>`)), [])
})

test('only direct children count: the wrapping div is the offender', () => {
  const src = tpl(`<nldd-modal-dialog>
  <div><p>a</p></div>
  <nldd-button slot="actions" />
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [{ line: 2, tag: 'nldd-modal-dialog', child: 'div' }])
})

test('actions nested in a content child are not direct actions', () => {
  const src = tpl(`<nldd-modal-dialog><div><nldd-button slot="actions" /></div></nldd-modal-dialog>`)
  assert.deepEqual(find(src), [])
})

test('nldd-banner and nldd-inline-dialog are checked', () => {
  const src = tpl(`<nldd-banner><p>a</p><nldd-button slot="actions" /></nldd-banner>
<nldd-inline-dialog><p>a</p><nldd-button slot="actions" /></nldd-inline-dialog>`)
  assert.deepEqual(find(src).map(v => [v.tag, v.line]), [['nldd-banner', 2], ['nldd-inline-dialog', 3]])
})

test('banner whose only child is the actions group passes', () => {
  assert.deepEqual(find(tpl(`<nldd-banner><nldd-button-group slot="actions"><nldd-button /></nldd-button-group></nldd-banner>`)), [])
})

test('other tags are ignored', () => {
  assert.deepEqual(find(tpl(`<nldd-card><p>a</p><nldd-button slot="actions" /></nldd-card>`)), [])
})

test('nested dialogs are tracked independently', () => {
  const src = tpl(`<nldd-modal-dialog>
  <nldd-button slot="actions" />
  <nldd-modal-dialog>
    <p>a</p>
    <nldd-button slot="actions" />
  </nldd-modal-dialog>
</nldd-modal-dialog>`)
  assert.deepEqual(find(src), [{ line: 4, tag: 'nldd-modal-dialog', child: 'p' }])
})

test('self-closing and void elements do not break the stack', () => {
  const src = tpl(`<nldd-modal-dialog><br><nldd-icon name="x" /><nldd-button slot="actions" /></nldd-modal-dialog>`)
  assert.deepEqual(find(src), [{ line: 2, tag: 'nldd-modal-dialog', child: 'br' }])
})

test('script and style blocks are skipped', () => {
  const src = tpl(`<nldd-modal-dialog><nldd-button slot="actions" /></nldd-modal-dialog>`) +
    `<script setup>const s = '<nldd-modal-dialog><p></p><nldd-button slot="actions">'</script>`
  assert.deepEqual(find(src), [])
})
