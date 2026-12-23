// Runs every *.spec.mjs in this folder one after the other (they share the
// seeded users and the sync spec depends on poll timing) and fails if any of
// them failed.

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const specs = readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.spec.mjs')).sort()
if (specs.length === 0) {
  console.log('Geen specs gevonden in tests/e2e')
  process.exit(1)
}
const failed = []
for (const spec of specs) {
  const { status } = spawnSync(process.execPath, [fileURLToPath(new URL(spec, import.meta.url))], { stdio: 'inherit' })
  if (status !== 0) failed.push(spec)
  console.log('')
}
if (failed.length > 0) {
  console.log(`Gefaalde specs: ${failed.join(', ')}`)
  process.exit(1)
}
