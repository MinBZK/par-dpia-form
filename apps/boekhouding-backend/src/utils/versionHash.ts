import { createHash } from 'node:crypto'
import { answersById, isParentLink } from './answersById.js'
import { canonicalJson } from './canonicalJson.js'
import { buildInstanceId } from './fieldId.js'
import { unwrapLegacyState } from './legacyState.js'

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAnswer(value: unknown): value is { value: unknown } {
  return isObject(value) && 'value' in value
}

export function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
}

export function stateUrn(state: unknown): string | null {
  const urn = isObject(state) && isObject(state.metadata) ? state.metadata.urn : null
  return typeof urn === 'string' ? urn : null
}

/** Whether two URNs differ at most in the version at their end ("urn:nl:dpia:3.0"). */
export function isSameQuestionnaire(urn: string, other: string | null): boolean {
  const withoutVersion = (value: string) => value.slice(0, value.lastIndexOf(':'))
  return other !== null && withoutVersion(urn) === withoutVersion(other)
}

// The content of a state, which is what the hash of a version is taken over:
// the URN, the value of every answer and the completed sections. Timestamps,
// names and the pre-scan answers carried alongside stay out.
//
// An answer of a row is named as the version history names it ("2.1.1[0]"),
// so a state rebuilt from the edit rows, which can hold such an answer under
// that key instead of inside its row, has the same content as the saved one.
//
// An empty value counts as no answer. A row without answers is listed apart,
// except the first one: every group has it without anyone adding it, and the
// history never records that. A row of a nested group that names its parent row
// is listed with the number of that row.
//
// A state from before the v2 format is read in the shape of today, as a
// rebuild of its history reads it.
export function versionContent(state: unknown, urn: string | null = stateUrn(state)) {
  const current = unwrapLegacyState(state)
  const stored = isObject(current) && isObject(current.answers) ? current.answers : {}
  const held = answersById(stored)
  const values = new Map<string, unknown>()
  const emptyRows: Record<string, number[]> = {}
  const parentRows: Record<string, number> = {}

  for (const [id, { value }] of held) {
    if (isAnswer(value)) values.set(id, value.value)
  }

  for (const [groupKey, rows] of Object.entries(stored)) {
    if (!Array.isArray(rows)) continue
    const empty = new Set<number>()
    for (const row of rows) {
      if (!isObject(row) || !Number.isInteger(row._index)) continue
      const index = row._index as number
      for (const [childKey, child] of Object.entries(row)) {
        if (isParentLink(groupKey, childKey, child)) parentRows[buildInstanceId(groupKey, index)] = child
      }
      // A copy that another place holds for this state does not fill the row.
      const filled = Object.entries(row).some(([childKey, child]) =>
        isAnswer(child) && !isEmpty(child.value) && held.get(buildInstanceId(childKey, index))?.group === groupKey)
      if (!filled && index !== 0) empty.add(index)
    }
    if (empty.size > 0) emptyRows[groupKey] = [...empty].sort((a, b) => a - b)
  }

  const completed = isObject(current) && isObject(current.metadata) && Array.isArray(current.metadata.completedTasks)
    ? current.metadata.completedTasks.filter((id): id is string => typeof id === 'string')
    : []

  return {
    answers: Object.fromEntries([...values].filter(([, value]) => !isEmpty(value))),
    completedTasks: [...new Set(completed)].sort(),
    emptyRows,
    // Left out when there is none: a state without nested rows keeps its hash.
    ...(Object.keys(parentRows).length > 0 && { parentRows }),
    urn,
  }
}

// SHA-256, in lower-case hex, over the canonical JSON (RFC 8785) of the content.
export function versionHash(state: unknown, urn?: string | null): string {
  return createHash('sha256').update(canonicalJson(versionContent(state, urn))).digest('hex')
}
