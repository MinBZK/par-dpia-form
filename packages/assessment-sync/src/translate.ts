import * as Y from 'yjs'
import {
  answerAddress,
  instanceAddress,
  isAnswerKey,
  isTaskId,
  parseAnswerAddress,
  parseInstanceAddress,
  taskIdOf,
} from './address.js'
import { checkDoc } from './check.js'
import { InvalidAddressError, InvalidStateError, MalformedDocError } from './errors.js'
import { compare, docJson, isAnswerObject, isJson, isPlainObject, jsonEqual, toWellFormed } from './json.js'
import { heldAddresses, LAYOUT_VERSION, parseEntry, readEntry, ROOT, rootsOf, textLength } from './layout.js'
import type { AssessmentState, GroupedAnswers, IndexedGroupElement, IsText, Json } from './types.js'
import { dropAnswer, putRaw, putText, putValue } from './write.js'

export const OUTPUT_SCHEMA_URL =
  'https://github.com/MinBZK/par-dpia-form/blob/main/schemas/assessment-output.v2.schema.json'

type FlatAnswer = { value: Json; info: Record<string, unknown> } | { raw: Json }

interface FlatState {
  urn: string
  answers: Map<string, FlatAnswer>
  instances: Set<string>
  completed: Set<string>
  prescan: Map<string, Json>
}

// The urn without the version at its end.
const questionnaireOf = (urn: unknown): string => String(urn).replace(/:[^:]*$/, '')

function flattenState(state: unknown): FlatState {
  if (!isPlainObject(state) || !isPlainObject(state.metadata) || !isPlainObject(state.answers)) {
    throw new InvalidStateError('the state needs a metadata object and an answers object')
  }
  const { urn, completedTasks = [] } = state.metadata
  if (typeof urn !== 'string') throw new InvalidStateError('metadata.urn is missing')
  if (!Array.isArray(completedTasks) || !completedTasks.every((id) => typeof id === 'string' && isTaskId(id))) {
    throw new InvalidStateError('metadata.completedTasks is not a list of task ids')
  }
  const prescanAnswers = state._prescanAnswers ?? {}
  if (!isPlainObject(prescanAnswers)) throw new InvalidStateError('_prescanAnswers is not an object')

  const flat: FlatState = {
    urn: toWellFormed(urn),
    answers: new Map(),
    instances: new Set(),
    completed: new Set(completedTasks as string[]),
    prescan: new Map(),
  }
  const put = (address: string, json: unknown): void => {
    if (isAnswerObject(json)) {
      const { value, ...info } = json
      flat.answers.set(address, { value: docJson(value), info })
    } else {
      flat.answers.set(address, { raw: docJson(json) })
    }
  }
  for (const [key, entry] of Object.entries(state.answers)) {
    if (!Array.isArray(entry)) {
      if (!isAnswerObject(entry)) {
        throw new InvalidStateError(`"${key}" is neither an answer nor a list of rows`)
      }
      put(answerAddress(key), entry)
      continue
    }
    for (const element of entry) {
      if (!isPlainObject(element)) throw new InvalidStateError(`a row of "${key}" is not an object`)
      const row = { group: key, index: element._index as number }
      flat.instances.add(instanceAddress(row.group, row.index))
      for (const [child, json] of Object.entries(element)) {
        if (child !== '_index') put(answerAddress(child, row), json)
      }
    }
  }
  for (const [key, json] of Object.entries(prescanAnswers)) {
    if (!isAnswerKey(key)) throw new InvalidAddressError(`"${key}" is not an answer key`)
    flat.prescan.set(key, docJson(json))
  }
  return flat
}

export interface TranslateOptions {
  /** Decides the kind of an answer that does not exist yet or is empty. An answer with content keeps its kind. */
  isText: IsText
  /** The origin of the transaction, as `changesOf` and update listeners see it. */
  origin?: unknown
}

/**
 * Make the document hold exactly this state, with as few writes as it takes.
 * The state can be for another version of the questionnaire, which the document
 * is for from then on.
 * Throws before it writes anything. Returns the number of writes, 0 when the
 * document already held the state.
 */
export function applyStateToDoc(doc: Y.Doc, state: AssessmentState, options: TranslateOptions): number {
  const want = flattenState(state)
  const { meta, answers, instances, completed, prescan } = rootsOf(doc)
  const urn = meta.get('urn')
  const layout = meta.get('layout')
  if (urn !== undefined && questionnaireOf(urn) !== questionnaireOf(want.urn)) {
    throw new InvalidStateError(`the state is for ${want.urn}, the document holds ${String(urn)}`)
  }
  if (layout !== undefined && layout !== LAYOUT_VERSION) {
    throw new MalformedDocError([{ kind: 'meta', where: `${ROOT.meta}#layout` }])
  }

  const holdsText = (address: string): boolean =>
    textLength(doc, address) > 0 || parseEntry(address, answers.get(address))?.kind === 'text'
  // Decided here and not in the transaction: `isText` is the caller's code, and
  // an error inside a transaction leaves the writes before it in the document.
  // Sorted, so that the same state always gives the same writes in the same order.
  const plan = [...want.answers.keys()].sort(compare).map((address): (() => boolean) => {
    const next = want.answers.get(address) as FlatAnswer
    if ('raw' in next) return () => putRaw(doc, address, next.raw)
    const { value } = next
    return typeof value === 'string' && (holdsText(address) || options.isText(taskIdOf(address)))
      ? () => putText(doc, address, value)
      : () => putValue(doc, address, value)
  })

  let writes = 0
  const count = (changed: boolean): void => {
    if (changed) writes++
  }
  const put = (map: Y.Map<unknown>, key: string, value: unknown): void => {
    map.set(key, value)
    writes++
  }
  const keepOnly = (map: Y.Map<unknown>, wanted: { has: (key: string) => boolean }): void => {
    for (const key of [...map.keys()]) {
      if (wanted.has(key)) continue
      map.delete(key)
      writes++
    }
  }
  doc.transact(() => {
    if (urn !== want.urn) put(meta, 'urn', want.urn)
    if (layout === undefined) put(meta, 'layout', LAYOUT_VERSION)

    for (const address of heldAddresses(doc)) {
      if (!want.answers.has(address)) count(dropAnswer(doc, address))
    }
    for (const write of plan) count(write())

    keepOnly(instances, want.instances)
    keepOnly(completed, want.completed)
    keepOnly(prescan, want.prescan)
    for (const key of [...want.instances].sort(compare)) {
      if (!instances.has(key)) put(instances, key, true)
    }
    for (const key of [...want.completed].sort(compare)) {
      if (!completed.has(key)) put(completed, key, true)
    }
    for (const key of [...want.prescan.keys()].sort(compare)) {
      const next = want.prescan.get(key) as Json
      const held = prescan.get(key)
      if (!isJson(held) || !jsonEqual(held, next)) put(prescan, key, next)
    }
  }, options.origin)
  return writes
}

