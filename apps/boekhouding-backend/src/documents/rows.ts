import type * as Y from 'yjs'
import { addInstance, answerAddress, instanceAddress, MAX_INDEX_DIGITS, parseAnswerAddress, parseInstanceAddress, readAnswer, type Row } from '@overheid-assessment/sync'
import { linksToParent, type Questionnaire } from './questions.js'

/** Every number that a row in this document has or had. Yjs keeps the name of what is gone. */
export function rowNumbersOf(doc: Y.Doc): Set<number> {
  const names = [doc.getMap('instances')._map.keys(), doc.getMap('answers')._map.keys(), doc.share.keys()]
  return new Set(names.flatMap(keys => [...keys]).flatMap(rowNumberIn))
}

/** The highest of these row numbers, or 0. */
export function highestOf(numbers: ReadonlySet<number>): number {
  let highest = 0
  for (const number of numbers) highest = Math.max(highest, number)
  return highest
}

const ROW_NUMBER = new RegExp(`\\[(\\d{1,${MAX_INDEX_DIGITS}})\\]`)

/** The number of the row in the name of a marker, an answer or a text, or nothing. */
export function rowNumberIn(name: string): number[] {
  const [, number] = ROW_NUMBER.exec(name) ?? []
  return number === undefined ? [] : [Number(number)]
}

/**
 * The rows of a document, and which ones a browser may add to them. It counts
 * the rows once, so it is for one moment: after that they change through `add`
 * and `remove` only.
 */
export class Rows {
  private readonly markers: Y.Map<unknown>
  /** How many rows a group has, per row of the group around it. */
  private counts?: Map<string, Map<unknown, number>>

  constructor(private readonly doc: Y.Doc, private readonly questions: Questionnaire) {
    this.markers = doc.getMap('instances')
  }

  /** Whether this group has a row now. The one that the form shows by itself is none. */
  has(group: string): boolean {
    return this.marked().some(row => row.group === group)
  }

  /** Whether the document ever held this row. */
  wasEverThere(group: string, index: number): boolean {
    return this.markers._map.has(instanceAddress(group, index))
  }

  /**
   * Whether the form has this row. That is also the first row of a group
   * without rows: it has no marker. A row that follows another one is there
   * when that one is. One that went from another row is not there again as the
   * first one of the row with its number, until a browser brings its marker.
   */
  exists(group: string, index: number): boolean {
    const { follows } = this.questions.groups.get(group)!
    if (follows !== undefined) return this.exists(follows, index)
    return this.markers.has(instanceAddress(group, index)) || (this.isUnusedFirst(group, index) && !this.hadLink(group, index))
  }

  /**
   * Whether this is the row that the form shows as long as there is no other:
   * in each row of the group around it, or once. It can have been there before.
   */
  isUnusedFirst(group: string, index: number): boolean {
    const { parent } = this.questions.groups.get(group)!
    if (this.markers.has(instanceAddress(group, index))) return false
    const hasPlace = parent === undefined ? index === 0 : this.exists(parent, index)
    return hasPlace && this.countIn(group, parent === undefined ? undefined : index) === 0
  }

  /**
   * Whether answers can stand in this row. Those of a repeatable question do in
   * a row of the group around it, under the number of their own row.
   */
  takesAnswers(group: string, index: number): boolean {
    return this.exists(group, index) || [...this.questions.groups].some(([id, { parent }]) =>
      parent === group
      && this.questions.kindAt(answerAddress(id, { group, index })) !== undefined
      && this.markers.has(instanceAddress(id, index)))
  }

  /**
   * Whether an answer can stand in this row without a marker: the form shows
   * the row now, whatever happened to its marker, or it is a first row that
   * never had one.
   */
  takesUnmarked(group: string, index: number): boolean {
    if (!this.questions.groups.has(group)) return false
    return this.takesAnswers(group, index) || (!this.wasEverThere(group, index) && this.mayAdd(group, index))
  }

  /**
   * Whether this answers a repeatable question in a row that went, and that was
   * in another row than the one with its number: the answer stands under that one.
   */
  isLeftBehind(address: string): boolean {
    const { key, group, index } = parseAnswerAddress(address)!
    return group !== undefined && this.questions.groups.get(key)?.parent === group
      && !this.markers.has(instanceAddress(key, index)) && this.hadLink(key, index)
  }

  /** The answers in the document that `isLeftBehind` is about. */
  leftBehind(): string[] {
    return [...this.doc.getMap('answers')._map.keys()].flatMap((name) => {
      // One that came and went in the same update can be no address at all.
      const link = parseAnswerAddress(name)
      if (link?.group === undefined) return []
      const address = answerAddress(link.group, { group: link.key, index: link.index })
      return this.isLeftBehind(address) && readAnswer(this.doc, address) !== undefined ? [address] : []
    })
  }

  /** The rows with a marker. */
  marked(): Row[] {
    return [...this.markers.keys()].map(marker => parseInstanceAddress(marker)!)
  }

  /** Whether the row that this one is in, or the one it follows, is not there. */
  isLoose({ group, index }: Row): boolean {
    const around = this.questions.groups.get(group)
    if (around?.follows !== undefined) return !this.takesAnswers(group, index)
    if (around?.parent === undefined) return false
    const number = this.rowAround(group, index)
    return !linksToParent(this.questions, answerAddress(around.parent, { group, index }), number)
      || !this.exists(around.parent, number as number)
  }

  /**
   * Whether a browser may add this row by itself: the first one, the first one
   * in a row of the group around it, or one that follows. The number of any
   * other row comes from the server.
   */
  mayAdd(group: string, index: number): boolean {
    const { parent, follows } = this.questions.groups.get(group)!
    if (follows !== undefined) return this.takesAnswers(group, index)
    return parent === undefined ? index === 0 : this.exists(parent, index)
  }

  add(group: string, index: number): void {
    if (addInstance(this.doc, group, index)) this.count(group, index, 1)
  }

  remove(group: string, index: number): void {
    this.markers.delete(instanceAddress(group, index))
    this.count(group, index, -1)
  }

  // Yjs keeps the name of a link that is gone, and not the row that it named. A
  // row in the one with its own number has none, unless a state from elsewhere
  // named it.
  private hadLink(group: string, index: number): boolean {
    const { parent } = this.questions.groups.get(group)!
    return parent !== undefined && this.doc.getMap('answers')._map.has(answerAddress(parent, { group, index }))
  }

  private countIn(group: string, around: number | undefined): number {
    if (this.counts === undefined) {
      this.counts = new Map()
      for (const { group: id, index } of this.marked()) this.count(id, index, 1)
    }
    return this.counts.get(group)?.get(around) ?? 0
  }

  private count(group: string, index: number, change: number): void {
    if (this.counts === undefined) return
    const around = this.rowAround(group, index)
    const inGroup = this.counts.get(group) ?? new Map<unknown, number>()
    this.counts.set(group, inGroup.set(around, (inGroup.get(around) ?? 0) + change))
  }

  /** The row that this one is in. Without a link that is the one with its own number. */
  private rowAround(group: string, index: number): unknown {
    // A group that was in an older version of the questionnaire is not in the list.
    const parent = this.questions.groups.get(group)?.parent
    if (parent === undefined) return undefined
    const link = readAnswer(this.doc, answerAddress(parent, { group, index }))
    return link?.kind === 'raw' ? link.raw : index
  }
}
