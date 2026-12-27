// Pages that work in the document of one assessment over the API, each with the
// changes it has not heard back about. For the property test of the routes that
// store them.
import type { FastifyInstance } from 'fastify'
import * as Y from 'yjs'
import { answerText, instanceAddress, parseInstanceAddress, readAnswer, removeInstance, setCompleted, setText, setValue } from '@overheid-assessment/sync'
import { base64, bytesOf, call, open, positionOf, replicaOf, type Replica } from './documentClient.js'
import type { SeededUser } from './fixtures.js'

export const ROWS = '16.1'
/** A row of `6.1.1` is in one of `6.1`, which has a row for each one of `3.1`. */
export const NESTED = '6.1.1'
export const AROUND = '3.1'
// The first one is in every form, the others are in each row.
const TEXTS = ['1.1', '14.1']
const ROW_TEXTS = ['16.1.1', '16.1.2']

export const markerIn = (doc: Y.Doc, row: string) => doc.getMap('instances')._map.get(row)?.id
export const rowsIn = (doc: Y.Doc, group: string): number[] =>
  [...doc.getMap('instances').keys()].map(name => parseInstanceAddress(name)!).filter(row => row.group === group).map(row => row.index)
/** The row of `3.1` that a nested row goes with. */
export function aroundIn(doc: Y.Doc, row: number): number {
  const link = readAnswer(doc, `${NESTED}[${row}]/6.1`)
  return link?.kind === 'raw' ? link.raw as number : row
}
const rowOf = (address: string) => (address.startsWith(ROWS) ? Number(address.slice(ROWS.length + 1, address.indexOf(']'))) : undefined)

/** One change that a page made, and whether the server has it. A copy of the page shares it. */
export interface Change {
  update: Uint8Array
  by: Tab
  /** Every character is typed once in a run, so each can be looked for. */
  typed?: { character: string; row?: number }
  isStored: boolean
}

export type Loss = 'nothing' | 'request' | 'answer' | 'nothing, and it is sent twice'

let nextCharacter = 0
/** A character that no form and no start text has. */
export const newCharacter = () => String.fromCodePoint(0x4e00 + nextCharacter++)
export const charactersIn = (text: string) => [...text].filter(character => character >= '\u4e00' && character <= '\u9fff')
/** In all texts of a document, also in those of a row that is gone. */
export const charactersInTexts = (doc: Y.Doc) =>
  charactersIn([...doc.share.keys()].filter(name => name.startsWith('t:')).map(name => doc.getText(name).toString()).join(''))
/** For the start of a run, which has room for 20,000 of them. */
export const startCharacters = () => { nextCharacter = 0 }

export class Tab {
  page!: Replica
  waiting: Change[] = []
  /** What other pages did and it got over the live connection, which its own changes can build on. */
  relayed: Change[] = []
  /** The row it asked for without hearing back. */
  asked?: { requestId: string; group: string; parent?: number }

  constructor(
    private readonly app: FastifyInstance,
    readonly user: SeededUser,
    private readonly assessmentId: string,
  ) {}

  /** Opens the document and puts back what was not stored yet. */
  async open(): Promise<void> {
    this.show(await this.fetch())
  }

  async fetch(): Promise<Replica> {
    const res = await open(this.app, this.user, this.assessmentId)
    if (res.statusCode !== 200) throw new Error(`open: ${res.body}`)
    return replicaOf(res.json())
  }

  /** A page that starts over puts its own work back as if the document was built anew. */
  show(opened: Replica, startsOver = false): void {
    const isSame = !startsOver && (this.page === undefined || this.page.lineage === opened.lineage)
    const kept = this.waiting
    this.page = opened
    if (isSame) {
      for (const { update } of kept) Y.applyUpdate(opened.doc, update)
      return
    }
    // Bytes of another lineage do not go in, so what is missing is typed again.
    this.waiting = []
    this.relayed = []
    const present = new Set(charactersInTexts(opened.doc))
    for (const { by, typed, isStored } of kept) {
      if (by !== this || typed === undefined || present.has(typed.character)) continue
      // One that was stored can come back with an older version, so that is typed as another.
      this.type(typed.row, 0, 0, isStored ? newCharacter() : typed.character)
    }
  }

