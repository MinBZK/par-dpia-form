import { answersById, isParentLink, type HeldAnswer } from './answersById.js'
import { buildFieldUrn } from './fieldId.js'

export type EditRecord = {
  fieldId: string
  editType: string
  editedBy: string
  oldValue: unknown
  newValue: unknown
}

type GroupRow = { _index: number; [key: string]: unknown }

function isGroupedArray(value: unknown): value is GroupRow[] {
  return Array.isArray(value) && value.length > 0 && typeof value[0]?._index === 'number'
}

// What one comparison of two states keeps across its groups.
type Comparison = {
  urn: string | undefined
  editedBy: string
  oldHeld: Map<string, HeldAnswer>
  newHeld: Map<string, HeldAnswer>
  // The answers that were compared one by one, each once.
  compared: Set<string>
  // Those of them that got an edit. By the key of the answer, not by its
  // field id: an index is a number there, so two keys can share one.
  changed: Set<string>
  // The answers of the rows that went or came as a whole.
  went: Set<string>
  came: Set<string>
}

// The change of one answer, from what the old state holds for it to what the
// new state holds, wherever each holds it.
function answerChange(comparison: Comparison, instanceId: string): EditRecord {
  return {
    fieldId: comparison.urn ? buildFieldUrn(comparison.urn, instanceId) : instanceId,
    editType: 'answer_change',
    editedBy: comparison.editedBy,
    oldValue: comparison.oldHeld.get(instanceId)?.value ?? null,
    newValue: comparison.newHeld.get(instanceId)?.value ?? null,
  }
}

// Whether two JSON values are the same. The fields of an object have no
// order: the database gives them back in an order of its own, and a tab sends
// them in the order they were filled in.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, at) => sameValue(item, b[at]))
  }
  const fields = Object.keys(a)
  return fields.length === Object.keys(b).length
    && fields.every(field => Object.hasOwn(b, field) && sameValue((a as Record<string, unknown>)[field], (b as Record<string, unknown>)[field]))
}

// Rows that repeat a number are one row, in which a later answer replaces
// an earlier one: answersById and the editor read them that way. Merged in
// place: a new copy per row takes time quadratic in the rows.
function rowsByIndex(rows: GroupRow[] = []): Map<number, Record<string, unknown>> {
  const byIndex = new Map<number, Record<string, unknown>>()
  for (const row of rows) {
    const merged = byIndex.get(row._index)
    if (merged) Object.assign(merged, row)
    else byIndex.set(row._index, { ...row })
  }
  return byIndex
}

/**
 * Compare two grouped arrays element by element, matching on _index.
 */
function diffGroupedArrays(
  oldArr: GroupRow[] | undefined,
  newArr: GroupRow[] | undefined,
  parentKey: string,
  comparison: Comparison,
): EditRecord[] {
  const { urn, editedBy, oldHeld, newHeld, compared, changed } = comparison
  const edits: EditRecord[] = []
  const oldByIndex = rowsByIndex(oldArr)
  const newByIndex = rowsByIndex(newArr)

  const allIndices = new Set([...oldByIndex.keys(), ...newByIndex.keys()])

  for (const idx of allIndices) {
    const oldEl = oldByIndex.get(idx)
    const newEl = newByIndex.get(idx)

    const childKeys = new Set<string>()
    if (oldEl) for (const k of Object.keys(oldEl)) { if (k !== '_index') childKeys.add(k) }
    if (newEl) for (const k of Object.keys(newEl)) { if (k !== '_index') childKeys.add(k) }

    // Index 0 always exists implicitly via init(). While it is the only row,
    // its coming and going is not a user action: what it holds is compared
    // answer by answer below, like a row both states have.
    const onlyRow = idx === 0 && (oldEl ? !newArr : !oldArr)

    // Entire instance added or removed — bundle child values into one edit
    if ((!oldEl || !newEl) && !onlyRow) {
      // Collect child field values from the instance that existed
      const source = (oldEl ?? newEl)!
      const fields: Record<string, unknown> = {}
      for (const k of Object.keys(source)) {
        if (k === '_index') continue
        fields[k] = source[k]
        if (!isParentLink(parentKey, k, source[k])) (oldEl ? comparison.went : comparison.came).add(`${k}[${idx}]`)
      }

      const instanceId = `${parentKey}[${idx}]`
      const fieldId = urn ? buildFieldUrn(urn, instanceId) : instanceId
      edits.push({
        fieldId,
        editType: !oldEl ? 'instance_added' : 'instance_removed',
        editedBy,
        oldValue: !oldEl ? null : (Object.keys(fields).length > 0 ? fields : null),
        newValue: !newEl ? null : (Object.keys(fields).length > 0 ? fields : null),
      })
      continue
    }

    for (const childKey of childKeys) {
      // The row itself moved to another parent row. The version history hides
      // these edits, so an answer must never end up here.
      const [oldLink, newLink] = [oldEl, newEl].map(el => (isParentLink(parentKey, childKey, el?.[childKey]) ? el![childKey] : null))
      if (oldLink !== newLink) {
        const rowId = `${parentKey}[${idx}]`
        edits.push({
          fieldId: urn ? buildFieldUrn(urn, rowId) : rowId,
          editType: 'instance_moved',
          editedBy,
          oldValue: { [childKey]: oldLink },
          newValue: { [childKey]: newLink },
        })
      }

      const instanceId = `${childKey}[${idx}]`
      // Once, also when the rows of two groups hold the answer.
      if (compared.has(instanceId)) continue
      compared.add(instanceId)
      // A state can hold an answer of a row somewhere else: a version rebuilt
      // from the edits holds it under a loose key, and a restore saves that.
      if (!sameValue(oldHeld.get(instanceId)?.value, newHeld.get(instanceId)?.value)) {
        changed.add(instanceId)
        edits.push(answerChange(comparison, instanceId))
      }
    }
  }

  return edits
}

