// A copy of apps/boekhouding-backend/src/utils/diffStates.ts as it is in commit
// 56d2a7ec ("fix(backend): record the first answer in a new group row"), which
// is not on main yet. The version on main leaves the first answer in the first
// row of a new group out of the history. Only the import below differs. Once
// main has that commit, delete this file and import the backend's own.
import { buildFieldUrn } from '../../../../apps/boekhouding-backend/src/utils/fieldId.js'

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

// The answers that sit inside a group row, by the id an edit names them with.
function rowAnswerIds(answers: Record<string, unknown>): Set<string> {
  const ids = new Set<string>()
  for (const value of Object.values(answers)) {
    if (!isGroupedArray(value)) continue
    for (const row of value) {
      for (const childKey of Object.keys(row)) {
        if (childKey !== '_index') ids.add(`${childKey}[${row._index}]`)
      }
    }
  }
  return ids
}

/**
 * Compare two grouped arrays element by element, matching on _index.
 */
function diffGroupedArrays(
  oldArr: GroupRow[] | undefined,
  newArr: GroupRow[] | undefined,
  parentKey: string,
  urn: string | undefined,
  editedBy: string,
  oldAnswers: Record<string, unknown>,
  newAnswers: Record<string, unknown>,
): EditRecord[] {
  const edits: EditRecord[] = []
  const oldByIndex = new Map<number, Record<string, unknown>>()
  const newByIndex = new Map<number, Record<string, unknown>>()

  for (const el of oldArr ?? []) oldByIndex.set(el._index, el)
  for (const el of newArr ?? []) newByIndex.set(el._index, el)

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
        if (k !== '_index') fields[k] = source[k]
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
      const instanceId = `${childKey}[${idx}]`
      // A state can hold an answer of a row under a loose key instead: a
      // version rebuilt from the edits does, and a restore saves that state.
      const oldVal = oldEl?.[childKey] ?? oldAnswers[instanceId]
      const newVal = newEl?.[childKey] ?? newAnswers[instanceId]

      if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
        const fieldId = urn ? buildFieldUrn(urn, instanceId) : instanceId
        edits.push({
          fieldId,
          editType: 'answer_change',
          editedBy,
          oldValue: oldVal ?? null,
          newValue: newVal ?? null,
        })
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
  const oldRowIds = rowAnswerIds(oldAnswers)
  const newRowIds = rowAnswerIds(newAnswers)

  for (const key of allKeys) {
    const oldVal = oldAnswers[key]
    const newVal = newAnswers[key]

    // Handle grouped arrays: compare child-by-child
    if (isGroupedArray(oldVal) || isGroupedArray(newVal)) {
      edits.push(...diffGroupedArrays(
        isGroupedArray(oldVal) ? oldVal : undefined,
        isGroupedArray(newVal) ? newVal : undefined,
        key, urn, editedBy, oldAnswers, newAnswers,
      ))
      continue
    }

    // A loose key for an answer that either state holds inside its row is
    // compared with that row above.
    if (oldRowIds.has(key) || newRowIds.has(key)) continue

    if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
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
