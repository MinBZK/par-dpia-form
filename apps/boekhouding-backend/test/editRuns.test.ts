// A run of typing is one row in assessment_edits. Over random work sessions a
// history written that way and one with a row for every edit say the same:
// every version rebuilds to the same content, with the same people in the same
// order and the same first old and last new value of every field. Every row
// says who wrote the edits it holds. What was in a field when it was emptied
// stays in the history of that version, with who emptied it, and so does all
// but a few words of what was in it while several people wrote one row.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { canonicalJson } from '../src/utils/canonicalJson.js'
import { goneWithoutATrace, historyOf, lostWhenEmptied, play, rowsAgainstTheRule } from './helpers/editStores.js'
import { getJwks } from './helpers/testContext.js'
import { truncateAll } from './helpers/testDb.js'
import { SHAPES, workSession } from './helpers/workSessions.js'

const SESSIONS = 60
const SAVES = 14
const AUTHORS = 3

// From these seeds on, the sessions show a rule that lets a run go on past a
// row that comes or goes, or past a save from another form.
const FIRST_SEED: Record<keyof typeof SHAPES, number> = {
  'a form with groups': 420,
  'a question that becomes a group and back': 11_000,
  'answers in places the editor does not use': 8280,
  'a form that people type in together': 101,
}

afterAll(async () => {
  await getJwks().close()
})

describe.each(Object.entries(SHAPES))('work sessions in %s', (name, shape) => {
  const found = { versions: 0, rows: 0, edits: 0, emptied: 0, shared: 0, cut: 0, differences: [] as string[], against: [] as string[], lost: [] as string[], gone: [] as string[] }

  beforeAll(async () => {
    await truncateAll(process.env.DATABASE_SERVER_FULL!)
    const { played } = await play(Array.from({ length: SESSIONS }, (_, number) => workSession(shape, FIRST_SEED[name] + number, SAVES, AUTHORS)))
    for (const [number, session] of played.entries()) {
      for (let version = 2; version < session.versions.length + 2; version++) {
        const { runs, everyEdit, stored } = await historyOf(session, version)
        found.versions++
        found.rows += runs.rows
        found.edits += everyEdit.rows
        const differs: string[] = (['content', 'shown', 'authorNames'] as const)
          .filter(part => canonicalJson(runs[part]) !== canonicalJson(everyEdit[part]))
        // Which rows are empty depends on the place an answer is held in, which
        // an edit does not name. In places the editor does not use, the rows
        // that a rebuild lists as empty are not those of the state anyway.
        if (shape.fromTheEditor && (runs.hash !== everyEdit.hash || runs.hash !== stored)) differs.push('hash')
        if (differs.length > 0) found.differences.push(`session ${number}, version ${version}: ${differs}`)

        const { against, shared, cut } = await rowsAgainstTheRule(session, version)
        found.shared += shared
        found.cut += cut
        found.against.push(...against.map(what => `session ${number}, version ${version}: ${what}`))

        const { emptied, lost } = await lostWhenEmptied(session, version)
        found.emptied += emptied
        found.lost.push(...lost.map(fieldId => `session ${number}, version ${version}: ${fieldId}`))
        found.gone.push(...(await goneWithoutATrace(session, version)).map(what => `session ${number}, version ${version}: ${what}`))
      }
    }
  }, 60_000)

  it('take fewer rows', () => {
    expect(found.versions).toBeGreaterThan(SESSIONS)
    expect(found.rows).toBeLessThan(found.edits)
  })

  it('leave the same history', () => {
    expect(found.differences).toEqual([])
  })

  it('have a row for every run, with everyone who wrote it', () => {
    expect(found.against).toEqual([])
    if (shape.together) expect(found.shared).toBeGreaterThan(SESSIONS / 2)
  })

  it('keep all but fifty characters of every text that several people wrote in one row', () => {
    expect(found.gone).toEqual([])
    if (shape.together) expect(found.cut).toBeGreaterThan(SESSIONS / 6)
  })

  it('keep what was in every field that was emptied', () => {
    expect(found.emptied).toBeGreaterThan(SESSIONS)
    expect(found.lost).toEqual([])
  })
})
