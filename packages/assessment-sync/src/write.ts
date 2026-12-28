import * as Y from 'yjs'
import { answerAddress, assertAnswerAddress, instanceAddress, isTaskId } from './address.js'
import type { ParsedAnswerAddress, Row } from './address.js'
import { applyChanges } from './diff.js'
import { InvalidAddressError } from './errors.js'
import { docJson, jsonEqual, toWellFormed } from './json.js'
import { heldAddresses, parseEntry, rawText, rootsOf, TEXT_PREFIX, textLength } from './layout.js'
import { diffText } from './text.js'
import type { Json, TextChange } from './types.js'
import { changesFromEditor } from './view.js'

function clearText(doc: Y.Doc, address: string): boolean {
  const length = textLength(doc, address)
  if (length === 0) return false
  doc.getText(TEXT_PREFIX + address).delete(0, length)
  return true
}

function store(doc: Y.Doc, address: string, same: boolean, entry: { [tag: string]: Json }): boolean {
  const cleared = clearText(doc, address)
  if (same) return cleared
  rootsOf(doc).answers.set(address, entry)
  return true
}

export function putValue(doc: Y.Doc, address: string, next: Json): boolean {
  const entry = parseEntry(address, rootsOf(doc).answers.get(address))
  return store(doc, address, entry?.kind === 'value' && jsonEqual(entry.value, next), { v: next })
}

export function putRaw(doc: Y.Doc, address: string, next: Json): boolean {
  const entry = parseEntry(address, rootsOf(doc).answers.get(address))
  return store(doc, address, entry?.kind === 'raw' && jsonEqual(entry.raw, next), { r: next })
}

/** Carry out changes that are in order and do not overlap. */
export function changeText(text: Y.Text, changes: readonly TextChange[]): void {
  // Last change first: the offsets refer to the text before any change.
  for (const change of [...changes].reverse()) {
    if (change.to > change.from) text.delete(change.from, change.to - change.from)
    if (change.insert !== '') text.insert(change.from, change.insert)
  }
}

// Whether an answer holds something that is not text and not empty.
function holdsValue(doc: Y.Doc, address: string): boolean {
  const stored = rootsOf(doc).answers.get(address)
  const entry = parseEntry(address, stored)
  const isText = entry?.kind === 'text' || textLength(doc, address) > 0
  const isEmpty = stored === undefined || (entry?.kind === 'value' && (entry.value === null || entry.value === ''))
  return !isText && !isEmpty
}

export function putText(doc: Y.Doc, address: string, next: string): boolean {
  const { answers } = rootsOf(doc)
  const entry = parseEntry(address, answers.get(address))
  if (next !== '' && holdsValue(doc, address)) {
    // A value that holds content stays last-writer-wins. Two replicas that both
    // turned it into text would each insert the same content.
    return store(doc, address, entry?.kind === 'value' && entry.value === next, { v: next })
  }
  if (entry?.kind !== 'text') answers.set(address, { t: 1 })
  const text = doc.getText(TEXT_PREFIX + address)
  const changes = diffText(text.toString(), next)
  changeText(text, changes)
  return entry?.kind !== 'text' || changes.length > 0
}

export function dropAnswer(doc: Y.Doc, address: string): boolean {
  const { answers } = rootsOf(doc)
  const cleared = clearText(doc, address)
  if (!answers.has(address)) return cleared
  answers.delete(address)
  return true
}

// A row without a link is in the row with its own number, as in a state.
function linkRow(doc: Y.Doc, row: Row, around: Row): boolean {
  const address = answerAddress(around.group, row)
  if (around.index !== row.index) return putRaw(doc, address, around.index)
  const isLinked = parseEntry(address, rootsOf(doc).answers.get(address))?.kind === 'raw'
  return isLinked && dropAnswer(doc, address)
}

/**
 * Add a row. For a group in another group `around` is the row that it stands
 * in. A row that is there already goes to that one, and stays where it is
 * without it.
 */
export function addInstance(doc: Y.Doc, group: string, index: number, around?: Row): boolean {
  const marker = instanceAddress(group, index)
  // Both are checked before the first write: an error halfway leaves what was written.
  if (around !== undefined) instanceAddress(around.group, around.index)
  return doc.transact(() => {
    const { instances } = rootsOf(doc)
    const isNew = !instances.has(marker)
    if (isNew) instances.set(marker, true)
    const isMoved = around !== undefined && linkRow(doc, { group, index }, around)
    return isNew || isMoved
  })
}