  private change(write: (doc: Y.Doc) => void, what: Pick<Change, 'typed'> = {}): void {
    const updates: Uint8Array[] = []
    const collect = (update: Uint8Array) => { updates.push(update) }
    this.page.doc.on('update', collect)
    write(this.page.doc)
    this.page.doc.off('update', collect)
    if (updates.length > 0) this.waiting.push({ update: Y.mergeUpdates(updates), by: this, isStored: false, ...what })
  }

  /** With the first one, which a form shows by itself when there is no other. */
  private rowsShown(): number[] {
    const rows = rowsIn(this.page.doc, ROWS)
    return rows.length > 0 ? rows : [0]
  }

  private nestedShown(): number[] {
    const rows = rowsIn(this.page.doc, NESTED)
    const filled = new Set(rows.map(row => aroundIn(this.page.doc, row)))
    return [...rows, ...rowsIn(this.page.doc, AROUND).filter(row => !filled.has(row))]
  }

  private rowAt(at: number): number | undefined {
    const rows = [undefined, ...this.rowsShown()]
    return rows[at % rows.length]
  }

  /** In a text of the form itself, or in one of a row when that is still there. */
  type(row: number | undefined, which: number, at: number, character = newCharacter()): void {
    const isThere = row !== undefined && this.rowsShown().includes(row)
    const address = isThere ? `${ROWS}[${row}]/${ROW_TEXTS[which % 2]}` : TEXTS[which % 2]
    const text = answerText(this.page.doc, address).toString()
    const from = at % (text.length + 1)
    this.change(doc => { setText(doc, address, text.slice(0, from) + character + text.slice(from)) }, { typed: { character, row: rowOf(address) } })
  }

  typeSomewhere(at: number): void {
    this.type(this.rowAt(at), at >> 3, at >> 5)
  }

  /** A letter of the text that the run starts with. */
  erase(at: number): void {
    const text = answerText(this.page.doc, TEXTS[0]).toString()
    const letters = [...text].flatMap((letter, n) => (/[a-z ]/.test(letter) ? [n] : []))
    if (letters.length === 0) return
    const from = letters[at % letters.length]
    this.change(doc => { answerText(doc, TEXTS[0]).delete(from, 1) })
  }

  choose(at: number): void {
    const places = [
      undefined,
      ...this.rowsShown().map(row => `${ROWS}[${row}]/16.1.3`),
      ...this.nestedShown().map(row => `${NESTED}[${row}]/6.1.1.1`),
    ]
    const address = places[at % places.length]
    if (address === undefined) this.change(doc => { setCompleted(doc, '1', !doc.getMap('completed').has('1')) })
    else this.change(doc => { setValue(doc, address, `keuze ${at % 3}`) })
  }

  /** Of `3.1` the first one stays, so that there is always a row for the nested ones. */
  removeRow(at: number): void {
    const { doc } = this.page
    const names = [ROWS, NESTED, AROUND].flatMap(group => rowsIn(doc, group).map(row => instanceAddress(group, row)))
      .filter(name => name !== instanceAddress(AROUND, 0))
    if (names.length === 0) return
    const { group, index } = parseInstanceAddress(names[at % names.length])!
    this.change(() => { removeInstance(doc, group, index) })
  }

  /** What one request takes along: the changes under one client id, from the first on. */
  private next(): Change[] {
    let clientId: number | undefined
    const end = this.waiting.findIndex(({ update }) => {
      const id = Y.decodeUpdate(update).structs[0]?.id.client
      clientId ??= id
      return id !== undefined && id !== clientId
    })
    return end === -1 ? [...this.waiting] : this.waiting.slice(0, end)
  }

  private async post(action: string, body: Record<string, unknown>, loss: Loss) {
    if (loss === 'request') return undefined
    const payload = { ...positionOf(this.page), ...body }
    const send = () => call(this.app, this.user, this.assessmentId, action, payload)
    const first = await send()
    const res = loss === 'nothing, and it is sent twice' ? await send() : first
    if (first.statusCode !== res.statusCode) throw new Error(`${action}: ${first.statusCode}, and then ${res.statusCode}`)
    if (res.statusCode !== 200 && res.statusCode !== 204 && res.statusCode !== 409) throw new Error(`${action}: ${res.body}`)
    return { statusCode: res.statusCode, body: res.statusCode === 204 ? undefined : res.json() }
  }

