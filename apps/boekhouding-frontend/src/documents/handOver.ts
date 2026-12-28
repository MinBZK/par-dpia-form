import { editFieldKey, instanceAddress, parseInstanceAddress, type Held, type KeptEntry } from '@overheid-assessment/sync'
import { hasInstanceMapping, hasValue, useAnswerStore, useTaskStore, type Answer, type FormType } from '@overheid-assessment/core'
import type { LeftOut } from './describeLeft'
import { sameValue } from './formSync'

/** An edit as the ordinary save keeps it. `base` is what it was made over, and is missing when nobody knows. */
export interface KeptEdit {
  key: string
  value: unknown
  base?: unknown
}

type Work<Kind extends KeptEntry['kind']> = Extract<KeptEntry, { kind: Kind }>
type Readable = Exclude<Held, { kind: 'raw' }>

const isReadable = (held: Held): held is Readable => held?.kind !== 'raw'

/**
 * Turns what a tab did not get into the document into edits for the ordinary
 * save, for the form that is open now. `left` has no place in that form.
 */
export function editsForOrdinarySave(work: readonly KeptEntry[], form: FormType) {
  const taskStore = useTaskStore()
  const answers = useAnswerStore().answers[form]
  const tasks = taskStore.flatTasks[form]
  const rows = taskStore.taskInstances[form]
  const edits = new Map<string, KeptEdit>()
  const left: Pick<LeftOut, 'entry' | 'reason'>[] = []

  const add = (edit: KeptEdit) => {
    const earlier = edits.get(edit.key)
    // What counts is what stood there before the first of them.
    edits.set(edit.key, earlier ? { ...earlier, value: edit.value } : edit)
  }

  const answerOf = (held: Readable, lastEditedAt: string): Answer | null =>
    held === null ? null : { value: held.value as Answer['value'], lastEditedAt }

  /** The answer of now when that is still what stood there: the ordinary save compares whole answers. */
  function baseOf(key: string, base: Held): unknown {
    const now = answers[key] ?? null
    const [before, value] = [isReadable(base) ? base?.value ?? null : undefined, now?.value ?? null]
    if (before === undefined) return base
    const isSame = sameValue(before as Answer['value'], value) || (!hasValue(before as Answer['value']) && !hasValue(value))
    return isSame ? now : { value: before }
  }

  /** The ordinary save gives a row a place by itself, unless that row belongs to another one. */
  function isOwnGroup(group: string): boolean {
    const task = tasks[group]
    return !!task?.repeatable && !hasInstanceMapping(task) && !tasks[task.parentId!]?.repeatable
  }

  const added = new Set(work.flatMap(({ kind, address, ...rest }) => (kind === 'row' && 'mine' in rest && rest.mine ? [address] : [])))
  const hasPlace = (key: string, address: string): boolean => {
    if (key in rows) return true
    const row = address.split('/')[0]!
    return added.has(row) && isOwnGroup(parseInstanceAddress(row)!.group)
  }

  function addAnswer(entry: Work<'answer'>): void {
    const key = editFieldKey(entry.address)
    if (!isReadable(entry.mine) || !hasPlace(key, entry.address)) {
      left.push({ entry, reason: 'gone' })
      return
    }
    add({
      key,
      value: answerOf(entry.mine, new Date(entry.since).toISOString()),
      ...(entry.base !== undefined && { base: baseOf(key, entry.base) }),
    })
  }

  function addRow(entry: Work<'row'>): void {
    const { group, index } = parseInstanceAddress(entry.address)!
    // The form makes up a row that belongs to another one, and has no edit for it.
    if (!isOwnGroup(group)) {
      if (!entry.mine) left.push({ entry, reason: 'changed' })
      return
    }
    // Every group has a first row, so there the edit is that it is gone.
    const [there, gone] = index === 0 ? [null, false] : [true, null]
    if (!entry.mine) {
      for (const [address, held] of Object.entries(entry.base ?? {})) {
        const key = editFieldKey(address)
        add({ key, value: null, base: baseOf(key, held) })
      }
    }
    add({ key: `row.${instanceAddress(group, index)}`, value: entry.mine ? there : gone, base: entry.mine ? gone : there })
  }

  for (const entry of work) {
    if (entry.kind === 'answer') addAnswer(entry)
    else if (entry.kind === 'row') addRow(entry)
    else if (entry.kind === 'completed') add({ key: `completed.${entry.address}`, value: entry.mine, base: !entry.mine })
    else left.push({ entry, reason: 'not-kept' })
  }
  return { edits: [...edits.values()], left }
}
