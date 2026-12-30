import * as Y from 'yjs'
import {
  changesOf,
  checkDoc,
  editFieldKey,
  instanceAddress,
  orphansOf,
  parseAnswerAddress,
  parseInstanceAddress,
  readAnswer,
  removeAnswer,
  type AnswerRead,
  type AssessmentState,
  type DocChanges,
} from '@overheid-assessment/sync'
import { hasOnlyAllowedImages } from '../utils/imageValidator.js'
import { isAnswerValue } from '../utils/validateState.js'
import { applyUpdate, MAX_UPDATE_MS } from './applyUpdate.js'
import { MAX_DOCUMENT_BYTES, MAX_TEXT_LENGTH, MAX_TOTAL_BYTES, type InspectedUpdate } from './browserUpdate.js'
import { linksToParent, type Questionnaire } from './questions.js'
import { DocumentRefusal } from './refusals.js'
import { rowNumberIn, rowNumbersOf, Rows } from './rows.js'

// A byte of an update adds less than this to the document, and to its state. It
// is the item that adds most for its size: one of 5 bytes splits another one, or
// brings back a row.
const MAX_GROWTH_PER_BYTE = 64

// What the document can grow by in one update above MAX_TOTAL_BYTES. What goes
// leaves its place behind, so a word less makes it some tens of bytes larger.
const DOCUMENT_MARGIN = 1024

type Checked = 'answers' | 'instances' | 'completed'
const CHECKED: Checked[] = ['answers', 'instances', 'completed']

/** One transaction in the document: the update that repeats it, and what it touched. */
interface Step {
  update: Uint8Array
  changes: DocChanges
}

/** In bytes: the encoded document, and its state as JSON. Exact, or more than it is and within MAX_TOTAL_BYTES. */
interface Size {
  document: number
  state: number
}

/** A moment to go back to. */
interface Mark {
  steps: number
  size: Size
}

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))

// U+0000, and one half of a character that takes two. PostgreSQL has no place
// for them in JSON.
const UNSTORABLE = /[\0\uD800-\uDFFF]/u
const canBeStored = (value: unknown): boolean => (typeof value === 'string'
  ? !UNSTORABLE.test(value)
  : typeof value !== 'object' || value === null || Object.entries(value).flat().every(canBeStored))

const isEmptyValue = (value: unknown): boolean => value === null || value === ''

// Whether this entry gives an answer of its own once the text next to it is
// empty. An empty value does not: somebody who clears an answer can leave that
// while a colleague types in it.
const hidesAnswer = (entry: unknown): boolean =>
  entry !== undefined && !Object.hasOwn(entry as object, 't') && !isEmptyValue((entry as { v?: unknown }).v)

const refuse = (check: string): never => {
  throw new DocumentRefusal('update-refused', check)
}

/** The row that an answer stands in. Null for one outside a row. */
export const rowOf = (address: string) => {
  const { key, group, index } = parseAnswerAddress(address)!
  return group === undefined ? parseInstanceAddress(key) : { group, index }
}

/**
 * The stored document of an assessment in memory, while the updates of
 * browsers go into it. An update that is refused can leave anything behind in
 * a Yjs document. `restore` takes the document back to before it.
 */
export class WorkingDocument {
  readonly steps: Step[] = []
  /** What the last update found under each key it changed, undefined where there was nothing. */
  private found!: Record<Checked, Map<string, unknown>>
  rows!: Rows
  /** The numbers that rows had before the update that goes in now. */
  rowNumbers!: Set<number>
  private size: Size
  private encoded?: Uint8Array
  /** Whether anything went into the document since the last mark. */
  private isTouched = false
  /** What was out of place already when the document was opened: answers outside a row, and rows without the one around them. It stays. */
  private readonly strays: ReadonlySet<string>
  private readonly looseRows: ReadonlySet<string>
  /** By the name that the history has for it: the other places of an answer than the one where its question has it. */
  private readonly copies = new Map<string, string[]>()

