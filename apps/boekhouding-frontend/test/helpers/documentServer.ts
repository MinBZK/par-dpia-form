/**
 * The document of one assessment on the backend, in memory, and the tabs that
 * work in it. What a tab writes goes through the checks of the backend itself.
 * A tab is known by the assessment id it uses: `a1:sam:1` is a tab of Sam.
 *
 *   vi.mock('../src/documents/transport', async (original) => ({
 *     ...(await original<object>()),
 *     createTransport: (id: string) => network.server.transport(id),
 *   }))
 */
import { ref } from 'vue'
import * as Y from 'yjs'
import { answerAddress, LAYOUT_VERSION, readAnswer, setText, setValue, stateFromDoc, type AssessmentState, type Json } from '@overheid-assessment/sync'
import { inspectUpdate } from '../../../boekhouding-backend/src/documents/browserUpdate'
import { catchUp, syncState, type StoredDocument } from '../../../boekhouding-backend/src/documents/documentCodec'
import { questionnaireFor } from '../../../boekhouding-backend/src/documents/questions'
import { DocumentRefusal, type RefusalReason } from '../../../boekhouding-backend/src/documents/refusals'
import { rowOf, WorkingDocument } from '../../../boekhouding-backend/src/documents/workingDocument'
import { stateUrn, versionHash } from '../../../boekhouding-backend/src/utils/versionHash'
import { fromBase64 } from '../../src/documents/base64'
import type { DocumentConnection } from '../../src/documents/road'
import type { DocumentTransport, FillRequest, RowRequest } from '../../src/documents/transport'
import type { LiveSession, LiveSignal, LiveState } from '../../src/live/connection'

const MAX_GENERATION = 0xffff

/** One tab as the server and the network see it. */
class Tab {
  readonly user: string
  isOnline = true
  /** What this person may do in the project. Null for somebody who is no member. */
  role: string | null = 'editor'
  readonly state = ref<LiveState>('disconnected')
  readonly session = ref<LiveSession | null>(null)
  private readonly listeners = new Map<string, Set<(signal: LiveSignal) => void>>()

  constructor(id: string) {
    this.user = id.split(':')[1] ?? id
  }

  listen(type: string, listener: (signal: LiveSignal) => void): () => void {
    const ofType = this.listeners.get(type) ?? new Set()
    this.listeners.set(type, ofType.add(listener))
    return () => ofType.delete(listener)
  }

  hear(signal: LiveSignal): void {
    if (this.state.value !== 'connected') return
    for (const listener of [...(this.listeners.get(signal.type) ?? [])]) listener(signal)
  }
}

export class DocumentServer {
  state: AssessmentState
  revision = 1
  seq = 0
  /** What tabs were refused, with the check that did it. */
  readonly refusals: string[] = []
  /** Requests per kind, in the order they arrived. */
  readonly requests: string[] = []
  /** Answers every request with this one instead, or those of one kind. With `live` it refuses what comes over the live connection. */
  problem: ({ status: 'refused'; problem: any } | { status: 'busy'; afterMs: number }) & { kind?: string } | null = null
  /** Whether things stay on their way until `carry`. */
  holdsBack = false
  private builds = 1
  private stored: StoredDocument
  private readonly issued = new Map<string, number>()
  private readonly owners = new Map<number, string>()
  private readonly tabs = new Map<string, Tab>()
  private travelling: (() => void)[] = []

  constructor(state: unknown) {
    this.state = state as AssessmentState
    const outcome = syncState(undefined, state)
    if (outcome.kind === 'skipped') throw new Error(outcome.error)
    this.stored = { generation: outcome.generation, layout: LAYOUT_VERSION, state: outcome.state }
    this.state = this.held()
  }

