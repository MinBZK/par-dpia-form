import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormatsDefault from 'ajv-formats'

// ajv-formats ships as CJS (module.exports = fn); under nodenext the default
// import resolves to the module namespace type, so cast to the plugin fn it
// actually is at runtime.
const addFormats = addFormatsDefault as unknown as (ajv: Ajv2020) => void

// The schema is the single source of truth at the repo root, read at startup and
// resolved relative to this module so dev, tests and the production build agree.
const schemaPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../schemas/assessment-output.v2.schema.json',
)
const schema = JSON.parse(readFileSync(schemaPath, 'utf-8'))

// The canonical $schema value every conforming state must carry, derived from the
// schema itself so it cannot drift from the source of truth. Used to normalise lean
// create payloads that omit it (see normalizeCreateState).
export const OUTPUT_SCHEMA_URL: string = schema.properties.$schema.const

// Fail-fast (not allErrors): allErrors lets a malformed payload enumerate thousands
// of errors, blocking the event loop and bloating the log line.
const ajv = new Ajv2020()
addFormats(ajv)
const validate = ajv.compile(schema)
const validateValue = ajv.getSchema(`${schema.$id}#/$defs/answer/properties/value`)!

export interface StateValidationResult {
  valid: boolean
  /** Human-readable validation errors for server-side logging (empty when valid). */
  errors: string
}

// JSON Schema cannot require the rows of a group to carry different numbers.
// Two rows with one number are one row to everything that reads a state by
// row number, and which of the two it reads differs from reader to reader.
function groupWithRepeatedRow(answers: Record<string, unknown>): string | undefined {
  return Object.keys(answers).find((key) => {
    const rows = answers[key]
    return Array.isArray(rows) && new Set(rows.map(row => row._index)).size !== rows.length
  })
}

export function validateState(state: unknown): StateValidationResult {
  if (!validate(state)) {
    return { valid: false, errors: ajv.errorsText(validate.errors) }
  }
  const group = groupWithRepeatedRow((state as { answers: Record<string, unknown> }).answers)
  if (group !== undefined) {
    return { valid: false, errors: `data/answers/${group} must NOT have rows with the same _index` }
  }
  return { valid: true, errors: '' }
}

/** Whether this can be the value of an answer, as validateState asks of each one. */
export function isAnswerValue(value: unknown): boolean {
  return validateValue(value) === true
}