/** A new document that holds this state. */
export function docFromState(state: AssessmentState, options: TranslateOptions): Y.Doc {
  const doc = new Y.Doc()
  applyStateToDoc(doc, state, options)
  return doc
}

export interface ReadOptions {
  /**
   * The last stored state. An answer whose value is unchanged keeps every
   * property it had there, and the metadata is carried over from it.
   */
  previous?: AssessmentState
  /** The urn the document has to hold. The urn of `previous` when left out. */
  urn?: string
  /** Properties for an answer that is new or changed, such as `lastEditedAt`. */
  stamp?: (address: string) => Record<string, unknown>
}

const byNumber = (a: string, b: string): number => parseInt(a, 10) - parseInt(b, 10) || compare(a, b)

/**
 * The state the document holds. The same document content gives the same
 * state, key for key, on every replica. Throws MalformedDocError when the
 * document holds something `checkDoc` reports, which includes a urn other
 * than the one of `previous` or the one asked for.
 */
export function stateFromDoc(doc: Y.Doc, options: ReadOptions = {}): AssessmentState {
  const before = options.previous === undefined ? undefined : flattenState(options.previous)
  if (before !== undefined && options.urn !== undefined && options.urn !== before.urn) {
    throw new InvalidStateError(`the previous state is for ${before.urn}, not for ${options.urn}`)
  }
  const problems = checkDoc(doc, options.urn ?? before?.urn)
  if (problems.length > 0) throw new MalformedDocError(problems)
  const roots = rootsOf(doc)

  const top = new Map<string, unknown>()
  const groups = new Map<string, Map<number, Map<string, unknown>>>()
  const rowOf = (group: string, index: number): Map<string, unknown> => {
    const rows = groups.get(group) ?? new Map<number, Map<string, unknown>>()
    const row = rows.get(index) ?? new Map<string, unknown>()
    groups.set(group, rows.set(index, row))
    return row
  }
  for (const marker of roots.instances.keys()) {
    const { group, index } = parseInstanceAddress(marker) as { group: string; index: number }
    rowOf(group, index)
  }
  for (const address of heldAddresses(doc)) {
    const read = readEntry(doc, address, parseEntry(address, roots.answers.get(address))) as NonNullable<
      ReturnType<typeof readEntry>
    >
    let json: unknown
    if (read.kind === 'raw') {
      json = read.raw
    } else {
      const known = before?.answers.get(address)
      const unchanged = known !== undefined && 'value' in known && jsonEqual(known.value, read.value)
      json = Object.assign({ value: read.value }, unchanged ? known.info : options.stamp?.(address), {
        value: read.value,
      })
    }
    const where = parseAnswerAddress(address) as NonNullable<ReturnType<typeof parseAnswerAddress>>
    if (where.group === undefined) top.set(where.key, json)
    else rowOf(where.group, where.index).set(where.key, json)
  }

  const answers: Record<string, unknown> = {}
  for (const key of [...new Set([...top.keys(), ...groups.keys()])].sort(compare)) {
    const rows = groups.get(key)
    answers[key] =
      rows === undefined
        ? top.get(key)
        : [...rows.keys()]
            .sort((a, b) => a - b)
            .map((index) => {
              const fields = rows.get(index) as Map<string, unknown>
              const element: IndexedGroupElement = { _index: index }
              for (const child of [...fields.keys()].sort(compare)) element[child] = fields.get(child)
              return element
            })
  }

  const {
    $schema: _schema,
    metadata: previousMetadata,
    answers: _answers,
    _prescanAnswers: _prescan,
    ...unknownKeys
  } = options.previous ?? ({} as Partial<AssessmentState>)
  const { completedTasks: _completed, ...keptMetadata } = previousMetadata ?? {}
  const metadata: AssessmentState['metadata'] = { ...keptMetadata, urn: roots.meta.get('urn') as string }
  const completed = [...roots.completed.keys()].sort(byNumber)
  if (completed.length > 0) metadata.completedTasks = completed

  const state: AssessmentState = { $schema: OUTPUT_SCHEMA_URL, metadata, answers: answers as GroupedAnswers }
  if (roots.prescan.size > 0) {
    const prescan: Record<string, unknown> = {}
    for (const key of [...roots.prescan.keys()].sort(compare)) prescan[key] = docJson(roots.prescan.get(key))
    state._prescanAnswers = prescan as GroupedAnswers
  }
  return Object.assign(state, unknownKeys)
}