  get doc(): Y.Doc {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, this.stored.state)
    return doc
  }

  get lineage(): string {
    return `build ${this.builds}`
  }

  get hash(): string {
    return versionHash(this.state)
  }

  tab(id: string): Tab {
    const tab = this.tabs.get(id) ?? new Tab(id)
    this.tabs.set(id, tab)
    return tab
  }

  // ---- The network

  private go(step: () => void): void {
    if (this.holdsBack) this.travelling.push(step)
    else step()
  }

  /** The next thing that is on its way arrives. False when there is none. */
  carry(): boolean {
    const step = this.travelling.shift()
    step?.()
    return step !== undefined
  }

  private request<Answer>(id: string, kind: string, answer: () => Answer): Promise<Answer> {
    const tab = this.tab(id)
    return new Promise((resolve, reject) => {
      const lose = () => reject(new TypeError('Failed to fetch'))
      if (!tab.isOnline) return lose()
      this.go(() => {
        this.requests.push(kind)
        let reply: any
        const isRead = kind === 'open' || kind === 'pull'
        try {
          if (tab.role === null || (tab.role !== 'editor' && !isRead)) reply = { status: 'refused', problem: 'forbidden' }
          else reply = this.problem && (this.problem.kind ?? kind) === kind ? this.problem : answer()
        } catch (error) {
          if (!(error instanceof DocumentRefusal)) return reject(error)
          this.refusals.push(`${error.reason}: ${error.check}`)
          reply = { status: 'refused', problem: error.reason }
        }
        this.go(() => (tab.isOnline ? resolve(reply) : lose()))
      })
    })
  }

  transport(id: string): DocumentTransport {
    const { user } = this.tab(id)
    const changed = { status: 'ok' as const, nextAfterMs: 750 }
    const expect = (lineage: string) => {
      if (lineage !== this.lineage) throw new DocumentRefusal('lineage')
    }
    return {
      open: () => this.request(id, 'open', () => ({
        status: 'ok' as const, lineage: this.lineage, seq: this.seq, revision: this.revision, layout: LAYOUT_VERSION, state: this.stored.state,
      })),
      exchange: ({ lineage, seq, vector, update }) => this.request(id, update ? 'write' : 'pull', () => {
        expect(lineage)
        if (!update && seq === this.seq) return { status: 'current' as const }
        const dropped = update && this.announce(() => this.take(user, update))
        return { ...changed, ...this.place, update: Y.diffUpdate(this.stored.state, vector), dropped }
      }),
      addRow: ({ lineage, vector }, row) => this.request(id, 'row', () => {
        expect(lineage)
        const index = this.announce(() => this.addRow(row))
        return { ...changed, ...this.place, update: Y.diffUpdate(this.stored.state, vector), ...(index !== undefined && { index }) }
      }),
      fill: ({ lineage, vector }, wanted) => this.request(id, 'fill', () => {
        expect(lineage)
        const filled = this.announce(() => this.fill(wanted))
        return { ...changed, ...this.place, update: Y.diffUpdate(this.stored.state, vector), filled }
      }),
    }
  }

  // ---- The live connection

  connect(id: string, role: string | null = 'editor', maxUpdateBytes: number | null = 100_000): void {
    const tab = this.tab(id)
    tab.session.value = { userId: tab.user, role, maxUpdateBytes }
    tab.state.value = 'connected'
  }

  disconnect(id: string): void {
    this.tab(id).state.value = 'disconnected'
  }

  live(id: string): DocumentConnection {
    const tab = this.tab(id)
    return {
      state: tab.state,
      session: tab.session,
      onSignal: (type, listener) => tab.listen(type, listener),
      send: (message) => this.go(() => this.hearWrite(tab, message)),
    }
  }

  /** Everybody hears of what is stored, also when the answers stay the same. */
  private announce<Result>(store: () => Result): Result {
    const before = this.seq
    const result = store()
    if (this.seq !== before) this.tell({ type: 'changed', revision: this.revision, seq: this.seq })
    return result
  }

  tell(signal: LiveSignal, except?: Tab): void {
    for (const tab of this.tabs.values()) if (tab !== except) this.go(() => tab.hear(signal))
  }

  private hearWrite(tab: Tab, { n, lineage, update }: LiveSignal): void {
    this.tell({ type: 'update', lineage, update }, tab)
    this.go(() => {
      try {
        if (lineage !== this.lineage) throw new DocumentRefusal('lineage')
        if (this.problem?.kind === 'live') throw new DocumentRefusal((this.problem as { problem: RefusalReason }).problem, 'live')
        const before = this.seq
        const dropped = this.take(tab.user, fromBase64(update as string))
        this.go(() => tab.hear({ type: 'stored', n, ...(dropped.length > 0 && { dropped }) }))
        if (this.seq !== before) this.tell({ type: 'changed', revision: this.revision, seq: this.seq, ...(dropped.length === 0 && { relayed: true }) })
      } catch (error) {
        const { reason, check } = error as { reason: RefusalReason; check?: string }
        this.refusals.push(`${reason}: ${check}`)
        this.go(() => tab.hear({ type: 'refused', n, reason }))
        this.tell({ type: 'again' }, tab)
      }
    })
  }

  // ---- The document

  private get place() {
    return { lineage: this.lineage, seq: this.seq, revision: this.revision }
  }

  private held(doc = this.doc): AssessmentState {
    return stateFromDoc(doc, { previous: this.state, stamp: () => ({ lastEditedAt: '2026-12-27T10:00:00.000Z' }) })
  }

  private change<Result>(work: (document: WorkingDocument) => Result): Result {
    const caughtUp = catchUp(this.stored, this.state)
    if (!('doc' in caughtUp)) throw new Error(caughtUp.outcome.error)
    const questions = questionnaireFor(stateUrn(this.state))!
    const document = new WorkingDocument(caughtUp.doc, this.stored.state, questions, this.state, (doc) => this.held(doc))
    const result = work(document)
    if (document.steps.length === 0) return result
    const before = this.hash
    this.state = this.held(document.doc)
    this.stored = { ...this.stored, state: document.encode() }
    this.seq++
    if (this.hash !== before) this.revision++
    return result
  }

  private take(user: string, update: Uint8Array): string[] {
    const inspected = inspectUpdate(update)
    const { clientId } = inspected
    if (clientId !== undefined && (this.owners.get(clientId) ?? user) !== user) throw new DocumentRefusal('client-id')
    const dropped = this.change((document) => document.take(inspected, new Set(this.issued.values())))
    if (clientId !== undefined) this.owners.set(clientId, user)
    return dropped
  }

  private addRow({ requestId, group, parent }: RowRequest): number | undefined {
    return this.change((document) => {
      const earlier = this.issued.get(requestId)
      if (earlier !== undefined) return document.rows.exists(group, earlier) ? earlier : undefined
      const { groups } = questionnaireFor(stateUrn(this.state))!
      const { parent: around, follows } = groups.get(group)!
      if (follows !== undefined || (around === undefined) !== (parent === undefined)) throw new DocumentRefusal('update-refused', 'row')
      if (around !== undefined && !document.rows.exists(around, parent!)) return undefined
      const index = Math.max(0, ...document.rowNumbers, ...this.issued.values()) + 1
      document.change((doc, rows) => {
        const first = parent ?? 0
        if (rows.isUnusedFirst(group, first)) rows.add(group, first)
        rows.add(group, index)
        if (around !== undefined) doc.getMap('answers').set(answerAddress(around, { group, index }), { r: parent })
      })
      this.issued.set(requestId, index)
      return index
    })
  }

  private fill({ address, value }: FillRequest): boolean {
    return this.change((document) => {
      const kind = questionnaireFor(stateUrn(this.state))!.kindAt(address)
      if (kind === undefined) throw new DocumentRefusal('update-refused', 'question')
      const held = readAnswer(document.doc, address)
      if (held !== undefined) return 'value' in held && held.value === value
      const row = rowOf(address)
      if (row !== null && !document.rows.takesAnswers(row.group, row.index)) return false
      document.change((doc) => (kind === 'text' ? setText(doc, address, value) : setValue(doc, address, value)))
      return true
    })
  }

  /** What an ordinary save, a restore or anything else on the server changes in the document. */
  write(work: (doc: Y.Doc) => void): void {
    this.announce(() => this.change((document) => document.change((doc) => work(doc))))
  }

  answer(address: string, value: Json, isText = true): void {
    this.write((doc) => {
      if (isText) setText(doc, address, value as string)
      else setValue(doc, address, value)
    })
  }

  /** The document is built anew, for this state or the one it holds. */
  rebuild(state: unknown = this.state): void {
    const before = this.hash
    const outcome = syncState({ generation: Math.min(this.builds, MAX_GENERATION), layout: 0, state: new Uint8Array() }, state)
    if (outcome.kind === 'skipped') throw new Error(outcome.error)
    this.stored = { generation: outcome.generation, layout: LAYOUT_VERSION, state: outcome.state }
    this.state = state as AssessmentState
    this.state = this.held()
    this.builds++
    this.seq = 0
    this.owners.clear()
    if (this.hash !== before) this.revision++
    this.tell({ type: 'changed', revision: this.revision, seq: this.seq })
  }
}
