import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'))

describe('the package manifest', () => {
  // Inside the monorepo consumers read the TypeScript source, through the
  // types entry and the source condition. A deployed backend has no source and
  // gets the compiled files.
  it('offers the source to tools that ask for it and the build to everything else', () => {
    expect(manifest.exports).toEqual({
      '.': {
        types: './src/index.ts',
        '@overheid-assessment/source': './src/index.ts',
        default: './dist/index.js',
      },
    })
    expect(Object.keys(manifest.exports['.'])).toEqual(['types', '@overheid-assessment/source', 'default'])
    expect(manifest.files).toEqual(['dist'])
    expect(manifest.type).toBe('module')
  })

  it('pins yjs to one version: two replicas must agree on the encoding', () => {
    expect(manifest.dependencies).toEqual({ yjs: expect.stringMatching(/^\d+\.\d+\.\d+$/) })
  })
})
