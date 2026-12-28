import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as api from '../src/index.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf-8'))

describe('the package manifest', () => {
  // Inside the monorepo consumers read the TypeScript source, through the
  // types entry and the source condition. A deployed backend has no source and
  // gets the compiled files. The README says more under Verpakking.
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

describe('the public interface', () => {
  it('is this list', () => {
    expect(Object.keys(api).sort()).toEqual([
      'ANSWER_KEY_PATTERN',
      'DocumentClient',
      'InvalidAddressError',
      'InvalidStateError',
      'LAYOUT_VERSION',
      'MAX_INDEX_DIGITS',
      'MAX_KEY_LENGTH',
      'MalformedDocError',
      'OUTPUT_SCHEMA_URL',
      'TASK_ID_PATTERN',
      'addInstance',
      'answerAddress',
      'answerText',
      'applyStateToDoc',
      'changesForEditor',
      'changesOf',
      'checkDoc',
      'diffText',
      'docFromState',
      'editFieldKey',
      'instanceAddress',
      'orphansOf',
      'parseAnswerAddress',
      'parseInstanceAddress',
      'rawText',
      'readAnswer',
      'rebaseText',
      'removeAnswer',
      'removeInstance',
      'setCompleted',
      'setText',
      'setValue',
      'stateFromDoc',
      'taskIdOf',
      'typeInText',
      'viewOf',
    ])
  })
})