// An answer under a row without a marker is an orphan, which the server
// removes. So a write makes sure the row is there, as far as this document
// knows. Not for a row's own answer (`7.1[0]`): the same address is a loose
// answer in a state rebuilt from the edits, and a marker would make its key a group.
function markRow(doc: Y.Doc, where: ParsedAnswerAddress): boolean {
  return where.group !== undefined && addInstance(doc, where.group, where.index)
}

/**
 * Write an answer as one last-writer-wins value. An answer under a row
 * (`2.1[3]/2.1.2`) gets the row's marker with it when this document has none.
 * Each function below returns false when the document already held what was asked.
 */
export function setValue(doc: Y.Doc, address: string, value: Json): boolean {
  const where = assertAnswerAddress(address)
  const next = docJson(value)
  return doc.transact(() => {
    const marked = markRow(doc, where)
    return putValue(doc, address, next) || marked
  })
}

/**
 * Write an answer as text that merges per character, with the row's marker
 * like `setValue`. An answer that holds a value with content keeps that kind
 * and is overwritten as a whole, unless the new text is empty: then there is
 * nothing to copy and it becomes text.
 */
export function setText(doc: Y.Doc, address: string, text: string): boolean {
  const where = assertAnswerAddress(address)
  const next = toWellFormed(text)
  return doc.transact(() => {
    const marked = markRow(doc, where)
    return putText(doc, address, next) || marked
  })
}

/**
 * Write what changed in an answer, by position in the text `rawText` gives.
 * Unlike `setText` it touches nothing else, so what a colleague wrote in the
 * meantime stays. The answer becomes text with its first character, and gets
 * its row's marker. One that holds a value with content is overwritten as a
 * whole, like in `setText`.
 */
export function editText(doc: Y.Doc, address: string, changes: readonly TextChange[]): boolean {
  const where = assertAnswerAddress(address)
  if (changes.length === 0) return false
  const wellFormed = changes.map((change) => ({ ...change, insert: toWellFormed(change.insert) }))
  doc.transact(() => {
    markRow(doc, where)
    if (holdsValue(doc, address)) {
      putText(doc, address, applyChanges(rawText(doc, address), wellFormed))
      return
    }
    const { answers } = rootsOf(doc)
    if (parseEntry(address, answers.get(address))?.kind !== 'text') answers.set(address, { t: 1 })
    changeText(doc.getText(TEXT_PREFIX + address), wellFormed)
  })
  return true
}

/**
 * Write what a person made of an answer in an editor that shows what the
 * document holds. `value` is the whole text of the editor after the edit,
 * `caret` the end of its selection.
 */
export function typeInText(doc: Y.Doc, address: string, value: string, caret: number): boolean {
  return editText(doc, address, changesFromEditor(rawText(doc, address), value, caret))
}

export function removeAnswer(doc: Y.Doc, address: string): boolean {
  assertAnswerAddress(address)
  return doc.transact(() => dropAnswer(doc, address))
}

/**
 * Remove a row with every answer that belongs to it: the answers under it, and
 * the answer at the row's own address. That last one is how the state holds a
 * repeatable question without sub-questions.
 */
export function removeInstance(doc: Y.Doc, group: string, index: number): boolean {
  const marker = instanceAddress(group, index)
  return doc.transact(() => {
    const { instances } = rootsOf(doc)
    let changed = instances.has(marker)
    instances.delete(marker)
    for (const address of heldAddresses(doc)) {
      if (address !== marker && !address.startsWith(`${marker}/`)) continue
      dropAnswer(doc, address)
      changed = true
    }
    return changed
  })
}

export function setCompleted(doc: Y.Doc, taskId: string, completed: boolean): boolean {
  if (!isTaskId(taskId)) throw new InvalidAddressError(`"${taskId}" is not a task id`)
  const map = rootsOf(doc).completed
  if (map.has(taskId) === completed) return false
  if (completed) map.set(taskId, true)
  else map.delete(taskId)
  return true
}
