import { describe, it, expect } from 'vitest'
import { answersById } from '../src/utils/answersById.js'
import { diffStates } from '../src/utils/diffStates.js'
import { parseInstanceId, buildFieldUrn } from '../src/utils/fieldId.js'
import { replaySave } from '../src/utils/rebuildState.js'

const USER = '00000000-0000-0000-0000-000000000002'
const URN = 'urn:nl:dpia:3.0'

// Helpers for realistic test answers
const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

function state(overrides: { urn?: string; completedTasks?: string[]; answers?: Record<string, unknown> }) {
  return {
    metadata: {
      createdAt: '2026-01-01T00:00:00Z',
      urn: overrides.urn ?? URN,
      ...(overrides.completedTasks && { completedTasks: overrides.completedTasks }),
    },
    answers: overrides.answers ?? {},
  }
}

describe('parseInstanceId', () => {
  it('parses a plain task id', () => {
    expect(parseInstanceId('2.1.3')).toEqual({ taskId: '2.1.3' })
  })

  it('parses a task id with index', () => {
    expect(parseInstanceId('2.1.3[0]')).toEqual({ taskId: '2.1.3', index: 0 })
  })

  it('parses a task id with higher index', () => {
    expect(parseInstanceId('2.1.3[12]')).toEqual({ taskId: '2.1.3', index: 12 })
  })
})

describe('buildFieldUrn', () => {
  it('builds URN without index', () => {
    expect(buildFieldUrn(URN, '0.1')).toBe('urn:nl:dpia:3.0?=task_id=0.1')
  })

  it('builds URN with index', () => {
    expect(buildFieldUrn(URN, '2.1.1[0]')).toBe('urn:nl:dpia:3.0?=task_id=2.1.1&task_index=0')
  })
})

