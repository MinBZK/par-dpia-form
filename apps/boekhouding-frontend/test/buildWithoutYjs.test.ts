// @vitest-environment node
import { fileURLToPath } from 'node:url'
import { expect, it, vi } from 'vitest'
import { build, type Rolldown } from 'vite'

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))
const FOR_TYPING_TOGETHER = /node_modules\/(yjs|lib0|y-protocols|@hocuspocus)\/|packages\/assessment-sync\//

it('loads Yjs only for who uses it, not with the app or a page', async () => {
  vi.stubEnv('NODE_ENV', 'production')
  const { output } = (await build({
    root: at(''),
    build: {
      write: false,
      rolldownOptions: { input: [at('index.html'), at('src/documents/index.ts')], preserveEntrySignatures: 'exports-only' },
    },
    logLevel: 'error',
  })) as Rolldown.RolldownOutput
  const chunks = new Map(output.flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file]] : [])))

  /** What comes with a chunk before anything runs: itself and what it imports. */
  function modulesWith(chunk: Rolldown.OutputChunk): string[] {
    const files = new Set([chunk.fileName])
    for (const file of files) chunks.get(file)!.imports.forEach((name) => files.add(name))
    return [...files].flatMap((file) => chunks.get(file)!.moduleIds)
  }
  const startsAt = (path: string) => {
    const chunk = [...chunks.values()].find(({ facadeModuleId }) => facadeModuleId?.endsWith(path))
    expect(chunk, path).toBeDefined()
    return modulesWith(chunk!)
  }

  for (const path of ['index.html', 'src/documents/index.ts', 'src/views/AssessmentEditor.vue', 'src/views/VersionHistory.vue']) {
    expect(startsAt(path).filter((id) => FOR_TYPING_TOGETHER.test(id)), path).toEqual([])
  }
  const document = startsAt('src/documents/docPersistence.ts')
  expect(document.some((id) => id.includes('/node_modules/yjs/'))).toBe(true)
  expect(document.some((id) => id.includes('packages/assessment-sync/'))).toBe(true)
}, 120_000)
