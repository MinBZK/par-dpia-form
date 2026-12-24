import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { parseFieldUrn } from '../../src/utils/fieldId.js'
import { getJwks } from '../helpers/testContext.js'
import { historyOf, play, rowsOf, type PlayedSave } from '../helpers/editStores.js'
import { truncateAll } from '../helpers/testDb.js'

const URN = 'urn:nl:dpia:3.0'
const [SAM, NOOR] = [0, 1]

const answer = (value: unknown) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })
const state = (answers: Record<string, unknown>, completedTasks: string[] = [], urn = URN) => ({ metadata: { urn, completedTasks }, answers })
const by = (author: number, answers: Record<string, unknown>, completedTasks?: string[], urn?: string): PlayedSave =>
  ({ by: author, state: state(answers, completedTasks, urn) })

const short = (value: any) => (value && typeof value === 'object' && 'value' in value ? value.value : value)

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
})

afterAll(async () => {
  await getJwks().close()
})

// Plays the saves into version 2 and gives its rows as [field, who, old, new],
// after checking that a row for every edit leaves the same history.
async function rowsAfter(start: Record<string, unknown>, saves: PlayedSave[], startTasks?: string[]) {
  const { played: [session], authors } = await play([{ start: state(start, startTasks), saves }])
  const { runs, everyEdit, stored } = await historyOf(session, 2)
  expect({ ...runs, rows: 0 }).toEqual({ ...everyEdit, rows: 0 })
  expect(runs.hash).toBe(stored)
  const rows = await rowsOf(session.runs, 2)
  return rows.map(row => [
    parseFieldUrn(row.fieldId)!.key,
    authors.findIndex(({ id }) => id === row.editedBy),
    short(row.oldValue),
    short(row.newValue),
  ])
}