describe('diffStates', () => {
  it('returns empty array for identical states', () => {
    const s = state({ answers: { '0.1': answer('Inleiding') } })
    expect(diffStates(s, s, USER)).toEqual([])
  })

  it('detects answer changes', () => {
    const old = state({ answers: { '0.1': answer('Oud') } })
    const cur = state({ answers: { '0.1': answer('Nieuw') } })
    const edits = diffStates(old, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({
      editType: 'answer_change',
      fieldId: `${URN}?=task_id=0.1`,
      oldValue: answer('Oud'),
      newValue: answer('Nieuw'),
    })
  })

  it('detects new answers', () => {
    const old = state({ answers: {} })
    const cur = state({ answers: { '1.1': answer('Voorstel') } })
    const edits = diffStates(old, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({ editType: 'answer_change', oldValue: null, newValue: answer('Voorstel') })
  })

  it('detects removed answers', () => {
    const old = state({ answers: { '1.1': answer('Voorstel') } })
    const cur = state({ answers: {} })
    const edits = diffStates(old, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({ editType: 'answer_change', oldValue: answer('Voorstel'), newValue: null })
  })

  it('detects section complete via metadata.completedTasks', () => {
    const old = state({ answers: {} })
    const cur = state({ completedTasks: ['1'], answers: {} })
    const edits = diffStates(old, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({
      editType: 'section_complete',
      fieldId: `${URN}?=task_id=completed.1`,
      oldValue: false,
      newValue: true,
    })
  })

  it('detects section uncomplete', () => {
    const old = state({ completedTasks: ['1'], answers: {} })
    const cur = state({ answers: {} })
    const edits = diffStates(old, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({ editType: 'section_complete', oldValue: true, newValue: false })
  })

  it('handles empty old state gracefully', () => {
    const cur = state({ answers: { '0.1': answer('Inleiding') } })
    const edits = diffStates({}, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0].editType).toBe('answer_change')
  })

  it('detects ImageValue answer change', () => {
    const imgOld = { value: { data: 'data:image/png;base64,abc', title: 'Diagram' }, lastEditedAt: '2026-01-01T00:00:00Z' }
    const imgNew = { value: { data: 'data:image/png;base64,xyz', title: 'Updated diagram' }, lastEditedAt: '2026-01-02T00:00:00Z' }
    const old = state({ answers: { '0.1': imgOld } })
    const cur = state({ answers: { '0.1': imgNew } })
    const edits = diffStates(old, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({
      editType: 'answer_change',
      fieldId: `${URN}?=task_id=0.1`,
      oldValue: imgOld,
      newValue: imgNew,
    })
  })

  it('detects change from string to ImageValue (legacy migration)', () => {
    const old = state({ answers: { '0.1': answer('https://example.com/old.png') } })
    const imgNew = { value: { data: 'data:image/png;base64,abc', title: 'Diagram' }, lastEditedAt: '2026-01-02T00:00:00Z' }
    const cur = state({ answers: { '0.1': imgNew } })
    const edits = diffStates(old, cur, USER)
    expect(edits).toHaveLength(1)
    expect(edits[0]).toMatchObject({
      editType: 'answer_change',
      fieldId: `${URN}?=task_id=0.1`,
      oldValue: answer('https://example.com/old.png'),
      newValue: imgNew,
    })
  })

  describe('grouped arrays', () => {
    const grouped = (elements: Array<{ _index: number; [k: string]: unknown }>) => elements

    it('diffs grouped arrays by matching _index', () => {
      const old = state({
        answers: {
          '2.1': grouped([
            { _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') },
            { _index: 1, '2.1.1': answer('Telefoon'), '2.1.2': answer('Klanten') },
          ]),
        },
      })
      const cur = state({
        answers: {
          '2.1': grouped([
            { _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') },
            { _index: 1, '2.1.1': answer('Mobiel'), '2.1.2': answer('Klanten') },
          ]),
        },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits).toHaveLength(1)
      expect(edits[0]).toMatchObject({
        editType: 'answer_change',
        fieldId: `${URN}?=task_id=2.1.1&task_index=1`,
        oldValue: answer('Telefoon'),
        newValue: answer('Mobiel'),
      })
    })

    it('detects new grouped element (added instance) with bundled values', () => {
      const old = state({
        answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]) },
      })
      const cur = state({
        answers: {
          '2.1': grouped([
            { _index: 0, '2.1.1': answer('E-mailadres') },
            { _index: 1, '2.1.1': answer('Telefoon') },
          ]),
        },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits).toHaveLength(1)
      expect(edits[0]).toMatchObject({
        fieldId: `${URN}?=task_id=2.1&task_index=1`,
        editType: 'instance_added',
        oldValue: null,
        newValue: { '2.1.1': answer('Telefoon') },
      })
    })

    it('detects removed grouped element (deleted instance) with bundled values', () => {
      const old = state({
        answers: {
          '2.1': grouped([
            { _index: 0, '2.1.1': answer('E-mailadres') },
            { _index: 1, '2.1.1': answer('Telefoon') },
          ]),
        },
      })
      const cur = state({
        answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]) },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits).toHaveLength(1)
      expect(edits[0]).toMatchObject({
        fieldId: `${URN}?=task_id=2.1&task_index=1`,
        editType: 'instance_removed',
        oldValue: { '2.1.1': answer('Telefoon') },
        newValue: null,
      })
    })

    it('records the first answer in the first row as a change of that answer', () => {
      const old = state({ answers: {} })
      const cur = state({
        answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]) },
      })
      // The row itself is the implicit default: it is not added, its answer is.
      expect(diffStates(old, cur, USER)).toEqual([{
        fieldId: `${URN}?=task_id=2.1.1&task_index=0`,
        editType: 'answer_change',
        editedBy: USER,
        oldValue: null,
        newValue: answer('E-mailadres'),
      }])
    })

    it('records every answer of a first row, next to the rows that were added', () => {
      const old = state({ answers: {} })
      const cur = state({
        answers: {
          '2.1': grouped([
            { _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') },
            { _index: 1, '2.1.1': answer('Telefoon') },
          ]),
        },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits.map(e => [e.editType, e.fieldId]).sort()).toEqual([
        ['answer_change', `${URN}?=task_id=2.1.1&task_index=0`],
        ['answer_change', `${URN}?=task_id=2.1.2&task_index=0`],
        ['instance_added', `${URN}?=task_id=2.1&task_index=1`],
      ])
    })

    it('does not record an empty first row that comes or goes on its own', () => {
      const without = state({ answers: {} })
      const withRow = state({ answers: { '19.1': grouped([{ _index: 0 }]) } })
      expect(diffStates(without, withRow, USER)).toEqual([])
      expect(diffStates(withRow, without, USER)).toEqual([])
    })

    it('records the answers of the only row when the group is gone', () => {
      const old = state({
        answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]) },
      })
      const cur = state({ answers: {} })
      expect(diffStates(old, cur, USER)).toEqual([{
        fieldId: `${URN}?=task_id=2.1.1&task_index=0`,
        editType: 'answer_change',
        editedBy: USER,
        oldValue: answer('E-mailadres'),
        newValue: null,
      }])
    })

    it('removes the other rows as rows when the whole group is gone', () => {
      const old = state({
        answers: {
          '2.1': grouped([
            { _index: 0, '2.1.1': answer('E-mailadres') },
            { _index: 1, '2.1.1': answer('Telefoon') },
          ]),
        },
      })
      const cur = state({ answers: {} })
      const edits = diffStates(old, cur, USER)
      expect(edits.map(e => [e.editType, e.fieldId]).sort()).toEqual([
        ['answer_change', `${URN}?=task_id=2.1.1&task_index=0`],
        ['instance_removed', `${URN}?=task_id=2.1&task_index=1`],
      ])
    })

    it('detects added empty instance (no child fields)', () => {
      const old = state({
        answers: { '19.1': grouped([{ _index: 0 }]) },
      })
      const cur = state({
        answers: { '19.1': grouped([{ _index: 0 }, { _index: 1 }]) },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits).toHaveLength(1)
      expect(edits[0]).toMatchObject({
        fieldId: `${URN}?=task_id=19.1&task_index=1`,
        editType: 'instance_added',
      })
    })

    it('detects removed empty instance (no child fields)', () => {
      const old = state({
        answers: { '19.1': grouped([{ _index: 0 }, { _index: 1 }]) },
      })
      const cur = state({
        answers: { '19.1': grouped([{ _index: 0 }]) },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits).toHaveLength(1)
      expect(edits[0]).toMatchObject({
        fieldId: `${URN}?=task_id=19.1&task_index=1`,
        editType: 'instance_removed',
      })
    })

    it('detects empty instance added alongside filled instance', () => {
      const old = state({
        answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('Email') }]) },
      })
      const cur = state({
        answers: {
          '2.1': grouped([
            { _index: 0, '2.1.1': answer('Email') },
            { _index: 1 },
          ]),
        },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits).toHaveLength(1)
      expect(edits[0]).toMatchObject({
        editType: 'instance_added',
        fieldId: `${URN}?=task_id=2.1&task_index=1`,
      })
    })

    it('skips default index 0 when parent key is newly saved', () => {
      const old = state({ answers: {} })
      const cur = state({
        answers: { '19.1': grouped([{ _index: 0 }, { _index: 1 }, { _index: 2 }]) },
      })
      const edits = diffStates(old, cur, USER)
      // Only indices 1 and 2 are user-added; index 0 is the implicit default
      expect(edits).toHaveLength(2)
      expect(edits.map(e => e.fieldId).sort()).toEqual([
        `${URN}?=task_id=19.1&task_index=1`,
        `${URN}?=task_id=19.1&task_index=2`,
      ])
    })

    it('reports index 0 removal when parent key already existed', () => {
      const old = state({
        answers: { '19.1': grouped([{ _index: 0 }, { _index: 1 }]) },
      })
      const cur = state({
        answers: { '19.1': grouped([{ _index: 1 }]) },
      })
      const edits = diffStates(old, cur, USER)
      expect(edits).toHaveLength(1)
      expect(edits[0]).toMatchObject({
        editType: 'instance_removed',
        fieldId: `${URN}?=task_id=19.1&task_index=0`,
      })
    })

    // A version rebuilt from the edits holds an answer of a first row under a
    // loose key until the row exists, and a restore saves that state as it is.
    describe('an answer under a loose key and inside its row', () => {
      const loose = state({ answers: { '2.1.1[0]': answer('E-mailadres') } })
      const inRow = state({
        answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]) },
      })

      it('is one answer, whichever state holds it which way', () => {
        expect(diffStates(loose, inRow, USER)).toEqual([])
        expect(diffStates(inRow, loose, USER)).toEqual([])
      })

      it('is recorded once when it changed on the way into its row', () => {
        const changed = state({
          answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('Telefoon') }]) },
        })
        expect(diffStates(loose, changed, USER)).toEqual([{
          fieldId: `${URN}?=task_id=2.1.1&task_index=0`,
          editType: 'answer_change',
          editedBy: USER,
          oldValue: answer('E-mailadres'),
          newValue: answer('Telefoon'),
        }])
      })

      it('is recorded once when it changed on the way out of its row', () => {
        const changed = state({ answers: { '2.1.1[0]': answer('Telefoon') } })
        expect(diffStates(inRow, changed, USER)).toEqual([{
          fieldId: `${URN}?=task_id=2.1.1&task_index=0`,
          editType: 'answer_change',
          editedBy: USER,
          oldValue: answer('E-mailadres'),
          newValue: answer('Telefoon'),
        }])
      })

      it('is one answer in a row both states have', () => {
        const looseNextToRow = state({
          answers: {
            '2.1': grouped([{ _index: 0, '2.1.2': answer('Medewerkers') }]),
            '2.1.1[0]': answer('E-mailadres'),
          },
        })
        const allInRow = state({
          answers: {
            '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres'), '2.1.2': answer('Medewerkers') }]),
          },
        })
        expect(diffStates(looseNextToRow, allInRow, USER)).toEqual([])
        expect(diffStates(allInRow, looseNextToRow, USER)).toEqual([])
      })

      it('goes with a row that is added, without a removal of the loose key', () => {
        const looseSecond = state({
          answers: {
            '2.1': grouped([{ _index: 0 }]),
            '2.1.1[1]': answer('Telefoon'),
          },
        })
        const secondRow = state({
          answers: { '2.1': grouped([{ _index: 0 }, { _index: 1, '2.1.1': answer('Telefoon') }]) },
        })
        const edits = diffStates(looseSecond, secondRow, USER)
        expect(edits.map(e => [e.editType, e.fieldId])).toEqual([
          ['instance_added', `${URN}?=task_id=2.1&task_index=1`],
        ])
      })

      it('is still removed when no row holds it any more', () => {
        const other = state({
          answers: { '2.1': grouped([{ _index: 0, '2.1.2': answer('Medewerkers') }]) },
        })
        const edits = diffStates(loose, other, USER)
        expect(edits.map(e => [e.editType, e.fieldId, e.newValue]).sort()).toEqual([
          ['answer_change', `${URN}?=task_id=2.1.1&task_index=0`, null],
          ['answer_change', `${URN}?=task_id=2.1.2&task_index=0`, answer('Medewerkers')],
        ])
      })
    })

    // One state can hold an answer in more than one place. The row is then
    // what the state says, as answersById reads it.
    describe('an answer that one state holds in two places', () => {
      const inRow = state({
        answers: { '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]) },
      })
      const change = (oldValue: string, newValue: string) => [{
        fieldId: `${URN}?=task_id=2.1.1&task_index=0`,
        editType: 'answer_change',
        editedBy: USER,
        oldValue: answer(oldValue),
        newValue: answer(newValue),
      }]

      it('has the value of the row, in the new state and in the old one', () => {
        const withLooseCopy = state({
          answers: {
            '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]),
            '2.1.1[0]': answer('Iets anders'),
          },
        })
        expect(diffStates(inRow, withLooseCopy, USER)).toEqual([])
        expect(diffStates(withLooseCopy, inRow, USER)).toEqual([])
      })

      it('changes when the row changes, from the value the row had', () => {
        const before = state({
          answers: {
            '2.1.1[0]': answer('Los, van eerder'),
            '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]),
          },
        })
        const after = state({
          answers: {
            '2.1': grouped([{ _index: 0, '2.1.1': answer('Telefoon') }]),
            '2.1.1[0]': answer('Los, van eerder'),
          },
        })
        expect(diffStates(before, after, USER)).toEqual(change('E-mailadres', 'Telefoon'))
      })

      it('is compared once when the rows of two groups hold it', () => {
        const twice = state({
          answers: {
            '2.10': grouped([{ _index: 0, '2.1.1': answer('Telefoon') }]),
            '2.1': grouped([{ _index: 0, '2.1.1': answer('E-mailadres') }]),
          },
        })
        expect(diffStates(inRow, twice, USER)).toEqual(change('E-mailadres', 'Telefoon'))
        expect(diffStates(twice, inRow, USER)).toEqual(change('Telefoon', 'E-mailadres'))
      })

      it('has not changed when the group inside a group holds what the outer group held as well', () => {
        // A version rebuilt from the edits can hold an early answer of an inner
        // group in the row of the outer group, next to the later one.
        const rebuilt = state({
          answers: {
            '6.1': grouped([{ _index: 0, '6.1.1.3': answer('Eerst') }, { _index: 1 }]),
            '6.1.1': grouped([{ _index: 0, '6.1.1.3': answer('Daarna') }, { _index: 1 }]),
          },
        })
        const saved = state({
          answers: {
            '6.1': grouped([{ _index: 0 }, { _index: 1 }]),
            '6.1.1': grouped([{ _index: 0, '6.1.1.3': answer('Daarna') }, { _index: 1 }]),
          },
        })
        expect(diffStates(saved, rebuilt, USER)).toEqual([])
        expect(diffStates(rebuilt, saved, USER)).toEqual([])
      })
    })

    // A row that goes or comes as a whole is one edit, with the answers of the
    // row in it. That edit does not explain an answer of the row that the
    // other state holds in another place.
    describe('a row that goes or comes while the other state holds its answer elsewhere', () => {
      const SECOND = `${URN}?=task_id=2.1.1&task_index=1`
      const firstRow = { _index: 0, '2.1.1': answer('E-mailadres') }
      const inSecondRow = (value: string) => state({
        answers: { '2.1': grouped([firstRow, { _index: 1, '2.1.1': answer(value) }]) },
      })
      const underLooseKey = (value: string) => state({
        answers: { '2.1': grouped([firstRow]), '2.1.1[1]': answer(value) },
      })
      const rowEdit = (editType: string, value: string, group = '2.1') => ({
        fieldId: `${URN}?=task_id=${group}&task_index=1`,
        editType,
        editedBy: USER,
        oldValue: editType === 'instance_removed' ? { '2.1.1': answer(value) } : null,
        newValue: editType === 'instance_added' ? { '2.1.1': answer(value) } : null,
      })
      const change = (oldValue: string, newValue: string) => ({
        fieldId: SECOND,
        editType: 'answer_change',
        editedBy: USER,
        oldValue: answer(oldValue),
        newValue: answer(newValue),
      })

      it('records the answer that a loose key takes over from a row that goes', () => {
        expect(diffStates(inSecondRow('Telefoon'), underLooseKey('Ongezien gewijzigd'), USER)).toEqual([
          rowEdit('instance_removed', 'Telefoon'),
          change('Telefoon', 'Ongezien gewijzigd'),
        ])
      })

      // The edit of the row takes the answer along in a rebuilt version, so
      // the answer is named again, after it.
      it('names the answer that outlives its row again, also when it is the same', () => {
        expect(diffStates(inSecondRow('Telefoon'), underLooseKey('Telefoon'), USER)).toEqual([
          rowEdit('instance_removed', 'Telefoon'),
          change('Telefoon', 'Telefoon'),
        ])
      })

      it('records the change of an answer that comes with its row from a loose key', () => {
        expect(diffStates(underLooseKey('Telefoon'), inSecondRow('Ongezien gewijzigd'), USER)).toEqual([
          rowEdit('instance_added', 'Ongezien gewijzigd'),
          change('Telefoon', 'Ongezien gewijzigd'),
        ])
      })

      it('leaves it at the edit of the row when the row comes with the answer the loose key held', () => {
        expect(diffStates(underLooseKey('Telefoon'), inSecondRow('Telefoon'), USER)).toEqual([
          rowEdit('instance_added', 'Telefoon'),
        ])
      })

      it('records the change when the row of one group goes and the row of another comes with the answer', () => {
        const inOtherGroup = (value: string) => state({
          answers: { '2.1': grouped([firstRow]), '2.10': grouped([{ _index: 0 }, { _index: 1, '2.1.1': answer(value) }]) },
        })
        expect(diffStates(inSecondRow('Telefoon'), inOtherGroup('Ongezien gewijzigd'), USER)).toEqual([
          rowEdit('instance_removed', 'Telefoon'),
          rowEdit('instance_added', 'Ongezien gewijzigd', '2.10'),
          change('Telefoon', 'Ongezien gewijzigd'),
        ])
        expect(diffStates(inSecondRow('Telefoon'), inOtherGroup('Telefoon'), USER)).toEqual([
          rowEdit('instance_removed', 'Telefoon'),
          rowEdit('instance_added', 'Telefoon', '2.10'),
        ])
      })

      it('records the change once when a row both states have was compared as well', () => {
        // A state stored before one copy was kept: the row that goes holds a
        // copy of what a row of the other group holds, and that row stays.
        const twice = state({
          answers: {
            '2.1': grouped([firstRow, { _index: 1, '2.1.1': answer('Kopie') }]),
            '2.10': grouped([{ _index: 0 }, { _index: 1, '2.1.1': answer('Telefoon') }]),
          },
        })
        const once = state({
          answers: {
            '2.1': grouped([firstRow]),
            '2.10': grouped([{ _index: 0 }, { _index: 1, '2.1.1': answer('Ongezien gewijzigd') }]),
          },
        })
        expect(diffStates(twice, once, USER)).toEqual([
          { ...rowEdit('instance_removed', 'Kopie') },
          change('Telefoon', 'Ongezien gewijzigd'),
        ])
      })

      it('still compares a loose key that no row holds', () => {
        const before = state({ answers: { '2.1': grouped([firstRow, { _index: 1 }]), '7.2[1]': answer('Actiepunt') } })
        const after = state({ answers: { '2.1': grouped([firstRow]), '7.2[1]': answer('Ander actiepunt') } })
        expect(diffStates(before, after, USER)).toEqual([
          { fieldId: `${URN}?=task_id=2.1&task_index=1`, editType: 'instance_removed', editedBy: USER, oldValue: null, newValue: null },
          { fieldId: `${URN}?=task_id=7.2&task_index=1`, editType: 'answer_change', editedBy: USER, oldValue: answer('Actiepunt'), newValue: answer('Ander actiepunt') },
        ])
      })
    })
  })

  // A question can become a repeatable group after it was answered, and the
  // other way round. The rows then take the key the plain answer sat under.
  describe('a key that changes between a plain answer and rows', () => {
    const plain = (value: string) => state({ answers: { '2.1': answer(value) } })
    const onlyRow = state({ answers: { '2.1': [{ _index: 0 }] } })
    const rows = state({
      answers: { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }, { _index: 1, '2.1.1': answer('Telefoon') }] },
    })
    const edit = (editType: string, id: string, oldValue: unknown, newValue: unknown) =>
      ({ fieldId: buildFieldUrn(URN, id), editType, editedBy: USER, oldValue, newValue })

    // What a state holds: every answer by its id, and the rows of a group
    // beyond the first one, which is there without anyone adding it.
    const held = (of: any) => ({
      answers: Object.fromEntries([...answersById(of.answers)].map(([id, { value }]) => [id, value])),
      rows: Object.fromEntries(Object.entries<any>(of.answers)
        .filter(([, value]) => Array.isArray(value))
        .map(([key, value]) => [key, value.map((row: any) => row._index).filter((index: number) => index !== 0)])
        .filter(([, later]) => later.length > 0)),
    })

    it('records the plain answer that goes when an empty first row takes its key', () => {
      expect(diffStates(plain('x'), onlyRow, USER)).toEqual([edit('answer_change', '2.1', answer('x'), null)])
    })

    it('records the plain answer that comes where an empty first row was', () => {
      expect(diffStates(onlyRow, plain('y'), USER)).toEqual([edit('answer_change', '2.1', null, answer('y'))])
    })

    it('records the plain answer that goes beside the rows that come with answers', () => {
      expect(diffStates(plain('x'), rows, USER)).toEqual([
        edit('answer_change', '2.1.1[0]', null, answer('E-mailadres')),
        edit('instance_added', '2.1[1]', null, { '2.1.1': answer('Telefoon') }),
        edit('answer_change', '2.1', answer('x'), null),
      ])
    })

    it('records the plain answer that comes beside the rows that go with answers', () => {
      expect(diffStates(rows, plain('y'), USER)).toEqual([
        edit('answer_change', '2.1.1[0]', answer('E-mailadres'), null),
        edit('instance_removed', '2.1[1]', { '2.1.1': answer('Telefoon') }, null),
        edit('answer_change', '2.1', null, answer('y')),
      ])
    })

    it('records nothing for the key itself while both states hold rows under it', () => {
      const more = state({ answers: { '2.1': [{ _index: 0, '2.1.1': answer('E-mailadres') }] } })
      expect(diffStates(rows, more, USER)).toEqual([edit('instance_removed', '2.1[1]', { '2.1.1': answer('Telefoon') }, null)])
    })

    it('records nothing for the key itself when rows come where an array without rows was, or go for one', () => {
      const empty = state({ answers: { '2.1': [] } })
      expect(diffStates(empty, onlyRow, USER)).toEqual([])
      expect(diffStates(onlyRow, empty, USER)).toEqual([])
      expect(diffStates(empty, rows, USER).map(e => e.fieldId)).not.toContain(buildFieldUrn(URN, '2.1'))
      expect(diffStates(rows, empty, USER).map(e => e.fieldId)).not.toContain(buildFieldUrn(URN, '2.1'))
    })

    // The row counts before the loose key, also for the answers of the rows
    // that take the key of a plain answer.
    it('compares an answer of the new rows with the loose key the old state held it under', () => {
      const before = state({ answers: { '2.1': answer('x'), '2.1.1[0]': answer('Los') } })
      const after = state({ answers: { '2.1': [{ _index: 0, '2.1.1': answer('In de rij') }] } })
      expect(diffStates(before, after, USER)).toEqual([
        edit('answer_change', '2.1.1[0]', answer('Los'), answer('In de rij')),
        edit('answer_change', '2.1', answer('x'), null),
      ])
      expect(held(replaySave(before, diffStates(before, after, USER)))).toEqual(held(after))
    })

    it.each<[string, any[]]>([
      ['plain, an empty first row, plain', [plain('x'), onlyRow, plain('y')]],
      ['plain, rows with answers, plain', [plain('x'), rows, plain('y')]],
      ['rows with answers, plain, rows with answers', [rows, plain('y'), rows]],
      ['plain, a later row only, plain', [plain('x'), state({ answers: { '2.1': [{ _index: 2 }] } }), plain('y')]],
      ['plain, no answer, rows, an array without rows, plain',
        [plain('x'), state({}), rows, state({ answers: { '2.1': [] } }), plain('y')]],
      // A rebuild holds the answer of the inner group in the first row of the
      // outer one, which it knows as a group and the inner one not.
      ['rows that hold an answer of an inner group, plain', [
        state({}),
        state({ answers: { '6.1': [{ _index: 0 }, { _index: 1 }], '6.1.1': [{ _index: 0, '6.1.1.3': answer('Binnen') }] } }),
        state({ answers: { '6.1': answer('y'), '6.1.1': [{ _index: 0, '6.1.1.3': answer('Binnen') }] } }),
      ]],
      ['rows, plain beside an answer of the first row under a loose key', [
        rows,
        state({ answers: { '2.1': answer('y'), '2.1.1[0]': answer('E-mailadres') } }),
      ]],
      ['an answer of a row under a loose key, rows under that key, the answer again', [
        state({ answers: { '2.1.1[1]': answer('los') } }),
        state({ answers: { '2.1.1[1]': [{ _index: 1, '2.1.1.1': answer('in de rij') }] } }),
        state({ answers: { '2.1.1[1]': answer('weer los') } }),
      ]],
    ])('replays to what each state holds: %s', (_name, states) => {
      let rebuilt: unknown = states[0]
      for (let save = 1; save < states.length; save++) {
        const edits = diffStates(states[save - 1], states[save], USER)
        expect(edits.length).toBeGreaterThan(0)
        // From the state before the save, and from what the history rebuilt.
        expect(held(replaySave(states[save - 1], edits))).toEqual(held(states[save]))
        rebuilt = replaySave(rebuilt, edits)
        expect(held(rebuilt)).toEqual(held(states[save]))
      }
    })
  })

  // Rows that repeat a number are one row to answersById and to the editor: a
  // later answer replaces an earlier one. Stored states from before such rows
  // were refused can hold them.
  describe('rows that repeat a number', () => {
    const twice = state({ answers: { '2.1': [{ _index: 1, '2.1.1': answer('een') }, { _index: 1, '2.1.2': answer('twee') }] } })
    const change = (id: string, oldValue: unknown, newValue: unknown) =>
      ({ fieldId: buildFieldUrn(URN, id), editType: 'answer_change', editedBy: USER, oldValue, newValue })

    it('records an answer that only the earlier of them held when it goes', () => {
      const once = state({ answers: { '2.1': [{ _index: 1, '2.1.2': answer('twee') }] } })
      expect(diffStates(twice, once, USER)).toEqual([change('2.1.1[1]', answer('een'), null)])
      expect(diffStates(once, twice, USER)).toEqual([change('2.1.1[1]', null, answer('een'))])
    })

    it('records nothing when one row holds what the two held', () => {
      const merged = state({ answers: { '2.1': [{ _index: 1, '2.1.1': answer('een'), '2.1.2': answer('twee') }] } })
      expect(diffStates(twice, merged, USER)).toEqual([])
    })

    it('carries the answers of all of them in the edit of the row that comes or goes', () => {
      const fields = { '2.1.1': answer('een'), '2.1.2': answer('twee') }
      const without = state({ answers: { '2.1': [{ _index: 0 }] } })
      const withRows = state({ answers: { '2.1': [{ _index: 0 }, ...(twice.answers['2.1'] as any[])] } })
      expect(diffStates(without, withRows, USER)).toEqual([
        { fieldId: buildFieldUrn(URN, '2.1[1]'), editType: 'instance_added', editedBy: USER, oldValue: null, newValue: fields },
      ])
      expect(diffStates(withRows, without, USER)).toEqual([
        { fieldId: buildFieldUrn(URN, '2.1[1]'), editType: 'instance_removed', editedBy: USER, oldValue: fields, newValue: null },
      ])
    })

    it('merges thousands of them in time that grows with their number', () => {
      const rows = Array.from({ length: 8000 }, (_, i) => ({ _index: 1, [`2.1.${i}`]: answer('x') }))
      const start = performance.now()
      const edits = diffStates(state({ answers: { '2.1': [{ _index: 1 }] } }), state({ answers: { '2.1': rows } }), USER)
      expect(performance.now() - start).toBeLessThan(2000)
      expect(edits).toHaveLength(8000)
    })
  })

  // A tab holds the fields of a value in the order they were filled in, and
  // the database gives them back in an order of its own.
  describe('a value whose fields come in another order', () => {
    const at = '2026-01-01T00:00:00Z'
    const picture = { value: { data: 'data:image/png;base64,abc', title: 'Schema', description: 'Uitleg', source: 'Eigen werk' }, lastEditedAt: at }
    const pictureAsStored = { value: { data: 'data:image/png;base64,abc', title: 'Schema', source: 'Eigen werk', description: 'Uitleg' }, lastEditedAt: at }

    it('has not changed under a plain key', () => {
      expect(diffStates(state({ answers: { '0.1': pictureAsStored } }), state({ answers: { '0.1': picture } }), USER)).toEqual([])
    })

    it('has not changed when the answer itself holds its fields in another order', () => {
      const before = state({ answers: { '0.1': { lastEditedAt: at, value: 'tekst' } } })
      const after = state({ answers: { '0.1': { value: 'tekst', lastEditedAt: at } } })
      expect(diffStates(before, after, USER)).toEqual([])
    })

    it('has not changed in a row', () => {
      const before = state({ answers: { '1.2': [{ _index: 0, '1.2.1': pictureAsStored }, { _index: 1, '1.2.1': pictureAsStored }] } })
      const after = state({ answers: { '1.2': [{ _index: 0, '1.2.1': picture }, { '1.2.1': picture, _index: 1 }] } })
      expect(diffStates(before, after, USER)).toEqual([])
    })

    it('has not changed at any depth', () => {
      const before = state({ answers: { '0.1': { value: { a: { b: 1, c: [{ d: 1, e: 2 }] }, f: null }, lastEditedAt: at } } })
      const after = state({ answers: { '0.1': { value: { f: null, a: { c: [{ e: 2, d: 1 }], b: 1 } }, lastEditedAt: at } } })
      expect(diffStates(before, after, USER)).toEqual([])
    })

    it('has not changed when its row comes with the answer the loose key held', () => {
      const before = state({ answers: { '2.1': [{ _index: 0 }], '2.1.1[1]': pictureAsStored } })
      const after = state({ answers: { '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': picture }] } })
      expect(diffStates(before, after, USER).map(edit => edit.editType)).toEqual(['instance_added'])
    })

    it('has changed when a field has another value', () => {
      const other = { value: { ...picture.value, title: 'Ander schema' }, lastEditedAt: at }
      expect(diffStates(state({ answers: { '0.1': pictureAsStored } }), state({ answers: { '0.1': other } }), USER)).toHaveLength(1)
    })

    it('has changed when a field came, went or became null', () => {
      const withField = (value: Record<string, unknown>) => state({ answers: { '0.1': { value, lastEditedAt: at } } })
      expect(diffStates(withField({ a: 1 }), withField({ a: 1, b: 2 }), USER)).toHaveLength(1)
      expect(diffStates(withField({ a: 1, b: 2 }), withField({ a: 1 }), USER)).toHaveLength(1)
      expect(diffStates(withField({ a: 1, b: null }), withField({ a: 1, c: null }), USER)).toHaveLength(1)
      expect(diffStates(withField({ a: {} }), withField({ a: [] }), USER)).toHaveLength(1)
      expect(diffStates(withField({ a: null }), withField({ a: {} }), USER)).toHaveLength(1)
    })

    it('keeps the order of an array: the same items in another order are another value', () => {
      const list = (value: unknown[]) => state({ answers: { '0.1': { value, lastEditedAt: at } } })
      expect(diffStates(list(['a', 'b']), list(['b', 'a']), USER)).toHaveLength(1)
      expect(diffStates(list(['a', 'b']), list(['a', 'b', 'c']), USER)).toHaveLength(1)
      expect(diffStates(list(['a', 'b']), list(['a', 'b']), USER)).toEqual([])
    })
  })

  // The index in a field id is a number, so "2.1.1[01]" and "2.1.1[1]" are two
  // keys with one field id. The comparison tells answers apart by their key.
  it('records the change of an answer whose row went beside that of another key with its field id', () => {
    const before = state({
      answers: {
        '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': answer('In de rij') }],
        '2.1.1[01]': answer('Andere sleutel'),
      },
    })
    const after = state({
      answers: {
        '2.1': [{ _index: 0 }],
        '2.1.1[1]': answer('Ongezien gewijzigd'),
        '2.1.1[01]': answer('Andere sleutel, gewijzigd'),
      },
    })
    const fieldId = `${URN}?=task_id=2.1.1&task_index=1`
    expect(diffStates(before, after, USER)).toEqual([
      { fieldId: `${URN}?=task_id=2.1&task_index=1`, editType: 'instance_removed', editedBy: USER, oldValue: { '2.1.1': answer('In de rij') }, newValue: null },
      { fieldId, editType: 'answer_change', editedBy: USER, oldValue: answer('Andere sleutel'), newValue: answer('Andere sleutel, gewijzigd') },
      { fieldId, editType: 'answer_change', editedBy: USER, oldValue: answer('In de rij'), newValue: answer('Ongezien gewijzigd') },
    ])
  })
})
