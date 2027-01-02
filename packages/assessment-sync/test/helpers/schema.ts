import { readFileSync } from 'node:fs'
import { Ajv2020 } from 'ajv/dist/2020.js'
import addFormatsDefault from 'ajv-formats'

// ajv-formats is CommonJS: the default import is the plugin function at run time.
const addFormats = addFormatsDefault as unknown as (ajv: Ajv2020) => void

export const schema = JSON.parse(
  readFileSync(new URL('../../../../schemas/assessment-output.v2.schema.json', import.meta.url), 'utf-8'),
)

const ajv = new Ajv2020()
addFormats(ajv)
const validate = ajv.compile(schema)

/** The schema errors of a state, an empty string when it is valid. */
export function schemaErrors(state: unknown): string {
  return validate(state) ? '' : ajv.errorsText(validate.errors)
}