  /** Takes in an answer. False when the document was built anew, and then the page has opened it again. */
  private async receive(answer: { statusCode: number; body: any }): Promise<boolean> {
    const { statusCode, body } = answer
    if (statusCode === 409 && body.reason === 'lineage') {
      await this.open()
      return false
    }
    if (statusCode === 200) {
      Y.applyUpdate(this.page.doc, bytesOf(body.update))
      this.page.seq = body.seq
    }
    return true
  }

  /** Sends what is waiting. Gives back the changes that this stored for the first time. */
  async send(loss: Loss): Promise<Change[]> {
    const sent = this.next()
    if (sent.length === 0) return []
    const answer = await this.post('_sync', { update: base64(Y.mergeUpdates(sent.map(({ update }) => update))) }, loss)
    if (answer === undefined) return []
    const stored = answer.statusCode === 200 ? sent.filter(({ isStored }) => !isStored) : []
    for (const change of stored) change.isStored = true
    if (answer.statusCode === 409 && !['lineage', 'ahead'].includes(answer.body.reason)) throw new Error(answer.body.reason)
    if (loss === 'answer') return stored
    if (await this.receive(answer) && answer.statusCode === 200) this.waiting = this.waiting.slice(sent.length)
    return stored
  }

  async pull(): Promise<void> {
    await this.receive((await this.post('_sync', {}, 'nothing'))!)
  }

  /** Asks for a row, again when it did not hear back the last time. Gives back what it asked for, and the number. */
  async addRow(requestId: string, at: number, loss: Loss) {
    const around = rowsIn(this.page.doc, AROUND)
    this.asked ??= { requestId, ...(at % 2 ? { group: ROWS } : { group: NESTED, parent: around[at % around.length] }) }
    const asked = this.asked
    const answer = await this.post('rows', { ...asked }, loss)
    if (answer === undefined) return undefined
    const { statusCode, body } = answer
    if (loss !== 'answer' && await this.receive(answer)) this.asked = undefined
    return statusCode === 200 ? { ...asked, index: body.index as number | undefined } : undefined
  }

  /** Fills in a question. Gives back the character and its place when that is the answer now. */
  async fill(at: number, loss: Loss): Promise<{ address: string; character: string } | undefined> {
    const row = this.rowAt(at)
    const character = newCharacter()
    const address = row === undefined ? TEXTS[1] : `${ROWS}[${row}]/${ROW_TEXTS[1]}`
    const answer = await this.post('_fill', { address, value: character }, loss)
    if (answer === undefined) return undefined
    if (loss !== 'answer') await this.receive(answer)
    return answer.statusCode === 200 && answer.body.filled ? { address, character } : undefined
  }

  /** Writes a value where there is a text, which no form does. Gives back the status of the answer. */
  async hideUnderText(): Promise<number> {
    const { doc } = this.page
    const before = Y.encodeStateVector(doc)
    doc.getMap('answers').set(TEXTS[0], { v: 'Verborgen' })
    const update = base64(Y.encodeStateAsUpdate(doc, before))
    return (await call(this.app, this.user, this.assessmentId, '_sync', { ...positionOf(this.page), update })).statusCode
  }

  /** What this page did and the server does not have reaches another page over the live connection. */
  relayTo(other: Tab): void {
    if (other.page.lineage !== this.page.lineage) return
    for (const change of this.waiting) {
      if (change.by !== this) continue
      Y.applyUpdate(other.page.doc, change.update)
      other.relayed.push(change)
    }
  }

  /** Loads the page again, with its last request on the way. */
  async reload(loss: Loss): Promise<Change[]> {
    if (loss === 'answer') {
      const opened = await this.fetch()
      const stored = await this.send('answer')
      this.show(opened)
      return stored
    }
    const stored = await this.send(loss === 'nothing' ? 'answer' : 'request')
    await this.open()
    return stored
  }

  /** Another page that starts with what this one has kept. */
  async duplicate(): Promise<Tab> {
    const copy = new Tab(this.app, this.user, this.assessmentId)
    const opened = await copy.fetch()
    // Of another lineage, the page that made it types it again.
    if (opened.lineage === this.page.lineage) [copy.waiting, copy.relayed] = [[...this.waiting], [...this.relayed]]
    copy.show(opened)
    return copy
  }
}