  constructor(
    public doc: Y.Doc,
    private readonly bytes: Uint8Array,
    private readonly questions: Questionnaire,
    /** What the document holds now, and how to read that after a change. */
    held: AssessmentState,
    private readonly readState: (doc: Y.Doc) => AssessmentState,
  ) {
    const rows = new Rows(doc, questions)
    this.strays = new Set([...orphansOf(doc), ...rows.leftBehind()])
    this.looseRows = new Set(rows.marked().filter(row => rows.isLoose(row)).map(({ group, index }) => instanceAddress(group, index)))
    for (const address of doc.getMap('answers').keys()) {
      if (questions.kindAt(address) !== undefined || linksToParent(questions, address, 0)) continue
      const name = editFieldKey(address)
      this.copies.set(name, [...(this.copies.get(name) ?? []), address])
    }
    this.size = { document: bytes.length, state: jsonBytes(held) }
    this.encoded = bytes
    this.watch()
  }

  private watch(): void {
    this.rows = new Rows(this.doc, this.questions)
    this.rowNumbers = rowNumbersOf(this.doc)
    this.found = { answers: new Map(), instances: new Map(), completed: new Map() }
    for (const root of CHECKED) {
      this.doc.getMap(root).observe((event) => {
        for (const [key, { action, oldValue }] of event.changes.keys) {
          this.found[root].set(key, action === 'add' ? undefined : oldValue)
        }
      })
    }
    this.doc.on('update', (update: Uint8Array, _origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
      this.steps.push({ update, changes: changesOf(transaction) })
      this.encoded = undefined
    })
  }

  /** The whole document as an update. */
  encode(): Uint8Array {
    this.encoded ??= Y.encodeStateAsUpdate(this.doc)
    return this.encoded
  }

  /** Where the document is now, for `restore`. */
  mark(): Mark {
    this.isTouched = false
    return { steps: this.steps.length, size: this.size }
  }

  /**
   * Back to the document as it was at the last mark. Gives back whether it had
   * to be built again for that.
   */
  restore({ steps, size }: Mark): boolean {
    if (!this.isTouched) return false
    const { clientID } = this.doc
    this.doc = new Y.Doc()
    Y.applyUpdate(this.doc, this.bytes)
    this.steps.length = steps
    this.size = size
    this.encoded = undefined
    for (const { update } of this.steps) Y.applyUpdate(this.doc, update)
    this.doc.clientID = clientID
    this.watch()
    return true
  }

  /**
   * Takes in an update of a browser, and gives back the answers that are no
   * longer there because their row is not, whoever wrote them. Throws when it
   * is refused. `issued` has the numbers that the server gave to a row of the
   * assessment.
   */
  take({ update, clientId, needs }: InspectedUpdate, issued: ReadonlySet<number>): string[] {
    for (const [client, clock] of needs) {
      if (clock > Y.getState(this.doc.store, client)) throw new DocumentRefusal('ahead')
    }
    for (const root of CHECKED) this.found[root].clear()
    const count = this.steps.length
    this.isTouched = true
    try {
      applyUpdate(this.doc, update, MAX_UPDATE_MS)
    } catch (error) {
      const { code, name } = error as NodeJS.ErrnoException
      refuse(code ?? name)
    }
    if ((this.doc.store.pendingStructs ?? this.doc.store.pendingDs) !== null) refuse('pending')
    const step: Step | undefined = this.steps[count]
    // Everything in it was stored already.
    if (step === undefined) return []
    const underGroups = this.check(step.changes)
    this.rows = new Rows(this.doc, this.questions)
    const dropped = this.doc.transact(() => {
      const isKnown = (index: number) => index === 0 || this.rowNumbers.has(index) || issued.has(index)
      this.removeRows(step.changes.instances, isKnown)
      this.removeLooseRows()
      const strays = this.removeStrays(isKnown)
      this.keepOnePlace(step.changes.answers)
      return [...strays, ...this.removeUnderGroups(underGroups)]
    })
    this.checkSize(count, clientId === undefined)
    this.keepNumbers(step.changes)
    return dropped
  }

  /**
   * Makes a change of the server itself, and gives back the answers that are no
   * longer there because a row stands in their place. Throws when the document
   * has no room for it.
   */
  change(write: (doc: Y.Doc, rows: Rows) => void): string[] {
    const count = this.steps.length
    this.doc.transact(() => { write(this.doc, this.rows) })
    const { changes } = this.steps[count]
    const underGroups = this.checkLayout(changes)
    const dropped = this.doc.transact(() => {
      this.placeAnswers()
      this.keepOnePlace(changes.answers)
      return this.removeUnderGroups(underGroups)
    })
    this.checkSize(count, false)
    this.keepNumbers(changes)
    return dropped
  }

