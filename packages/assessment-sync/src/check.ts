import * as Y from 'yjs'
import { instanceAddress, isAnswerKey, isTaskId, parseAnswerAddress, parseInstanceAddress } from './address.js'
import { compare, isJson } from './json.js'
import { heldAddresses, LAYOUT_VERSION, parseEntry, ROOT, rootsOf, TEXT_PREFIX } from './layout.js'
import type { DocProblem, DocProblemKind } from './types.js'

const MAP_ROOTS = new Set<string>(Object.values(ROOT))

const liveItems = (type: Y.AbstractType<any>): Y.Item[] => Y.getTypeChildren(type).filter((item) => !item.deleted)

// Read from the entry map and not through doc.getMap: that would fix the type
// of a root this package does not own.
const holdsContent = (type: Y.AbstractType<any>): boolean =>
  liveItems(type).length > 0 || [...type._map.values()].some((item) => !item.deleted)

/**
 * Everything in the document that the layout does not allow, in a fixed order.
 * Empty for every document this package writes. Given a urn, a document that
 * holds another one is a problem too.
 */
export function checkDoc(doc: Y.Doc, urn?: string): DocProblem[] {
  const problems: DocProblem[] = []
  const report = (kind: DocProblemKind, where: string): void => {
    problems.push({ kind, where })
  }
  const roots = rootsOf(doc)

  const held = roots.meta.get('urn')
  if (typeof held !== 'string' || (urn !== undefined && held !== urn)) report('meta', `${ROOT.meta}#urn`)
  if (roots.meta.get('layout') !== LAYOUT_VERSION) report('meta', `${ROOT.meta}#layout`)
  for (const key of roots.meta.keys()) {
    if (key !== 'urn' && key !== 'layout') report('meta', `${ROOT.meta}#${key}`)
  }

  for (const [name, type] of [...doc.share]) {
    if (MAP_ROOTS.has(name)) {
      if (liveItems(type).length > 0) report('list-content', name)
      for (const [key, value] of doc.getMap(name)) {
        if (value instanceof Y.AbstractType) report('nested-type', `${name}#${key}`)
      }
    } else if (name.startsWith(TEXT_PREFIX)) {
      const text = doc.getText(name)
      const items = liveItems(text)
      const hasAttributes = Object.keys(text.getAttributes()).length > 0
      if (items.length === 0 && !hasAttributes) continue
      if (parseAnswerAddress(name.slice(TEXT_PREFIX.length)) === null) report('address', name)
      if (hasAttributes || items.some((item) => !(item.content instanceof Y.ContentString)))
        report('text-content', name)
    } else if (holdsContent(type)) {
      report('foreign-root', name)
    }
  }

  const isType = (value: unknown): boolean => value instanceof Y.AbstractType
  for (const [key, stored] of roots.answers) {
    if (parseAnswerAddress(key) === null) report('address', `${ROOT.answers}#${key}`)
    if (!isType(stored) && parseEntry(key, stored) === null) report('entry', `${ROOT.answers}#${key}`)
  }
  for (const [key, marker] of roots.instances) {
    if (parseInstanceAddress(key) === null) report('address', `${ROOT.instances}#${key}`)
    if (!isType(marker) && marker !== true) report('value', `${ROOT.instances}#${key}`)
  }
  for (const [key, flag] of roots.completed) {
    if (!isTaskId(key)) report('address', `${ROOT.completed}#${key}`)
    if (!isType(flag) && flag !== true) report('value', `${ROOT.completed}#${key}`)
  }
  for (const [key, value] of roots.prescan) {
    if (!isAnswerKey(key)) report('address', `${ROOT.prescan}#${key}`)
    if (!isType(value) && !isJson(value)) report('value', `${ROOT.prescan}#${key}`)
  }

  const groups = new Set<string>()
  const answers = new Set<string>()
  for (const key of roots.instances.keys()) {
    const row = parseInstanceAddress(key)
    if (row !== null) groups.add(row.group)
  }
  for (const address of heldAddresses(doc)) {
    const where = parseAnswerAddress(address)
    if (where?.group !== undefined) groups.add(where.group)
    else if (where !== null) answers.add(where.key)
  }
  for (const key of answers) {
    if (groups.has(key)) report('answer-and-group', key)
  }

  return problems.sort((a, b) => compare(a.where, b.where) || compare(a.kind, b.kind))
}

/**
 * Answers whose row has no marker: what is left when someone edited a row
 * while someone else removed it. They are part of the state until removed.
 *
 * An answer belongs to a row when its address is under the row (`2.1[3]/2.1.2`)
 * or is the row's own (`7.1[3]`, a repeatable question without sub-questions).
 */
export function orphansOf(doc: Y.Doc): string[] {
  const { instances } = rootsOf(doc)
  const groups = new Set<string>()
  for (const marker of instances.keys()) {
    const row = parseInstanceAddress(marker)
    if (row !== null) groups.add(row.group)
  }
  const orphans: string[] = []
  for (const address of heldAddresses(doc)) {
    const where = parseAnswerAddress(address)
    if (where === null) continue
    const row = where.group === undefined ? parseInstanceAddress(where.key) : where
    if (row === null || instances.has(instanceAddress(row.group, row.index))) continue
    // The form shows row 0 of a group without rows unasked, so its own answer
    // needs no marker.
    const isDefaultRow = where.group === undefined && row.index === 0 && !groups.has(row.group)
    if (!isDefaultRow) orphans.push(address)
  }
  return orphans.sort(compare)
}
