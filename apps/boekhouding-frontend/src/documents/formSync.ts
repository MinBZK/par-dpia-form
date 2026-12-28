import { nextTick, shallowReactive, toRaw, watch, type WatchHandle } from 'vue'
import {
  addInstance,
  answerAddress,
  diffText,
  editFieldKey,
  instanceAddress,
  parseAnswerAddress,
  parseInstanceAddress,
  readAnswer,
  removeAnswer,
  removeInstance,
  setCompleted,
  setText,
  setValue,
  stateFromDoc,
  type AnswerRead,
  type DocChanges,
  type DocumentClient,
  type Json,
  type ShowChanges,
  type TextBinding,
  type Unplaced,
} from '@overheid-assessment/sync'
import {
  hasInstanceMapping,
  hasValue,
  migrateOptionValueAnswers,
  parseInstanceId,
  shouldShowTask,
  taskIsOfTaskType,
  useAnswerStore,
  useTaskDependencies,
  useTaskStore,
  type AnswerValue,
  type AssessmentState,
  type IndexedGroupElement,
} from '@overheid-assessment/core'
import type { useEditorStores } from '../editorStores'
import { carryOver } from './bindEditor'
import { createRowReader, groupAround, groupFollowed, type MissingRow } from './formRows'
import { storableValue, withoutUnstorableCharacters } from './storableText'
import { createTypedText, type OwnText } from './typedText'
import { createTypedValues } from './typedValues'

export interface FormSyncOptions {
  client: DocumentClient
  stores: ReturnType<typeof useEditorStores>
  /** Whether the form is gone. Nothing goes into the document then. */
  isOver: () => boolean
  /** Without this the stores follow the document, and nothing goes back. */
  mayWrite: () => boolean
  /** Rows that the form needs and that only the server can give a number. */
  onMissingRows: (rows: MissingRow[]) => void
  /** The form cannot show or write what is in the document any more, and stopped following it. */
  onUnfit: () => void
  /** Something else than this form gave a question in it another answer. For a text that is at every letter. */
  onOtherAnswer: (instanceId: string) => void
  /** Somebody else answered a question at the same moment, and that answer stays. Or the question went away under it. */
  onOvertaken: (instanceId: string, mine: AnswerValue) => void
  /** The person wrote this in a row that somebody else had just removed. */
  onRowGone: (instanceId: string, mine: AnswerRead) => void
  /** The person gave a question another answer here. */
  onOwnAnswer: (instanceId: string) => void
}

/** Without a key for this long somebody is no longer typing in a short text. */
const TYPING_ENDS_MS = 1_500
/** Whoever types this soon after a text was replaced on screen was already going to, and has not read it. */
const READ_AFTER_MS = 500
/** What the server did not store after this long, the client takes back. */
const STORED_AFTER_MS = 10_000

/** The origin of what the form writes in the document. */
const FORM = { by: 'the form' }

const copyOf = (value: AnswerValue): AnswerValue => {
  if (Array.isArray(value)) return [...value]
  return typeof value === 'object' && value !== null ? { ...value } : value
}

// Images are large, so no comparing by their JSON.
export function sameValue(a: AnswerValue | undefined, b: AnswerValue | undefined): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const [fields, others] = [Object.entries(a), Object.entries(b)]
  return fields.length === others.length && fields.every(([name, held]) => held === b[name as keyof typeof b])
}

const missingFrom = <Item>(items: Iterable<Item>, others: { has: (item: Item) => boolean }): Item[] =>
  [...items].filter((item) => !others.has(item))

/** Of two places for one answer the form shows a row before a loose key, and the nearest group before another. */
function isNearer(address: string, other: string): boolean {
  const [group, otherGroup] = [address, other].map((each) => parseAnswerAddress(each)!.group ?? '')
  return group.length === otherGroup.length ? group > otherGroup : group.length > otherGroup.length
}

/**
 * Keeps the stores of a form and the document of its assessment equal, in both
 * directions and at once. The document has the last word: what it does not
 * take goes out of the stores again.
 */
