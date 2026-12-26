// @vitest-environment node
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { build, type Rolldown } from 'vite'

// Yjs puts this name on the global object, so it is still there once minified.
const MARK = '__ $YJS$ __'

it('builds the offline form without Yjs, which only typing together needs', async () => {
  const frontend = createRequire(new URL('../../boekhouding-frontend/package.json', import.meta.url))
  expect(readFileSync(frontend.resolve('yjs'), 'utf8')).toContain(MARK)

  vi.stubEnv('NODE_ENV', 'production')
  const { output } = (await build({
    root: fileURLToPath(new URL('..', import.meta.url)),
    build: { write: false },
    logLevel: 'error',
  })) as Rolldown.RolldownOutput
  const files = new Map(output.map((file) => [file.fileName, file.type === 'asset' ? String(file.source) : file.code]))
  expect([...files.keys()]).toEqual(['index.html', 'csp-standalone.conf'])
  // Not toContain, that would print the whole file.
  expect(files.get('index.html')!.length).toBeGreaterThan(1_000_000)
  expect(files.get('index.html')!.includes(MARK)).toBe(false)
}, 120_000)
