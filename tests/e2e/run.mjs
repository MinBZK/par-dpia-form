// Runs every e2e spec one after the other (they share the seeded users and
// the sync spec depends on poll timing) and fails if any of them failed.

import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const specs = ['sync.spec.mjs', 'forms.spec.mjs']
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