/**
 * Compares two states and produces field-level edit records.
 * States use the unwrapped format: answers at top level, completedTasks in metadata.
 * Uses URN-based field identifiers when available.
 */
export function diffStates(
  oldState: unknown,
  newState: unknown,
  editedBy: string,
): EditRecord[] {
  const edits: EditRecord[] = []

  const newMeta = (newState as any)?.metadata || {}
  const urn: string | undefined = newMeta.urn

  const oldAnswers = (oldState as any)?.answers || {}
  const newAnswers = (newState as any)?.answers || {}
  const allKeys = new Set([...Object.keys(oldAnswers), ...Object.keys(newAnswers)])
  const comparison: Comparison = {
    urn,
    editedBy,
    oldHeld: answersById(oldAnswers),
    newHeld: answersById(newAnswers),
    compared: new Set(),
    changed: new Set(),
    went: new Set(),
    came: new Set(),
  }
  const { oldHeld, newHeld, compared, changed, went, came } = comparison

  // The groups first: what a loose key still has to say depends on which
  // answers the rows of every group accounted for.
  const ofGroup = new Map<string, EditRecord[]>()
  for (const key of allKeys) {
    const oldVal = oldAnswers[key]
    const newVal = newAnswers[key]
    if (isGroupedArray(oldVal) || isGroupedArray(newVal)) {
      ofGroup.set(key, diffGroupedArrays(
        isGroupedArray(oldVal) ? oldVal : undefined,
        isGroupedArray(newVal) ? newVal : undefined,
        key, comparison,
      ))
    }
  }

  for (const key of allKeys) {
    const groupEdits = ofGroup.get(key)
    if (groupEdits) edits.push(...groupEdits)

    // A loose key for an answer that was compared with its row, or that
    // belongs to a row that went or came, which is looked at below.
    if (compared.has(key) || went.has(key) || came.has(key)) continue

    // Rows hold their answers under the ids the groups above compared, and
    // none under the key of their group. So a key that holds a plain answer in
    // one state and rows in the other loses or gains that answer.
    const underKey = (value: unknown) => (groupEdits && Array.isArray(value) ? undefined : value)
    const oldVal = underKey(oldAnswers[key])
    const newVal = underKey(newAnswers[key])
    if (!sameValue(oldVal, newVal)) {
      const fieldId = urn ? buildFieldUrn(urn, key) : key
      edits.push({
        fieldId,
        editType: 'answer_change',
        editedBy,
        oldValue: oldVal ?? null,
        newValue: newVal ?? null,
      })
    }
  }

  // A row that went or came as a whole is one edit, which carries the answers
  // of that row. An answer of it that the other state holds as well, under a
  // loose key or in another row, is not explained by that edit: it gets its
  // own. An answer that outlives its row gets one even when it did not change,
  // because the edit of the row takes the answer along when a version is
  // rebuilt (rebuildState replays the rows of a save before its answers).
  for (const instanceId of new Set([...went, ...came])) {
    const oldHolder = oldHeld.get(instanceId)
    const newHolder = newHeld.get(instanceId)
    if (!oldHolder || !newHolder || changed.has(instanceId)) continue
    const outlivesItsRow = went.has(instanceId) && !came.has(instanceId)
    if (sameValue(oldHolder.value, newHolder.value) && !outlivesItsRow) continue
    edits.push(answerChange(comparison, instanceId))
  }

  // Compare completedTasks in metadata
  const oldCompleted = new Set<string>((oldState as any)?.metadata?.completedTasks || [])
  const newCompleted = new Set<string>(newMeta.completedTasks || [])

  for (const id of newCompleted) {
    if (!oldCompleted.has(id)) {
      const fieldId = urn ? buildFieldUrn(urn, `completed.${id}`) : `completed.${id}`
      edits.push({ fieldId, editType: 'section_complete', editedBy, oldValue: false, newValue: true })
    }
  }
  for (const id of oldCompleted) {
    if (!newCompleted.has(id)) {
      const fieldId = urn ? buildFieldUrn(urn, `completed.${id}`) : `completed.${id}`
      edits.push({ fieldId, editType: 'section_complete', editedBy, oldValue: true, newValue: false })
    }
  }

  return edits
}