  /** Makes this the document of another version of its questionnaire. */
  renew(urn: string): void {
    const count = this.steps.length
    this.doc.getMap('meta').set('urn', urn)
    this.checkSize(count, true)
  }

  private keepNumbers({ instances, answers }: DocChanges): void {
    for (const name of [...instances, ...answers]) rowNumberIn(name).forEach(number => this.rowNumbers.add(number))
  }

  /**
   * Throws when the steps since this one made the document or its state larger
   * than there is room for. Measures only when the steps are large enough to
   * get there. Above MAX_TOTAL_BYTES the state does not grow, and the document
   * only by DOCUMENT_MARGIN: up to MAX_DOCUMENT_BYTES for a change, and at any
   * size for what only deletes, which has the room of what it takes away too.
   */
  private checkSize(since: number, isOnlyDeletes: boolean): void {
    const before = this.size
    const growth = MAX_GROWTH_PER_BYTE * this.steps.slice(since).reduce((sum, { update }) => sum + update.length, 0)
    this.size = { document: before.document + growth, state: before.state + growth }
    if (Math.max(this.size.document, this.size.state) <= MAX_TOTAL_BYTES) return

    this.size = { document: this.encode().length, state: jsonBytes(this.readState(this.doc)) }
    const freed = before.state - this.size.state
    // A deletion can give an answer the time that it did not have.
    if (this.size.state > MAX_TOTAL_BYTES && freed < 0 && !isOnlyDeletes) throw new DocumentRefusal('too-large', 'state')
    let room = 0
    if (isOnlyDeletes) room = DOCUMENT_MARGIN + Math.max(freed, 0)
    else if (freed >= 0 && this.size.document <= MAX_DOCUMENT_BYTES) room = DOCUMENT_MARGIN
    if (this.size.document > MAX_TOTAL_BYTES && this.size.document - before.document > room) throw new DocumentRefusal('too-large', 'document')
  }

  // Gives back the answers from before that stand under the name of a group
  // which has rows now. A state has no place for the two together.
  private checkLayout(changes: DocChanges): string[] {
    const problems = checkDoc(this.doc)
    if (problems.some(({ kind, where }) => kind !== 'answer-and-group' || changes.answers.has(where))) refuse('layout')
    return problems.map(({ where }) => where)
  }

  // Gives back what checkLayout does.
  private check(changes: DocChanges): string[] {
    if (changes.foreign.length > 0 || changes.meta.size > 0 || changes.prescan.size > 0) refuse('root')
    const underGroups = this.checkLayout(changes)
    for (const id of changes.completed) {
      if (!this.questions.chapters.has(id) && !this.isRemoval('completed', id)) refuse('chapter')
    }
    for (const marker of changes.instances) {
      const { group } = parseInstanceAddress(marker)!
      if (!this.questions.groups.has(group) && !this.isRemoval('instances', marker)) refuse('row')
    }
    for (const address of changes.answers) this.checkAnswer(address)
    return underGroups
  }

  // A document can hold what no question asks any more. That can go, and not change.
  private isRemoval(root: Checked, key: string): boolean {
    return this.found[root].get(key) !== undefined && !this.doc.getMap(root).has(key)
  }

  private checkAnswer(address: string): void {
    const kind = this.questions.kindAt(address)
    const held = readAnswer(this.doc, address)
    if (held === undefined) {
      const isKnown = kind !== undefined || linksToParent(this.questions, address, 0)
      if (!isKnown && !this.isRemoval('answers', address)) refuse('question')
    } else if (held.kind === 'raw') {
      if (!linksToParent(this.questions, address, held.raw)) refuse('link')
    } else if (kind === undefined) {
      refuse('question')
    } else {
      const isCleared = kind === 'text' && isEmptyValue(held.value)
      if (held.kind !== kind && !isCleared && held.kind !== this.kindFound(address)) refuse('kind')
      if (this.found.answers.has(address) && this.isHidden(address)) refuse('kind')
      this.checkValue(held.value)
    }
  }