export function createFormSync({ client, stores, isOver, mayWrite, onMissingRows, onUnfit, onOtherAnswer, onOvertaken, onRowGone, onOwnAnswer }: FormSyncOptions) {
  const answerStore = useAnswerStore()
  const taskStore = useTaskStore()
  const { syncInstances } = useTaskDependencies()
  const form = stores.editedNamespace()
  const readRows = createRowReader(form)
  const tasks = () => stores.definedTasks()

  /** Per answer where the document holds it. In an old state that can be more than one place. */
  const places = new Map<string, Set<string>>()
  /**
   * Rows that somebody removed here. The document can still have answers in
   * them, of whoever wrote at that moment: they go once the removal is stored,
   * and stay when the server refuses that. Until then the form does as if they
   * are gone, and does not add to them. That would bring the row back. By the
   * time that this page heard of it.
   */
  const removedRows = new Map<string, number>()
  /** Where those answers are. */
  const leftBehind = new Set<string>()
  /** How many editors write a text in the document themselves. */
  const bound = new Map<string, number>()
  /** Those editors, as the origin of what somebody types in them. */
  const editors = new Set<unknown>()
  /** What brings an editor back to its text, after somebody typed in it while its row was gone. */
  const lateEditors = new Set<() => void>()

  /** What the person typed or uploaded in a field that takes one value. A choice is quickly made again. */
  const typed = createTypedValues<AnswerValue>()
  const isOfType = (key: string, ...types: Parameters<typeof taskIsOfTaskType>[1][]) => {
    const task = tasks()[parseInstanceId(key).taskId]
    return task !== undefined && types.some((type) => taskIsOfTaskType(task, type))
  }

  /**
   * The short texts that somebody is typing in here. Their field keeps what
   * they type. From the moment that a text of somebody else stands in the
   * document it does not go there any more: of two texts one stays, whole.
   */
  const typing = new Map<string, { timer: ReturnType<typeof setTimeout> | undefined; isBehind: boolean; isLost: boolean }>()
  /** Those with text that is only in the field. */
  const onlyInField = shallowReactive(new Set<string>())
  /** The short texts that were replaced on screen just now, with what somebody saw before that. */
  const unread = new Map<string, { text: string; at: number }>()
  const isShortText = (key: string) => isOfType(key, 'text_input')

  // What the stores held after the last step. What differs from it, the form did.
  const shown = new Map<string, AnswerValue>()
  let shownRows = new Map<string, string | null>()
  let shownCompleted = new Set<string>()
  /**
   * Rows that the form does not show, or no longer because of a row that they
   * followed. A row of a colleague can also be here before what it follows, so
   * these are all that may go.
   */
  let leftovers: string[] = []

  const typedText = createTypedText(client)
  /** The open text that somebody typed in last. */
  let lastTyped: string | undefined
  /** All that was typed in the text that is on its way to the list of the client. */
  let whole: { address: string } & OwnText | null = null
  /** What stood in the texts that went to that list and can come back, by the id they have there. */
  const hiddenTexts = new Map<number, { address: string; all: string }>()

  let isUnfit = false
  let isFollowing = false
  /** What looks whether the form changed. That walks through everything the form holds. */
  let watchers: WatchHandle[] = []
  let isEditing = false
  let isCheckPlanned = false
  let filled: { answers: object; rows: object } | null = null

  // Whoever puts other stores in place, for another page or another form, edits nothing.
  const isActive = () => filled !== null && !isUnfit && !isOver() && stores.ownsStores()
    && toRaw(answerStore.answers[form]) === filled.answers
    && toRaw(taskStore.taskInstances[form]) === filled.rows

  // ---- Where things are

  /** Where the document has the answer to an instance of a question. */
  function addressOf(instanceId: string, questions = tasks()): string {
    const { taskId, index } = parseInstanceId(instanceId)
    const task = questions[taskId]
    const group = task && groupAround(questions, task)
    return group && index !== undefined ? answerAddress(taskId, { group: group.id, index }) : instanceId
  }

  /** The marker of the row that an address is in, or the address itself. */
  function markerOf(address: string): string {
    const { key, group, index } = parseAnswerAddress(address)!
    return group === undefined ? key : instanceAddress(group, index)
  }

  /** The marker of the row that an instance of a question is in or is itself. For another question its own name. */
  function rowOf(key: string): string {
    const task = tasks()[parseInstanceId(key).taskId]
    return task === undefined || task.repeatable ? key : markerOf(addressOf(key))
  }

  function isRemoved(row: string): boolean {
    const instances = client.doc.getMap('instances')
    if (!removedRows.has(row) || instances.has(row)) return false
    const { group, index } = parseInstanceAddress(row)!
    // Without any other the first one is there by itself.
    return index > 0 || [...instances.keys()].some((marker) => parseInstanceAddress(marker)!.group === group)
  }

  /** Whether an answer is in one of these rows. That to a question that is a row itself stands in the row around it. */
  const isIn = (address: string, rows: { has: (row: string) => boolean }) => rows.has(markerOf(address)) || rows.has(editFieldKey(address))
  const isLeftBehind = (address: string): boolean => isIn(address, { has: isRemoved })

  /** Whether nothing may be written in a row until the server has its removal. */
  const isGone = (row: string): boolean => isRemoved(row)
    && (!shownRows.has(row) || [...leftBehind].some((address) => isIn(address, new Set([row]))))

  /** The state of the document as the form shows it. */
  function readState(): AssessmentState {
    const state = stateFromDoc(client.doc) as unknown as AssessmentState
    for (const address of leftBehind) {
      const { key, group, index } = parseAnswerAddress(address)!
      if (group === undefined) delete state.answers[key]
      // Only the answer of a question that is a row itself can go out of a row that stays.
      else state.answers[group] = (state.answers[group] as IndexedGroupElement[]).flatMap((row) => {
        if (row._index !== index) return [row]
        const { [key]: _left, ...others } = row
        return isRemoved(markerOf(address)) ? [] : [others as IndexedGroupElement]
      })
    }
    return state
  }

  /** The markers of the rows that may not go, because somebody filled something in there. */
  function filledRows(): Set<string> {
    const addresses = [...places.values()].flatMap((held) => [...held])
    return new Set(addresses.filter((address) => hasValue(heldIn(address))).map(markerOf))
  }

  function removeRow(marker: string): void {
    const { group, index } = parseInstanceAddress(marker)!
    removeInstance(client.doc, group, index)
  }

  /** Keeps up where an answer is. Gives back which one it is about. */
  function place(address: string): string {
    const key = editFieldKey(address)
    const at = places.get(key) ?? new Set()
    const held = readAnswer(client.doc, address)
    const isLeft = held !== undefined && isLeftBehind(address)
    if (isLeft) leftBehind.add(address)
    else leftBehind.delete(address)
    if (held !== undefined && held.kind !== 'raw' && !isLeft) at.add(address)
    else at.delete(address)
    if (at.size > 0) places.set(key, at)
    else places.delete(key)
    return key
  }

  /** The value at one of the places. */
  const heldIn = (address: string) => (readAnswer(client.doc, address) as { value: AnswerValue }).value

  function heldAt(key: string): { address: string; value: AnswerValue } | undefined {
    const [first, ...others] = places.get(key) ?? []
    if (first === undefined) return undefined
    const address = others.reduce((best, other) => (isNearer(other, best) ? other : best), first)
    return { address, value: heldIn(address) }
  }

  // ---- From the document to the stores

  /** Changes the stores, which is no change of the form: that is looked at once, at the end. */
  function follow(work: () => void): void {
    if (isFollowing) return work()
    isFollowing = true
    watchers.forEach((watcher) => watcher.pause())
    try {
      work()
    } finally {
      watchers.forEach((watcher) => watcher.resume())
      isFollowing = false
    }
  }

  function showAnswer(key: string): void {
    const answers = answerStore.answers[form]
    const held = heldAt(key)
    if (held === undefined) {
      delete answers[key]
      shown.delete(key)
      return
    }
    const answer = { value: held.value, lastEditedAt: new Date().toISOString() }
    const { value } = migrateOptionValueAnswers({ [key]: answer }, tasks())[key]
    if (!sameValue(answers[key]?.value, value)) answers[key] = { ...answer, value }
    shown.set(key, copyOf(value))
  }

  /** Shows an answer of somebody else. */
  function replaceOnScreen(key: string): void {
    const before = String(shown.get(key) ?? '')
    showAnswer(key)
    if (!isShortText(key)) return
    const { text, at } = unread.get(key) ?? { text: before, at: -Infinity }
    unread.set(key, { text: Date.now() - at < READ_AFTER_MS ? text : before, at: Date.now() })
  }

  /** Somebody who begins to type goes on in the text that they had read. */
  function beginTyping(key: string): void {
    const { text, at } = unread.get(key) ?? { text: '', at: -Infinity }
    if (!isShortText(key) || typing.has(key) || Date.now() - at >= READ_AFTER_MS || !heldAt(key)) return
    const answer = answerStore.answers[form][key]
    const value = carryOver(String(shown.get(key) ?? ''), String(answer.value ?? ''), text)
    follow(() => { answerStore.answers[form][key] = { ...answer, value } })
    typing.set(key, { timer: undefined, isBehind: true, isLost: true })
  }

  function goOnTyping(key: string): void {
    const { timer, ...before } = typing.get(key) ?? { timer: undefined, isBehind: false, isLost: false }
    clearTimeout(timer)
    typing.set(key, { ...before, timer: setTimeout(() => stopTyping(key), TYPING_ENDS_MS) })
  }

  /** Looks whether a field that somebody types in goes on with that, although the document has another text. */
  function staysAsTyped(key: string): boolean {
    const own = typing.get(key)
    if (own === undefined) return false
    const held = heldAt(key)
    own.isBehind ||= !sameValue(held?.value, shown.get(key))
    // The question is gone, or its answer is.
    if (held === undefined) stopTyping(key)
    return held !== undefined && own.isBehind
  }

  function forgetTyping(key: string): void {
    clearTimeout(typing.get(key)?.timer)
    typing.delete(key)
    onlyInField.delete(key)
  }

  /** From here on the field shows what the document has. */
  function stopTyping(key: string): void {
    const own = typing.get(key)!
    forgetTyping(key)
    const mine = shown.get(key)
    if (!own.isBehind || mine === undefined) return
    if (isActive()) follow(() => replaceOnScreen(key))
    const held = heldAt(key)?.value
    if (sameValue(mine, held)) return
    if (own.isLost && hasValue(mine)) onOvertaken(key, mine)
    if (held !== undefined) onOtherAnswer(key)
    if (hasValue(mine) !== hasValue(held)) planCheck()
  }

  function showCompleted(): void {
    const held = new Set(client.doc.getMap('completed').keys())
    const current = taskStore.completedRootTaskIds[form]
    if (held.size !== current.size || missingFrom(held, current).length > 0) taskStore.completedRootTaskIds[form] = held
    shownCompleted = new Set(held)
  }

  function rowsInStore(): Map<string, string | null> {
    const rows = Object.values(toRaw(taskStore.taskInstances[form])).filter(({ taskId }) => tasks()[taskId]?.repeatable)
    return new Map(rows.map(({ id, parentInstanceId }) => [id, parentInstanceId]))
  }

  /** Gives the form the rows that a load of the document gives it, and touches no other. */
  function showRows(): void {
    const { groups, missing } = readRows(readState())
    for (const [taskId, rows] of groups) {
      for (const { id, parentInstanceId } of taskStore.getInstancesForTask(taskId)) {
        if (rows.get(id) !== parentInstanceId) taskStore.removeRepeatableTaskInstance(id)
      }
      for (const [id, parent] of rows) {
        if (taskStore.getInstanceById(id)) continue
        taskStore.addRepeatableTaskInstance(taskId, parent!, parseInstanceId(id).index)
      }
    }
    syncInstances.value(true)
    const rows = rowsInStore()
    leftovers.push(...missingFrom(shownRows.keys(), rows))
    shownRows = rows
    // The form has a first row by itself, and that one can be used again.
    for (const row of removedRows.keys()) if (!isGone(row) && rows.has(row)) removedRows.delete(row)
    if (missing.length > 0) onMissingRows(missing)
  }

  function findPlaces(): void {
    places.clear()
    leftBehind.clear()
    for (const [key, held] of Object.entries(stateFromDoc(client.doc).answers)) {
      if (!Array.isArray(held)) place(key)
      else for (const { _index, ...answers } of held) {
        for (const child of Object.keys(answers)) place(answerAddress(child, { group: key, index: _index }))
      }
    }
  }

  /**
   * Whether an open text only stands where no editor of this form looks for
   * it. The editor would be empty, and typing in it would replace that text.
   */
  function isOutOfSight(key: string, questions = tasks()): boolean {
    const task = questions[parseInstanceId(key).taskId]
    if (!task || !taskIsOfTaskType(task, 'open_text')) return false
    const filled = [...places.get(key) ?? []].filter((address) => hasValue(heldIn(address)))
    return filled.length > 0 && !filled.includes(addressOf(key, questions))
  }

  /** Stops following the document when the form cannot show these answers. */
  function stillFits(keys: Iterable<string>): boolean {
    if (![...keys].some((key) => isOutOfSight(key))) return true
    isUnfit = true
    onUnfit()
    return false
  }

  function showEverything(): void {
    findPlaces()
    if (!stillFits(places.keys())) return
    follow(() => {
      for (const key of new Set([...places.keys(), ...Object.keys(answerStore.answers[form])])) if (!staysAsTyped(key)) showAnswer(key)
      showCompleted()
      showRows()
    })
    noteLeftovers()
  }

  /**
   * Takes the rows out that this page put back in a document that never had
   * what they are in or follow. The server would refuse all other work with
   * them. What somebody filled in there goes on the list.
   */
  function dropLooseRows(): void {
    const { doc } = client
    const markers = doc.getMap('instances')
    const ofThisPage = [...markers.keys()].filter((marker) => markers._map.get(marker)!.id.client === doc.clientID)
    if (ofThisPage.length === 0 || !mayWrite()) return
    let loose: string[]
    // Another row can follow the one that goes.
    do {
      const { groups, tasks: questions } = readRows(stateFromDoc(doc) as unknown as AssessmentState)
      loose = ofThisPage.filter((marker) => {
        const { group, index } = parseInstanceAddress(marker)!
        const needed = groupFollowed(questions, questions[group]) ?? groupAround(questions, questions[group])
        return markers.has(marker) && needed !== undefined && !groups.get(needed.id)!.has(instanceAddress(needed.id, index))
      })
      loose.forEach(dropRow)
    } while (loose.length > 0 && mayWrite())
    if (isActive()) follow(showRows)
  }

  function dropRow(marker: string): void {
    // What goes on the list can bring to light that this person may not write any more.
    if (!mayWrite()) return
    const { doc } = client
    const inRow = [...doc.getMap('answers').keys()].filter((address) => markerOf(address) === marker)
    const held = inRow.map((address) => ({ address, mine: readAnswer(doc, address)! }))
    write(() => removeRow(marker))
    // With nothing in its place it is an answer that somebody took away.
    for (const { address, mine } of held) client.setAside({ address, reason: 'changed', mine })
  }

  function noteLeftovers(): void {
    leftovers = missingFrom(client.doc.getMap('instances').keys(), shownRows)
  }

  /** What goes wrong with one answer does not keep the others from the screen. */
  function forEachAnswer(addresses: Iterable<string>, work: (address: string) => void): void {
    for (const address of addresses) {
      try {
        work(address)
      } catch (error) {
        console.error('Failed to follow an answer in the document:', error)
      }
    }
  }

  /** Somebody else's answer hides this question. What was typed here goes on the list of the client. */
  function hide(instanceId: string, by?: string): void {
    if (!mayWrite()) return
    const address = addressOf(instanceId)
    whole = { address, ...typedText.take(address) }
    // What was put back is of whoever typed it. The client does not know it from the rest.
    if (typedText.hasPutBack(address)) write(() => typedText.remove(address))
    else client.setAside({ address, reason: 'hidden', by }, FORM)
    // Nothing of it was left in the document.
    if (whole !== null) client.setAside({ address, reason: 'hidden', by, mine: { kind: 'text', value: whole.own } }, FORM)
    whole = null
    planCheck()
  }

  /** The text can go in the same change that hides its question, and then the form sees no answer that is hidden. */
  function lookForHidden(): void {
    const key = lastTyped && editFieldKey(lastTyped)
    if (key && typedText.wasTaken(lastTyped!) && isActive() && key in taskStore.taskInstances[form]
      && !shouldShowTask(parseInstanceId(key).taskId, key, taskStore, answerStore, form)) hide(key)
    typedText.goOn()
  }

  function followTyped(answers: Iterable<string>, isOfOther: boolean): void {
    forEachAnswer(answers, (address) => {
      const task = tasks()[parseInstanceId(editFieldKey(address)).taskId]
      if (task && taskIsOfTaskType(task, 'open_text')) typedText.follow(address, isOfOther)
    })
    if (isOfOther) void nextTick(lookForHidden)
  }

  /** For `changed` of the client. */
  function changed({ answers: touched, instances, completed }: DocChanges, origin: unknown): void {
    if (!isActive()) return
    const answers = new Set(touched)
    if (instances.size > 0) {
      for (const [, held] of places) for (const address of held) if (isIn(address, instances)) answers.add(address)
      leftBehind.forEach((address) => answers.add(address))
      for (const row of instances) {
        if (client.doc.getMap('instances').has(row)) removedRows.delete(row)
        else removedRows.set(row, Date.now())
      }
    }
    // An answer can go from one place to another in one change.
    forEachAnswer(answers, place)
    if (!stillFits([...answers].map(editFieldKey))) return
    followTyped(answers, origin !== FORM && !editors.has(origin))
    follow(() => {
      let hasOtherRows = instances.size > 0
      forEachAnswer(answers, (address) => {
        const key = editFieldKey(address)
        const before = shown.get(key)
        const isOfOther = origin !== FORM && !editors.has(origin) && key in taskStore.taskInstances[form]
        const mine = isOfOther ? typed.overtakenAt(client.doc, address) : undefined
        const isLost = mine !== undefined
        if (isLost && typing.has(key)) typing.get(key)!.isLost = true
        if (isOfOther && staysAsTyped(key)) return
        if (isOfOther) replaceOnScreen(key)
        else showAnswer(key)
        const after = shown.get(key)
        // A row can be there for its answers alone, and without an answer this is the link to the row around it.
        hasOtherRows ||= address.includes('[') && (before === undefined || after === undefined || hasValue(before) !== hasValue(after))
        if (mine !== undefined && hasValue(mine) && !sameValue(mine, after)) onOvertaken(key, mine)
        if (isOfOther && after !== undefined && !sameValue(before, after)) onOtherAnswer(key)
        else if (isEditing || editors.has(origin)) onOwnAnswer(key)
      })
      if (completed.size > 0) showCompleted()
      // What the form does itself can be half done here.
      if (hasOtherRows && origin !== FORM) showRows()
    })
    lateEditors.forEach((catchUp) => catchUp())
  }

  /** This page has what is stored now. What is still in a removed row then, the server left there. */
  function heard(): void {
    const isStored = [...removedRows].filter(([, at]) => Date.now() - at >= STORED_AFTER_MS)
    for (const [row] of isStored) removedRows.delete(row)
    if (!isActive() || isStored.length === 0 || leftBehind.size === 0) return
    const keys = [...leftBehind].map(place)
    follow(() => {
      keys.filter((key) => !staysAsTyped(key)).forEach(showAnswer)
      showRows()
    })
    lateEditors.forEach((catchUp) => catchUp())
  }

  // ---- From the stores to the document

  const write = (work: () => void) => { if (mayWrite()) client.doc.transact(work, FORM) }

  /** With `isForEditor` also in a text that an editor shows, which follows it. */
  function writeAnswer(key: string, value: AnswerValue, isForEditor = false): void {
    const task = tasks()[parseInstanceId(key).taskId]
    if (task === undefined) return
    const address = addressOf(key)
    const row = rowOf(key)
    // The server refuses a row that did not come from the document.
    const isInRow = task.repeatable || row !== address
    if (isGone(row) || (isInRow && row in taskStore.taskInstances[form] && !shownRows.has(row))) return

    const storable = storableValue(value)
    const isText = typeof storable === 'string'
      && (taskIsOfTaskType(task, 'open_text') || readAnswer(client.doc, address)?.kind === 'text')
    if (isText && !isForEditor && bound.has(address)) return
    for (const other of missingFrom(places.get(key) ?? [], new Set([address]))) removeAnswer(client.doc, other)
    if (isText) setText(client.doc, address, storable)
    else setValue(client.doc, address, storable)
  }

  function carryAnswers(): void {
    isEditing = true
    queueMicrotask(() => { isEditing = false })
    const answers = answerStore.answers[form]
    const changed = Object.keys(answers).filter((key) => !shown.has(key) || !sameValue(answers[key].value, shown.get(key)))
    const removed = [...shown.keys()].filter((key) => !(key in answers))
    for (const key of changed) if (isGone(rowOf(key)) && hasValue(answers[key].value)) onRowGone(key, { kind: 'value', value: copyOf(answers[key].value) as Json })
    changed.forEach(beginTyping)
    const behind = changed.filter((key) => typing.get(key)?.isBehind)
    for (const key of behind) {
      shown.set(key, copyOf(answers[key].value))
      typing.get(key)!.isLost = true
      onlyInField.add(key)
      goOnTyping(key)
    }
    removed.forEach(forgetTyping)
    const edited = missingFrom(changed, new Set(behind))
    if (edited.length + removed.length === 0) return
    write(() => {
      for (const key of removed) places.get(key)?.forEach((address) => removeAnswer(client.doc, address))
      edited.forEach(bringRows)
      for (const key of edited) writeAnswer(key, answers[key].value)
    })
    for (const key of edited) {
      const address = addressOf(key)
      if (isOfType(key, 'text_input', 'date', 'image') && readAnswer(client.doc, address)?.kind === 'value') typed.wrote(client.doc, address, copyOf(answers[key].value))
    }
    follow(() => [...edited, ...removed].forEach(showAnswer))
    for (const key of edited) if (isShortText(key) && heldAt(key)) goOnTyping(key)
    // A row without a marker is only there for its answer.
    if (removed.some((key) => key.includes('['))) planCheck()
  }

  function carryRows(): void {
    const rows = rowsInStore()
    const removed = missingFrom(shownRows.keys(), rows)
    if (removed.length === 0 && rows.size === shownRows.size) return
    const inUse = filledRows()
    write(() => {
      for (const marker of removed) {
        shownRows.delete(marker)
        if (!inUse.has(marker)) removeRow(marker)
        // The answer of a question that is a row itself stood in a row of the group around it, under the same number.
        const { group, index } = parseInstanceAddress(marker)!
        const around = groupAround(tasks(), tasks()[group])
        const other = around && instanceAddress(around.id, index)
        if (other && !inUse.has(other) && !rows.has(other)) removeRow(other)
      }
    })
    planCheck()
  }

  /**
   * Whether the form shows this row as the first one of the row with its
   * number, while it was in another row before. Yjs keeps the name of a link
   * that is gone.
   */
  function isFirstElsewhere(row: string, parent: string | null): boolean {
    const { group, index } = parseInstanceAddress(row)!
    const around = groupAround(tasks(), tasks()[group])
    return around !== undefined && parseInstanceId(parent!).index === index && !client.doc.getMap('instances').has(row)
      && client.doc.getMap('answers')._map.has(answerAddress(around.id, { group, index }))
  }

  /**
   * The rows that the document needs before something can stand in this one:
   * itself, what it is in and what it follows, as far as those are here as the
   * first of another row. What a colleague still writes in the row that went
   * would land there, so they wait for somebody to write in this one.
   */
  function rowsToBring(row: string): string[] {
    const parent = shownRows.get(row)
    if (parent === undefined) return []
    const { group, index } = parseInstanceAddress(row)!
    const followed = groupFollowed(tasks(), tasks()[group])
    return [
      ...(followed ? rowsToBring(instanceAddress(followed.id, index)) : []),
      ...rowsToBring(parent!),
      ...(isFirstElsewhere(row, parent) ? [row] : []),
    ]
  }

  /** The person is about to write here. */
  function bringRows(key: string): void {
    if (isGone(rowOf(key))) return
    const rows = rowsToBring(rowOf(key))
    for (const row of rows) {
      const { group, index } = parseInstanceAddress(row)!
      addInstance(client.doc, group, index)
    }
    // The rows that follow these can be in the document too now.
    if (rows.length > 0) planCheck()
  }

  /** The form is in the middle of it now, and the rows that follow come with its next update. */
  function planCheck(): void {
    if (isCheckPlanned) return
    isCheckPlanned = true
    void nextTick(() => {
      isCheckPlanned = false
      complete()
    })
  }

  function carryCompleted(): void {
    const completed = taskStore.completedRootTaskIds[form]
    write(() => {
      for (const id of missingFrom(completed, shownCompleted)) setCompleted(client.doc, id, true)
      for (const id of missingFrom(shownCompleted, completed)) setCompleted(client.doc, id, false)
    })
    shownCompleted = new Set(completed)
  }

  /**
   * Bring the document to what a save of the whole form would store: the rows
   * that follow another row by themselves, the row that each one is in, and
   * values as the form writes them today. `isCaughtUp` says that the document
   * has what the server has, so that every row is here with what it follows.
   */
  function complete(isCaughtUp = false): void {
    if (!isActive()) return
    follow(showRows)
    if (isCaughtUp) noteLeftovers()
    const { doc } = client
    const inUse = filledRows()
    // On its own, so that the empty answers in those rows are out of `places` below.
    write(() => {
      for (const marker of missingFrom(leftovers.splice(0), shownRows)) if (!inUse.has(marker) && !isRemoved(marker)) removeRow(marker)
    })
    const sizes = new Map<string, number>()
    for (const { group } of [...shownRows.keys()].map((row) => parseInstanceAddress(row)!)) {
      sizes.set(group, (sizes.get(group) ?? 0) + 1)
    }
    write(() => {
      for (const [row, parent] of shownRows) {
        const { group, index } = parseInstanceAddress(row)!
        const around = groupAround(tasks(), tasks()[group])
        const parentIndex = around && parseInstanceId(parent!).index!
        // A form has the first row by itself as long as there is no other.
        const isNeeded = (index !== 0 || sizes.get(group)! > 1) && (hasInstanceMapping(tasks()[group]) || parentIndex === index)
        if (doc.getMap('instances').has(row) || (isNeeded && rowsToBring(row).length === 0)) {
          addInstance(doc, group, index, around && { group: around.id, index: parentIndex! })
        }
      }
      for (const [key, value] of shown) {
        if (typing.get(key)?.isBehind) continue
        const held = heldAt(key)!
        if (held.address === addressOf(key) && !sameValue(held.value, value)) writeAnswer(key, value)
      }
    })
  }

  return {
    /** Whether the form can write in this document what it shows of it. */
    fits(): boolean {
      try {
        findPlaces()
        // The form itself has no questions yet.
        const { hasLooseAnswers, tasks: questions } = readRows(stateFromDoc(client.doc) as unknown as AssessmentState)
        return !hasLooseAnswers && ![...places.keys()].some((key) => isOutOfSight(key, questions))
      } catch {
        return false
      }
    },
    changed,
    heard,
    /** Leaves the rows that wait for somebody to write in them out of a state of the form, as the document does. */
    withoutWaitingRows(state: Record<string, unknown>): Record<string, unknown> {
      const isWaiting = (group: string, { _index }: { _index: number }) => rowsToBring(instanceAddress(group, _index)).length > 0
      const answers = Object.entries(state.answers as AssessmentState['answers']).map(([key, held]) =>
        [key, Array.isArray(held) ? held.filter((row) => Object.keys(row).length > 1 || !isWaiting(key, row)) : held])
      return { ...state, answers: Object.fromEntries(answers) }
    },
    /** For `replaced` of the client. */
    replaced: () => {
      // Before the client sends anything.
      void nextTick(dropLooseRows)
      // The client itself compares what was unsent with what is there now.
      typed.forget()
      removedRows.clear()
      if (!isActive()) return
      typedText.followAll()
      showEverything()
      lateEditors.forEach((catchUp) => catchUp())
      void nextTick(lookForHidden)
    },
    complete,

    /** From here on the stores follow the document. The form has filled them. */
    start(): void {
      filled = { answers: toRaw(answerStore.answers[form]), rows: toRaw(taskStore.taskInstances[form]) }
      showEverything()
    },

    /** From here on the document follows the stores, until the scope around this ends. */
    watchForm(): void {
      const whenEdited = (carry: () => void) => () => { if (!isFollowing && isActive()) carry() }
      const options = { deep: true, flush: 'sync' } as const
      watchers = [
        watch(() => answerStore.answers[form], whenEdited(carryAnswers), options),
        watch(() => Object.keys(taskStore.taskInstances[form]), whenEdited(carryRows), options),
        watch(() => taskStore.completedRootTaskIds[form], whenEdited(carryCompleted), options),
      ]
    },

    /**
     * Keep an editor equal to the text of a question. From then on that text
     * goes past the stores into the document, and they follow it.
     */
    bindText(instanceId: string, show: ShowChanges): Pick<TextBinding, 'address' | 'text' | 'type' | 'release'> {
      const address = addressOf(instanceId)
      const row = rowOf(instanceId)
      let visible = ''
      /** What the editor shows of a row that is gone: all that stood there, and what somebody still types after it. */
      let late: string | undefined
      const binding = client.bindText(address, (changes) => {
        // This comes before the form knows which rows went.
        if (client.doc.getMap('instances')._map.get(row)?.deleted) late ??= visible
        if (late !== undefined) return
        show(changes)
        visible = binding.text
      })
      visible = binding.text
      const catchUp = () => {
        if (late === undefined || isGone(row)) return
        const before = late
        // `show` can read the text.
        late = undefined
        show(diffText(before, binding.text))
        visible = binding.text
      }
      lateEditors.add(catchUp)
      editors.add(binding)
      bound.set(address, (bound.get(address) ?? 0) + 1)
      return {
        address,
        get text() { return late ?? binding.text },
        type(value, caret) {
          if (isUnfit || isOver()) return
          const storable = withoutUnstorableCharacters(value)
          if (storable !== value) show(diffText(value, storable))
          if (isGone(row)) {
            late = storable
            onRowGone(instanceId, { kind: 'text', value: storable })
            return
          }
          if (storable !== binding.text) lastTyped = address
          if (storable !== binding.text) write(() => bringRows(instanceId))
          binding.type(storable, withoutUnstorableCharacters(value.slice(0, caret)).length)
          visible = binding.text
        },
        release() {
          binding.release()
          editors.delete(binding)
          lateEditors.delete(catchUp)
          const others = bound.get(address)! - 1
          if (others > 0) bound.set(address, others)
          else bound.delete(address)
        },
      }
    },

    addressOf,

    /** Nobody is in a field any more: every short text shows what the document has. */
    stopTyping: () => [...typing.keys()].forEach(stopTyping),

    /** Whether something that somebody types is only in its field. */
    isAhead: (): boolean => onlyInField.size > 0,

    /** Whether the person is giving an answer in the form at this very moment. */
    isEditing: (): boolean => isEditing,

    /** Give a question an answer that nobody typed just now. */
    answer: (instanceId: string, value: AnswerValue): void => write(() => {
      bringRows(instanceId)
      typedText.notTyped(addressOf(instanceId), () => writeAnswer(instanceId, value, true))
    }),

    hide,

    /** An item of the list of the client, with all that was typed in a text that is hidden now. */
    withWholeText(item: Unplaced): Unplaced {
      const { entry } = item
      // When the server refuses the removal of its row the text stays, and then it is not left out.
      if (item.reason === 'gone' && entry.kind === 'answer' && entry.mine?.kind === 'text') hiddenTexts.set(item.id, { address: entry.address, all: entry.mine.value })
      if (whole === null || item.reason !== 'hidden' || entry.kind !== 'answer' || entry.address !== whole.address) return item
      const { address, own, all } = whole
      whole = null
      hiddenTexts.set(item.id, { address, all })
      return own === '' ? item : { ...item, entry: { ...entry, mine: { kind: 'text', value: own } } }
    },

    /** Whether the form shows a text again that went to the list with its question. */
    isBack(id: number): boolean {
      const hidden = hiddenTexts.get(id)
      const value = hidden && answerStore.answers[form][editFieldKey(hidden.address)]?.value
      return typeof value === 'string' && value.includes(hidden!.all)
    },

    noteMixed: typedText.noteMixed,

    /** Take everything out of the document that somebody can fill in. */
    clear(): void {
      const { doc } = client
      doc.transact(() => {
        for (const address of doc.getMap('answers').keys()) removeAnswer(doc, address)
        for (const marker of doc.getMap('instances').keys()) removeRow(marker)
        for (const id of doc.getMap('completed').keys()) setCompleted(doc, id, false)
      })
    },
  }
}

export type FormSync = ReturnType<typeof createFormSync>
