const STATE_KEYS = ['$schema', 'metadata', 'answers', '_prescanAnswers'] as const
const METADATA_KEYS = ['urn', 'createdAt', 'createdBy', 'completedTasks'] as const

const CREATED_BY_KEYS = ['name', 'email'] as const
const ANSWER_KEYS = ['value', 'lastEditedAt', 'lastEditedBy'] as const

// The names come from the request and end up in a log line.
const MAX_REPORTED = 20
const MAX_REPORTED_LENGTH = 100

function pick(
  source: Record<string, unknown>,
  keys: readonly string[],
  dropped: Set<string>,
  prefix = '',
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const key of Object.keys(source)) {
    if (keys.includes(key)) {
      result[key] = source[key]
    } else if (dropped.size < MAX_REPORTED) {
      dropped.add(`${prefix}${key.slice(0, MAX_REPORTED_LENGTH)}`)
    }
  }
  return result
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Object.fromEntries defines its keys where an assignment would run the
// `__proto__` setter, so a `__proto__` key is still there for the schema to reject.
function mapValues(source: Record<string, unknown>, fn: (value: unknown) => unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key, fn(value)]))
}

// Anything that is not an object stays as it is: a row holds numbers next to its
// answers, and the schema judges the rest.
function pickAnswers(answers: unknown, dropped: Set<string>): unknown {
  if (!isPlainObject(answers)) return answers
  const pickAnswer = (value: unknown) =>
    isPlainObject(value) ? pick(value, ANSWER_KEYS, dropped, 'answer.') : value
  return mapValues(answers, (value) => Array.isArray(value)
    ? value.map((row) => isPlainObject(row) ? mapValues(row, pickAnswer) : row)
    : pickAnswer(value))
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

  const dropped = new Set<string>()
  const result = pick(state, STATE_KEYS, dropped)
  if (isPlainObject(result.metadata)) {
    const metadata = pick(result.metadata, METADATA_KEYS, dropped, 'metadata.')
    if (isPlainObject(metadata.createdBy)) {
      metadata.createdBy = pick(metadata.createdBy, CREATED_BY_KEYS, dropped, 'metadata.createdBy.')
    }
    result.metadata = metadata
  }
  for (const key of ['answers', '_prescanAnswers']) {
    if (key in result) result[key] = pickAnswers(result[key], dropped)
  }
  return { state: result, dropped: [...dropped] }
}

/**
 * Accept a save from a tab that predates the links between rows, and keep them.
 *
 * Such a tab takes the link of a nested row (`"6.1": 0` in row 2 of `6.1.1`) for
 * an answer. It sends the row back without it, plus a loose `"6.1[2]": 0` that the
 * schema rejects, so every save from that tab would fail. The loose number is
 * dropped and the row gets the link it has in the stored state.
 *
 * A question that is a row by itself, such as a purpose (5.1.1), has its answer in
 * the row of the group above. Its own row holds nothing but the link, and the old
 * tab leaves that row out. It comes back for as long as the answer is there.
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
  const rowsByIndex = (groupId: string, from = previousAnswers) => {
    const rows = from[groupId]
    return new Map(Array.isArray(rows) ? rows.filter(isPlainObject).map((row) => [row._index, row]) : [])
  }

  const answers: Record<string, unknown> = Object.fromEntries(entries
    .filter(([key]) => !looseLinks.has(key))
    .map(([key, value]) => {
      if (!Array.isArray(value)) return [key, value]
      const previousRows = rowsByIndex(key)
      return [key, value.map((row) => {
        if (!isPlainObject(row)) return row
        return { ...linksOf(previousRows.get(row._index), looseLinks), ...row }
      })]
    }))

  // Once per group: a lookup per row takes time quadratic in the rows.
  const parentIds = new Set(Array.from(looseLinks, (key) => key.slice(0, key.lastIndexOf('['))))
  const sentRows = new Map(Array.from(parentIds, (parentId) => [parentId, rowsByIndex(parentId, answers)]))
  for (const groupId of Object.keys(previousAnswers)) {
    const sent = answers[groupId] ?? []
    if (!Array.isArray(sent)) continue
    const present = rowsByIndex(groupId, answers)
    const missing = Array.from(rowsByIndex(groupId).values())
      .filter((row) => !present.has(row._index))
      .map((row) => ({ _index: row._index, ...linksOf(row, looseLinks) }))
      .filter(({ _index, ...links }) => Object.keys(links)
        .some((parentId) => groupId in (sentRows.get(parentId)!.get(_index) ?? {})))
    if (missing.length > 0) answers[groupId] = [...sent, ...missing]
  }
  return { ...state, answers }
}

/** The links of a stored row that the old tab sent back as loose numbers. */
function linksOf(row: Record<string, unknown> | undefined, looseLinks: Set<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row ?? {})
    .filter(([parentId, link]) => typeof link === 'number' && looseLinks.has(`${parentId}[${row!._index}]`)))
}