  // An answer keeps the kind it has, also when its question got another one in
  // a later version of the questionnaire.
  private kindFound(address: string): 'text' | 'value' | undefined {
    const found = this.found.answers.has(address)
      ? this.found.answers.get(address)
      : this.doc.getMap('answers').get(address)
    if (found === undefined || isEmptyValue((found as { v?: unknown }).v)) return undefined
    return Object.hasOwn(found as object, 't') ? 'text' : 'value'
  }

  /** What answers the question at this address, also when it stands in another place. */
  answerAt(address: string): AnswerRead | undefined {
    return [address, ...(this.copies.get(editFieldKey(address)) ?? [])]
      .map(place => readAnswer(this.doc, place))
      .find(held => held !== undefined)
  }

  /** Whether there is an answer under the text here, which comes back when the text is emptied. */
  private isHidden(address: string): boolean {
    return readAnswer(this.doc, address)?.kind === 'text' && hidesAnswer(this.doc.getMap('answers').get(address))
  }

  /** Throws when no answer can hold this. */
  checkValue(value: unknown): void {
    if (typeof value === 'string' && value.length > MAX_TEXT_LENGTH) refuse('length')
    if (!isAnswerValue(value) || !hasOnlyAllowedImages(value) || !canBeStored(value)) refuse('value')
  }

  // A row that goes can take the place of another one with it. One under a
  // number that is known can have gone while the page wrote in it. Under any
  // other number there never was one.
  private removeRows(changed: ReadonlySet<string>, isKnown: (index: number) => boolean): void {
    const markers = this.doc.getMap('instances')
    let added = [...changed]
      .filter(marker => markers.has(marker) && this.found.instances.get(marker) === undefined)
      .map(marker => parseInstanceAddress(marker)!)
    let count: number
    do {
      count = added.length
      added = added.filter(({ group, index }) => {
        if (this.rows.mayAdd(group, index)) return true
        if (!isKnown(index)) refuse('number')
        this.rows.remove(group, index)
        return false
      })
    } while (added.length < count)
  }

  // A row that goes takes the rows in it along, and the ones that follow it.
  // The page that removed it may not have known of them.
  private removeLooseRows(): void {
    let rows = this.rows.marked().filter(({ group, index }) => !this.looseRows.has(instanceAddress(group, index)))
    let count: number
    do {
      count = rows.length
      rows = rows.filter((row) => {
        if (!this.rows.isLoose(row)) return true
        this.rows.remove(row.group, row.index)
        return false
      })
    } while (rows.length < count)
  }

  // An answer in a row that the form shows gets the marker of that row. Gives
  // back the ones that stand in no row.
  private placeAnswers(): string[] {
    const leftBehind = new Set(this.rows.leftBehind())
    return [...new Set([...orphansOf(this.doc), ...leftBehind])].filter((address) => {
      if (this.strays.has(address)) return false
      if (leftBehind.has(address)) return true
      const { group, index } = rowOf(address)!
      if (!this.rows.takesUnmarked(group, index)) return true
      this.rows.add(group, index)
      return false
    })
  }

  private removeStrays(isKnown: (index: number) => boolean): string[] {
    const dropped: string[] = []
    for (const address of this.placeAnswers()) {
      if (!isKnown(rowOf(address)!.index)) refuse('number')
      if (!linksToParent(this.questions, address, 0)) dropped.push(address)
      removeAnswer(this.doc, address)
    }
    return dropped
  }

  // The document, the state and the history then speak of the same answer.
  private keepOnePlace(changed: ReadonlySet<string>): void {
    for (const address of changed) {
      if (this.isHidden(address)) this.doc.getMap('answers').set(address, { t: 1 })
      if (this.questions.kindAt(address) === undefined) continue
      for (const copy of this.copies.get(editFieldKey(address)) ?? []) removeAnswer(this.doc, copy)
    }
  }

  private removeUnderGroups(groups: string[]): string[] {
    const removed = groups.filter(group => this.rows.has(group))
    for (const group of removed) removeAnswer(this.doc, group)
    return removed
  }

  /** Everything that was touched since the document was opened. */
  get changes(): DocChanges {
    const all: DocChanges = { answers: new Set(), instances: new Set(), completed: new Set(), meta: new Set(), prescan: new Set(), foreign: [] }
    for (const { changes } of this.steps) {
      for (const root of CHECKED) changes[root].forEach(key => all[root].add(key))
    }
    return all
  }
}
