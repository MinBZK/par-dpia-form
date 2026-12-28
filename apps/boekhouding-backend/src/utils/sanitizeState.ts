const STATE_KEYS = ['$schema', 'metadata', 'answers', '_prescanAnswers'] as const
const METADATA_KEYS = ['urn', 'createdAt', 'createdBy', 'completedTasks'] as const

function pick(
  source: Record<string, unknown>,
  keys: readonly string[],
  dropped: string[],
  prefix = '',
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(source)) {
    if (keys.includes(key)) {
      result[key] = source[key]
    } else {
      dropped.push(`${prefix}${key}`)
    }
  }
  return result
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Drop the keys the output schema does not define, before validateState runs.
 *
 * Rows written before the v2 migration carry a top-level `taskState` and a
 * `metadata.activeNamespace` (rebuildState still strips those when replaying old
 * edits). Rejecting them instead of dropping them would lock the owner out of an
 * assessment that has not been re-saved since that migration, so unknown keys are
 * stripped and the strict schema then only sees what it defines.
 *
 * Deliberately an explicit allowlist rather than ajv's removeAdditional: `answers`
 * is an open map (propertyNames + additionalProperties), so removeAdditional would
 * silently delete answers that fail their subschema.
 *
 * Returns what it dropped so the caller can log it. Silent to the client is right
 * here, silent to us is not: a field added to the client state but not to
 * STATE_KEYS would otherwise vanish on every save with nothing to search for.
 */
export function stripUnknownStateKeys(state: unknown): { state: unknown; dropped: string[] } {
  if (!isPlainObject(state)) return { state, dropped: [] }

  const dropped: string[] = []
  const result = pick(state, STATE_KEYS, dropped)
  if (isPlainObject(result.metadata)) {
    result.metadata = pick(result.metadata, METADATA_KEYS, dropped, 'metadata.')
  }
  return { state: result, dropped }
}

/**
 * Accept a save from a tab that predates the links between rows, and keep them.
 *
 * Such a tab takes the link of a nested row (`"6.1": 0` in row 2 of `6.1.1`) for
 * an answer. It sends the row back without it, plus a loose `"6.1[2]": 0` that the
 * schema rejects, so every save from that tab would fail. The loose number is
 * dropped and the row gets the link it has in the stored state.
 */
export function restoreRowLinks(state: unknown, previousState: unknown): unknown {
  if (!isPlainObject(state) || !isPlainObject(state.answers)) return state

  const entries = Object.entries(state.answers)
  const looseLinks = new Set(entries
    .filter(([key, value]) => typeof value === 'number' && key.endsWith(']'))
    .map(([key]) => key))
  if (looseLinks.size === 0) return state

  const previousAnswers = isPlainObject(previousState) && isPlainObject(previousState.answers)
    ? previousState.answers
    : {}
  const rowsByIndex = (groupId: string) => {
    const rows = previousAnswers[groupId]
    return new Map(Array.isArray(rows) ? rows.filter(isPlainObject).map((row) => [row._index, row]) : [])
  }

  const answers = entries
    .filter(([key]) => !looseLinks.has(key))
    .map(([key, value]) => {
      if (!Array.isArray(value)) return [key, value]
      const previousRows = rowsByIndex(key)
      return [key, value.map((row) => {
        if (!isPlainObject(row)) return row
        const links = Object.entries(previousRows.get(row._index) ?? {})
          .filter(([parentId, link]) => typeof link === 'number' && looseLinks.has(`${parentId}[${row._index}]`))
        return { ...Object.fromEntries(links), ...row }
      })]
    })
  return { ...state, answers: Object.fromEntries(answers) }
}