describe('writeEdits', () => {
  it('writes the saves of one person in one field as one row, from the first old value to the last new one', async () => {
    expect(await rowsAfter({ '0.1': answer('x') }, [
      by(SAM, { '0.1': answer('a') }),
      by(SAM, { '0.1': answer('ab') }),
      by(SAM, { '0.1': answer('abc') }),
    ])).toEqual([['0.1', SAM, 'x', 'abc']])
  })

  it('keeps the time the run began', async () => {
    const { played: [session] } = await play([{ start: state({}), saves: ['a', 'ab', 'abc'].map(value => by(SAM, { '0.1': answer(value) })) }])

    const [run] = await rowsOf(session.runs, 2)
    const everyEdit = await rowsOf(session.everyEdit, 2)
    expect(everyEdit).toHaveLength(3)
    expect(run.editedAt).toEqual(everyEdit[0].editedAt)
  })

  it('goes on with a run while someone else works in another field', async () => {
    expect(await rowsAfter({}, [
      by(SAM, { '0.1': answer('a') }),
      by(NOOR, { '0.1': answer('a'), '0.2': answer('n') }),
      by(SAM, { '0.1': answer('ab'), '0.2': answer('n') }),
      by(NOOR, { '0.1': answer('ab'), '0.2': answer('no') }),
    ])).toEqual([['0.1', SAM, null, 'ab'], ['0.2', NOOR, null, 'no']])
  })

  it('starts a new row after someone else changed the field', async () => {
    expect(await rowsAfter({}, [
      by(SAM, { '0.1': answer('a') }),
      by(NOOR, { '0.1': answer('n') }),
      by(NOOR, { '0.1': answer('no') }),
      by(SAM, { '0.1': answer('nob') }),
      by(SAM, { '0.1': answer('nobo') }),
    ])).toEqual([['0.1', SAM, null, 'a'], ['0.1', NOOR, 'a', 'no'], ['0.1', SAM, 'no', 'nobo']])
  })

  it('keeps the row of what was typed and undone', async () => {
    expect(await rowsAfter({ '0.1': answer('x') }, [
      by(SAM, { '0.1': answer('x!') }),
      by(SAM, { '0.1': answer('x') }),
    ])).toEqual([['0.1', SAM, 'x', 'x']])
  })

  describe('and an edit that empties an answer', () => {
    it.each<[string, Record<string, unknown>, unknown]>([
      ['taken away', {}, null],
      ['cleared', { '0.1': answer('') }, ''],
      ['left without a choice', { '0.1': answer([]) }, []],
      ['set to nothing', { '0.1': answer(null) }, null],
    ])('keeps what was in it when it is %s', async (_how, emptied, left) => {
      expect(await rowsAfter({}, [
        by(SAM, { '0.1': answer('a') }),
        by(SAM, { '0.1': answer('abc') }),
        by(SAM, emptied),
      ])).toEqual([['0.1', SAM, null, 'abc'], ['0.1', SAM, 'abc', left]])
    })

    it('goes on from there, and keeps every text that is emptied after it', async () => {
      expect(await rowsAfter({ '0.1': answer('x') }, [
        by(SAM, { '0.1': answer('') }),
        by(SAM, { '0.1': answer('y') }),
        by(SAM, { '0.1': answer('yz') }),
        by(SAM, {}),
        by(SAM, { '0.1': answer('q') }),
      ])).toEqual([['0.1', SAM, 'x', 'yz'], ['0.1', SAM, 'yz', 'q']])
    })

    it('leaves the runs in other fields as they are', async () => {
      expect(await rowsAfter({}, [
        by(SAM, { '0.1': answer('a'), '0.2': answer('b') }),
        by(SAM, { '0.2': answer('bc') }),
        by(SAM, { '0.2': answer('bcd') }),
      ])).toEqual([['0.1', SAM, null, 'a'], ['0.2', SAM, null, 'bcd'], ['0.1', SAM, 'a', null]])
    })
  })

  it('writes a section that is completed, reopened and completed as one row', async () => {
    expect(await rowsAfter({}, [by(SAM, {}, ['1']), by(SAM, {}, []), by(SAM, {}, ['1'])]))
      .toEqual([['completed.1', SAM, false, true]])
    await truncateAll(process.env.DATABASE_SERVER_FULL!)
    expect(await rowsAfter({}, [by(SAM, {}, []), by(SAM, {}, ['1'])], ['1']))
      .toEqual([['completed.1', SAM, true, true]])
  })

  it('writes nothing for a save without edits', async () => {
    expect(await rowsAfter({ '0.1': answer('x') }, [by(SAM, { '0.1': answer('x') })])).toEqual([])
  })

  describe('and the first row of a group, which no edit adds', () => {
    it('goes on when an answer fills the row again, from what was in it', async () => {
      expect(await rowsAfter({}, [
        by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('a') }] }),
        by(SAM, {}),
        by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('b') }] }),
      ])).toEqual([['2.1.1[0]', SAM, null, 'a'], ['2.1.1[0]', SAM, 'a', 'b']])
    })

    it('goes on when the answer moves between a loose key and its row', async () => {
      expect(await rowsAfter({ '2.1.1[0]': answer('x') }, [
        by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('a') }] }),
        by(SAM, { '2.1.1[0]': answer('ab') }),
        by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('abc') }] }),
      ])).toEqual([['2.1.1[0]', SAM, 'x', 'abc']])
    })

    it('goes on when a question becomes a group and a question again', async () => {
      const rows = await rowsAfter({ '2.1': answer('x') }, [
        by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('a') }] }),
        by(NOOR, { '2.1': answer('y') }),
        by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('b') }] }),
        by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('bc') }] }),
      ])
      expect(rows.filter(([field]) => field === '2.1.1[0]')).toEqual([
        ['2.1.1[0]', SAM, null, 'a'], ['2.1.1[0]', NOOR, 'a', null], ['2.1.1[0]', SAM, null, 'bc'],
      ])
    })
  })

  describe('and a save that adds, removes or moves a row', () => {
    const row = (index: number, value?: string, parent?: number) =>
      ({ _index: index, ...(value !== undefined && { '2.1.1': answer(value) }), ...(parent !== undefined && { '2': parent }) })

    it('ends every run, also of someone else and in another group', async () => {
      expect(await rowsAfter({ '6.1': [{ _index: 0 }] }, [
        by(SAM, { '0.1': answer('a'), '6.1': [{ _index: 0 }] }, ['1']),
        by(NOOR, { '0.1': answer('a'), '6.1': [{ _index: 0 }, { _index: 1 }] }, ['1']),
        by(SAM, { '0.1': answer('ab'), '6.1': [{ _index: 0 }, { _index: 1 }] }),
        by(SAM, { '0.1': answer('abc'), '6.1': [{ _index: 0 }, { _index: 1 }] }),
      ])).toEqual([
        ['0.1', SAM, null, 'a'], ['completed.1', SAM, false, true],
        ['6.1[1]', NOOR, null, null],
        ['0.1', SAM, 'a', 'abc'], ['completed.1', SAM, true, false],
      ])
    })

    it('keeps an answer apart from the row that held it and went', async () => {
      const rows = await rowsAfter({ '2.1': [row(0), row(1, 'x')] }, [
        by(SAM, { '2.1': [row(0), row(1, 'a')] }),
        by(SAM, { '2.1': [row(0)] }),
        by(SAM, { '2.1': [row(0), row(1, 'b')] }),
        by(SAM, { '2.1': [row(0), row(1, 'c')] }),
        by(SAM, { '2.1': [row(0), row(1, 'cd')] }),
      ])
      expect(rows.filter(([field]) => field === '2.1.1[1]')).toEqual([['2.1.1[1]', SAM, 'x', 'a'], ['2.1.1[1]', SAM, 'b', 'cd']])
    })

    it('ends every run when a row gets another parent row', async () => {
      expect(await rowsAfter({ '2.1': [row(0, 'x', 0)] }, [
        by(SAM, { '2.1': [row(0, 'a', 0)] }),
        by(SAM, { '2.1': [row(0, 'a', 1)] }),
        by(SAM, { '2.1': [row(0, 'ab', 1)] }),
      ])).toEqual([['2.1.1[0]', SAM, 'x', 'a'], ['2.1[0]', SAM, { 2: 0 }, { 2: 1 }], ['2.1.1[0]', SAM, 'a', 'ab']])
    })

    // The answer stays when its row goes, under a loose key. The edit of the
    // row takes the answer along, so the edit that gives it back is of its own.
    it('writes a row for every answer that changes in the same save', async () => {
      const rows = await rowsAfter({ '2.1': [row(0), row(1, 'x')] }, [
        by(SAM, { '2.1': [row(0), row(1, 'a')] }),
        by(SAM, { '2.1': [row(0)], '2.1.1[1]': answer('a') }),
      ])
      expect(rows.filter(([field]) => field === '2.1.1[1]')).toEqual([['2.1.1[1]', SAM, 'x', 'a'], ['2.1.1[1]', SAM, 'a', 'a']])
    })

    // In the save that brings the row, the answer got its value twice: with
    // the row and on its own.
    it('starts a new row for the answer that follows on it', async () => {
      const rows = await rowsAfter({ '2.1': [row(0)], '2.1.1[1]': answer('x') }, [
        by(SAM, { '2.1': [row(0), row(1, 'a')] }),
        by(SAM, { '2.1': [row(0), row(1, 'ab')] }),
        by(SAM, { '2.1': [row(0), row(1, 'abc')] }),
      ])
      expect(rows.filter(([field]) => field === '2.1.1[1]')).toEqual([['2.1.1[1]', SAM, 'x', 'a'], ['2.1.1[1]', SAM, 'a', 'abc']])
    })
  })

  // Two tabs can hold two versions of the form. A field has another id in each.
  it('starts a new row after a save from another version of the form', async () => {
    const { played: [session] } = await play([{ start: state({}), saves: [
      by(SAM, { '0.1': answer('a') }),
      by(NOOR, { '0.1': answer('b') }, [], 'urn:nl:dpia:3.1'),
      by(SAM, { '0.1': answer('c') }),
      by(SAM, { '0.1': answer('cd') }),
    ] }])

    const { runs, everyEdit, stored } = await historyOf(session, 2)
    expect(runs.rows).toBe(3)
    expect(runs.hash).toBe(stored)
    expect({ ...runs, rows: 0 }).toEqual({ ...everyEdit, rows: 0 })
  })

  // A state from before an index had one spelling holds one answer twice.
  it('writes two edits of one field in one save apart, and starts a new row after them', async () => {
    const before = (value: string) => state({ '2.1.1[1]': answer(value), '2.1.1[01]': answer('y') })
    const after = (value: string) => state({ '2.1.1[1]': answer(value) })
    const { played: [session] } = await play([{ start: before('x'), saves: [
      { by: SAM, state: before('a') },
      { by: SAM, state: after('b') },
      { by: SAM, state: after('c') },
      { by: SAM, state: after('cd') },
    ] }])

    const { runs, everyEdit } = await historyOf(session, 2)
    expect({ ...runs, rows: 0 }).toEqual({ ...everyEdit, rows: 0 })
    const changes = (await rowsOf(session.runs, 2)).map(({ oldValue, newValue }) => [short(oldValue), short(newValue)])
    expect(changes.sort()).toEqual([['a', 'b'], ['b', 'cd'], ['x', 'a'], ['y', null]])
  })

  // The release before this one named an answer that moved from a loose key to
  // its row twice in one save: where it went and where it came.
  it('starts a new row after a save that an earlier release wrote in two rows', async () => {
    const fieldId = `${URN}?=task_id=2.1.1&task_index=0`
    const rows = await rowsAfter({ '2.1.1[0]': answer('x') }, [
      { ...by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('a') }] }), asBefore: [
        { fieldId, oldValue: null, newValue: answer('a') },
        { fieldId, oldValue: answer('x'), newValue: null },
      ] },
      by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('b') }] }),
      by(SAM, { '2.1': [{ _index: 0, '2.1.1': answer('bc') }] }),
    ])
    expect(rows.slice(0, 2)).toEqual(expect.arrayContaining([['2.1.1[0]', SAM, null, 'a'], ['2.1.1[0]', SAM, 'x', null]]))
    expect(rows.slice(2)).toEqual([['2.1.1[0]', SAM, 'a', 'bc']])
  })

  it('goes on with the last row of a pod that writes a row for every edit', async () => {
    const fieldId = `${URN}?=task_id=0.1`
    expect(await rowsAfter({}, [
      by(SAM, { '0.1': answer('a') }),
      { ...by(SAM, { '0.1': answer('ab') }), asBefore: [{ fieldId, oldValue: answer('a'), newValue: answer('ab') }] },
      by(SAM, { '0.1': answer('abc') }),
      by(SAM, { '0.1': answer('abcd') }),
    ])).toEqual([['0.1', SAM, null, 'a'], ['0.1', SAM, 'a', 'abcd']])
  })
})
