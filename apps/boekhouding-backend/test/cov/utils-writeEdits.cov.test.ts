import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { parseFieldUrn } from '../../src/utils/fieldId.js'
import { getJwks } from '../helpers/testContext.js'
import { historyOf, play, rowsOf, type PlayedSave } from '../helpers/editStores.js'
import { truncateAll } from '../helpers/testDb.js'

const URN = 'urn:nl:dpia:3.0'
const [SAM, NOOR, DAAN] = [0, 1, 2]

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
// with a list of who when several people wrote the row, after checking that a
// row for every edit leaves the same history.
async function rowsAfter(start: Record<string, unknown>, saves: PlayedSave[], startTasks?: string[]) {
  const { played: [session], authors } = await play([{ start: state(start, startTasks), saves }])
  const { runs, everyEdit, stored } = await historyOf(session, 2)
  expect({ ...runs, rows: 0 }).toEqual({ ...everyEdit, rows: 0 })
  expect(runs.hash).toBe(stored)
  const rows = await rowsOf(session.runs, 2)
  return rows.map((row) => {
    expect(row.authors[0]).toBe(row.editedBy)
    const who = row.authors.map(author => authors.findIndex(({ id }) => id === author))
    return [parseFieldUrn(row.fieldId)!.key, who.length > 1 ? who : who[0], short(row.oldValue), short(row.newValue)]
  })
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
      ['replaced by white space', { '0.1': answer(' \n\t') }, ' \n\t'],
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

    it('goes on when there was nothing to empty', async () => {
      expect(await rowsAfter({}, ['', ' ', '\n', 'a'].map(value => by(SAM, { '0.1': answer(value) })))).toEqual([['0.1', SAM, null, 'a']])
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

  describe('and people who type together', () => {
    // 2.3 is an open question.
    const typed = (author: number, value: string, after = 0): PlayedSave => ({ ...by(author, { '2.3': answer(value) }), after })

    it('writes what they change within a minute as one row that names them in the order they came', async () => {
      expect(await rowsAfter({ '2.3': answer('x') }, [
        typed(NOOR, 'a'), typed(SAM, 'ab', 1), typed(DAAN, 'abc', 50), typed(SAM, 'abcd', 1), typed(NOOR, 'abcde', 50),
      ])).toEqual([['2.3', [NOOR, SAM, DAAN], 'x', 'abcde']])
    })

    it('writes a row for each when they take turns with more than a minute in between', async () => {
      expect(await rowsAfter({}, [typed(SAM, 'a'), typed(NOOR, 'ab', 61), typed(NOOR, 'abc', 1), typed(SAM, 'abcd', 300)]))
        .toEqual([['2.3', SAM, null, 'a'], ['2.3', NOOR, 'a', 'abc'], ['2.3', SAM, 'abc', 'abcd']])
    })

    it('counts the minute from the last change and not from the start', async () => {
      expect(await rowsAfter({}, [typed(SAM, 'a'), typed(SAM, 'ab', 50), typed(SAM, 'abc', 300), typed(NOOR, 'abcd', 50), typed(SAM, 'abcde', 50)]))
        .toEqual([['2.3', [SAM, NOOR], null, 'abcde']])
    })

    it.each([['who began', SAM], ['who changed it last', NOOR]])('starts a new row for %s after a minute without a change', async (_who, author) => {
      expect(await rowsAfter({}, [typed(SAM, 'a'), typed(NOOR, 'ab', 1), typed(author, 'abc', 61), typed(author, 'abcd', 300)]))
        .toEqual([['2.3', [SAM, NOOR], null, 'ab'], ['2.3', author, 'ab', 'abcd']])
    })

    it('goes on while one of them also works elsewhere', async () => {
      expect(await rowsAfter({}, [
        by(SAM, { '2.3': answer('a') }),
        by(NOOR, { '2.3': answer('ab'), '0.1': answer('n'), '3.2': answer('n') }),
        by(SAM, { '2.3': answer('abc'), '0.1': answer('no'), '3.2': answer('no') }),
      ])).toEqual([
        ['2.3', [SAM, NOOR], null, 'abc'],
        ['0.1', NOOR, null, 'n'], ['3.2', [NOOR, SAM], null, 'no'],
        ['0.1', SAM, 'n', 'no'],
      ])
    })

    it('writes a row for each in any other answer', async () => {
      const row = (text: string, name: string) => [{ _index: 1, '10.1.1.5': answer(text), '10.1.1.1': answer(name) }]
      expect(await rowsAfter({ '10.1.1': row('x', 'x') }, [
        by(SAM, { '10.1.1': row('a', 'a') }, ['1']),
        by(NOOR, { '10.1.1': row('ab', 'ab') }, []),
      ])).toEqual([
        ['10.1.1.1[1]', SAM, 'x', 'a'], ['10.1.1.5[1]', [SAM, NOOR], 'x', 'ab'], ['completed.1', SAM, false, true],
        ['10.1.1.1[1]', NOOR, 'a', 'ab'], ['completed.1', NOOR, true, false],
      ])
    })

    // The API takes no key with an &, which ends a task id in a field id.
    it('writes a row for each in an answer that no questionnaire has', async () => {
      const both = (value: string) => ({ '99.9': answer(value), '2.3&x': answer(value) })
      const { played: [session], authors } = await play([{ start: state({}), saves: [by(SAM, both('a')), by(NOOR, both('ab'))] }])
      expect((await rowsOf(session.runs, 2)).map(row => row.authors)).toEqual([SAM, SAM, NOOR, NOOR].map(author => [authors[author].id]))
    })

    it('ends when a row is added, whoever adds it', async () => {
      expect(await rowsAfter({ '6.1': [{ _index: 0 }] }, [
        by(SAM, { '2.3': answer('a'), '6.1': [{ _index: 0 }] }),
        by(NOOR, { '2.3': answer('ab'), '6.1': [{ _index: 0 }] }),
        by(DAAN, { '2.3': answer('ab'), '6.1': [{ _index: 0 }, { _index: 1 }] }),
        by(SAM, { '2.3': answer('abc'), '6.1': [{ _index: 0 }, { _index: 1 }] }),
        by(NOOR, { '2.3': answer('abcd'), '6.1': [{ _index: 0 }, { _index: 1 }] }),
      ])).toEqual([['2.3', [SAM, NOOR], null, 'ab'], ['6.1[1]', DAAN, null, null], ['2.3', [SAM, NOOR], 'ab', 'abcd']])
    })

    it('leaves the edit that empties the answer to who did it, also after that person typed on', async () => {
      expect(await rowsAfter({}, [
        typed(SAM, 'a'), typed(NOOR, 'ab'), typed(NOOR, ''), typed(SAM, 's'), typed(NOOR, 'sn'),
        typed(NOOR, ''), typed(NOOR, 'n'), typed(NOOR, 'no'), typed(SAM, 'nos'), typed(NOOR, 'nosn'),
      ])).toEqual([
        ['2.3', [SAM, NOOR], null, 'ab'],
        ['2.3', NOOR, 'ab', ''], ['2.3', [SAM, NOOR], '', 'sn'],
        ['2.3', NOOR, 'sn', 'no'], ['2.3', [SAM, NOOR], 'no', 'nosn'],
      ])
    })

    describe('and remove text', () => {
      const OF_SAM = 'De gemeente verwerkt de gegevens van inwoners om een uitkering te kunnen betalen. De functionaris is akkoord.'
      const OF_NOOR = 'Wij bewaren niets langer dan zeven jaar, tenzij een wet iets anders voorschrijft.'

      it('starts a row of who replaces it in one save, which someone else can go on in', async () => {
        expect(await rowsAfter({}, [typed(SAM, OF_SAM), typed(NOOR, OF_NOOR, 1), typed(SAM, `${OF_NOOR} Ja.`, 1)]))
          .toEqual([['2.3', SAM, null, OF_SAM], ['2.3', [NOOR, SAM], OF_SAM, `${OF_NOOR} Ja.`]])
      })

      // Noor adds one character. Each save after that takes five away.
      it.each([
        ['the one who came in', () => NOOR],
        ['the one who began', () => SAM],
        ['both in turn', (save: number) => (save % 2 ? SAM : NOOR)],
      ])('starts a row when %s removes it in small steps', async (_who, author) => {
        const text = (OF_SAM + OF_NOOR).slice(0, 180)
        const steps = Array.from({ length: 12 }, (_, save) => typed(author(save), text.slice(0, 180 - 5 * save), 1))
        const [eleventh, twelfth] = [author(10), author(11)]
        expect(await rowsAfter({}, [typed(SAM, text), typed(NOOR, `${text}!`, 1), ...steps])).toEqual([
          ['2.3', [SAM, NOOR], null, text.slice(0, 135)],
          ['2.3', eleventh === twelfth ? eleventh : [eleventh, twelfth], text.slice(0, 135), text.slice(0, 125)],
        ])
      })

      it.each([[50, 1], [51, 2]])('takes %i characters that go for %i rows, those of the first change of a colleague included', async (gone, rows) => {
        const text = OF_SAM.slice(0, 100)
        const [joined, left] = [text.slice(0, 80), text.slice(0, 100 - gone)]
        expect(await rowsAfter({}, [typed(SAM, text), typed(NOOR, joined, 1), typed(NOOR, joined + OF_NOOR, 1), typed(SAM, left + OF_NOOR, 1)])).toEqual(rows === 1
          ? [['2.3', [SAM, NOOR], null, left + OF_NOOR]]
          : [['2.3', [SAM, NOOR], null, joined + OF_NOOR], ['2.3', SAM, joined + OF_NOOR, left + OF_NOOR]])
      })

      it.each([
        ['Nee', 'Ja'],
        ['Nee, dat mag niet van de FG.', 'Ja.'],
        ['abcdef', 'ab'],
      ])('starts a row when more than half of a short answer goes, from %j to %j', async (before, after) => {
        expect(await rowsAfter({}, [typed(SAM, before), typed(NOOR, after, 1)]))
          .toEqual([['2.3', SAM, null, before], ['2.3', NOOR, before, after]])
      })

      it('goes on when no more than half of a short answer goes', async () => {
        expect(await rowsAfter({}, [typed(SAM, 'abcdef'), typed(NOOR, 'abc', 1)])).toEqual([['2.3', [SAM, NOOR], null, 'abc']])
      })

      it.each([['nothing', null], ['no text', ''], ['white space', ' \n ']])('goes on in an answer that held %s', async (_what, value) => {
        expect(await rowsAfter({}, [by(SAM, { '2.3': answer(value) }), typed(NOOR, 'n', 1), typed(SAM, 'ns', 1)]))
          .toEqual([['2.3', [SAM, NOOR], null, 'ns']])
      })

      it('does not count what one of them removed before the other came in', async () => {
        expect(await rowsAfter({}, [typed(SAM, OF_SAM), typed(SAM, 'De', 1), typed(NOOR, 'De gemeente', 1), typed(SAM, 'De gem', 1)]))
          .toEqual([['2.3', [SAM, NOOR], null, 'De gem']])
      })

      it('counts again from the start in the next row', async () => {
        const [a, b, c] = ['a', 'b', 'c'].map(letter => letter.repeat(40))
        expect(await rowsAfter({}, [
          typed(SAM, a + b + c + OF_SAM), typed(NOOR, b + c + OF_SAM, 1), typed(SAM, c + OF_SAM, 1), typed(NOOR, OF_SAM, 1), typed(SAM, `${OF_SAM}!`, 1),
        ])).toEqual([['2.3', [SAM, NOOR], null, b + c + OF_SAM], ['2.3', [SAM, NOOR], b + c + OF_SAM, `${OF_SAM}!`]])
      })

      it('keeps a text that someone puts in another order in small pieces before it is replaced', async () => {
        const shuffled = (text: string, from: number) => text.slice(0, from) + text.slice(from).match(/.{1,12}/g)!.reverse().join('')
        const saves = [6, 3, 9, 1].reduce((made, from) => [...made, shuffled(made.at(-1) ?? OF_SAM, from)], [] as string[])
        expect(await rowsAfter({}, [typed(SAM, OF_SAM), ...saves.map(text => typed(NOOR, text, 1)), typed(NOOR, 'Akkoord.', 1)]))
          .toEqual([['2.3', SAM, null, OF_SAM], ['2.3', NOOR, OF_SAM, 'Akkoord.']])
      })

      it('keeps one row while both type on and correct their typing errors', async () => {
        const words = [...OF_SAM.split(' '), ...OF_NOOR.split(' ')]
        const saves: PlayedSave[] = []
        let text = ''
        for (const [number, word] of words.entries()) {
          const author = number % 2 ? NOOR : SAM
          saves.push(typed(author, `${text}${word}x`, 1), typed(author, `${text}${word} `, 1))
          text += `${word} `
        }
        expect(words).toHaveLength(30)
        expect(await rowsAfter({}, saves)).toEqual([['2.3', [SAM, NOOR], null, text]])
      })

      it('does not count the text between two changes in one save', async () => {
        const saves = Array.from({ length: 20 }, (_, save) => typed(save % 2 ? SAM : NOOR, `${save}${OF_SAM}${OF_NOOR}${save}`, 1))
        expect(await rowsAfter({}, [typed(SAM, OF_SAM + OF_NOOR), ...saves])).toEqual([['2.3', [SAM, NOOR], null, `19${OF_SAM}${OF_NOOR}19`]])
      })

      it('counts that text too in a save with more than people type', async () => {
        const both = (author: number, long: string, value: string) => by(author, { '2.3': answer(long), '3.2': answer(value) })
        const long = OF_SAM.repeat(500)
        const saves = [both(SAM, long, OF_SAM), both(NOOR, `${long}!`, `#${OF_SAM.slice(1)}#`)]
        expect((await rowsAfter({}, saves)).map(([field, who]) => [field, who])).toEqual([['2.3', [SAM, NOOR]], ['3.2', SAM], ['3.2', NOOR]])
      })

      it('counts in an answer that is no text', async () => {
        const list = OF_SAM.split(' ')
        const listed = (author: number, value: unknown): PlayedSave => by(author, { '2.3': answer(value) })
        expect(await rowsAfter({}, [listed(SAM, list), listed(NOOR, { text: 'a' }), listed(SAM, { text: 'ab' })]))
          .toEqual([['2.3', SAM, null, list], ['2.3', [NOOR, SAM], list, { text: 'ab' }]])
      })
    })

    it('leaves the row of a pod of an earlier release to who wrote it', async () => {
      const fieldId = `${URN}?=task_id=2.3`
      expect(await rowsAfter({}, [
        { ...typed(SAM, 'a'), asBefore: [{ fieldId, oldValue: null, newValue: answer('a') }] },
        typed(SAM, 'ab'), typed(NOOR, 'abc'), typed(SAM, 'abcd'),
      ])).toEqual([['2.3', SAM, null, 'ab'], ['2.3', [NOOR, SAM], 'ab', 'abcd']])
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
