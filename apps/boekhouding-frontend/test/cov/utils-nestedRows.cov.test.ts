/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { FormType, useTaskStore } from '@overheid-assessment/core'
import { dropRowsUnder, groupsUnder, groupsWithoutRow, linkRestoredRow } from '../../src/utils/nestedRows'
import DPIA from '../../../../sources/generated/DPIA.json'

setActivePinia(createPinia())
const store = useTaskStore()
store.setActiveNamespace(FormType.DPIA)
store.init(DPIA.tasks as never, true)
const tasks = store.flatTasks[FormType.DPIA]

const answer = { value: 'x' }
const rows = (...indices: number[]) => indices.map(_index => ({ _index }))

describe('groupsWithoutRow', () => {
  it('names only the groups inside another group', () => {
    expect(groupsWithoutRow({}, tasks, ['2.1', '1.1', '9.9', '6.1.1', '5.1.1'], 2)).toEqual(['6.1.1', '5.1.1'])
  })

  it('leaves out a group whose row or answer is there', () => {
    expect(groupsWithoutRow({ '6.1.1': rows(2) }, tasks, ['6.1.1'], 2)).toEqual([])
    expect(groupsWithoutRow({ '5.1': [{ _index: 2, '5.1.1': answer }] }, tasks, ['5.1.1'], 2)).toEqual([])
    expect(groupsWithoutRow({ '5.1': [{ _index: 1, '5.1.1': answer }, { _index: 2 }] }, tasks, ['5.1.1'], 2)).toEqual(['5.1.1'])
  })
})

describe('linkRestoredRow', () => {
  const loadShown = vi.fn()
  const link = async (answers: Record<string, unknown>, index: number, shown = {}, removed: { key: string; fields: unknown }[] = []) => {
    loadShown.mockReset().mockResolvedValue(shown)
    return { placed: await linkRestoredRow(answers, tasks, '6.1.1', index, removed, loadShown), rows: answers['6.1.1'] }
  }

  it('takes the parent from the removed row', async () => {
    const removed = [{ key: '6.1.1[2]', fields: { '6.1': 1 } }]
    expect(await link({ '3.1': rows(0, 1), '6.1.1': rows(0, 2) }, 2, {}, removed)).toEqual({
      placed: true, rows: [{ _index: 0 }, { _index: 2, '6.1': 1 }],
    })
    expect(loadShown).not.toHaveBeenCalled()
  })

  it('needs no version for a removed row with the index of its parent', async () => {
    const removed = [{ key: '6.1.1[1]', fields: null }]
    expect(await link({ '3.1': rows(0, 1), '6.1.1': rows(0) }, 1, {}, removed)).toEqual({ placed: true, rows: rows(0, 1) })
    expect(loadShown).not.toHaveBeenCalled()
  })

  it('takes the parent from the version that is shown, and adds a missing row in order', async () => {
    const shown = { '3.1': rows(0, 1), '6.1.1': [{ _index: 2, '6.1': 1 }] }
    expect(await link({ '3.1': rows(0, 1), '6.1.1': rows(3, 0) }, 2, shown)).toEqual({
      placed: true, rows: [{ _index: 0 }, { _index: 2, '6.1': 1 }, { _index: 3 }],
    })
  })

  it('names no parent for a row with the same index', async () => {
    expect(await link({ '3.1': rows(0, 1), '6.1.1': [{ _index: 1, '6.1': 0 }] }, 1, { '3.1': rows(0, 1) }))
      .toEqual({ placed: true, rows: [{ _index: 1 }] })
  })

  it('refuses when the parent went, in the same version or a later one', async () => {
    const removed = [{ key: '6.1.1[1]', fields: null }, { key: '3.1[1]', fields: null }]
    expect((await link({ '6.1.1': rows(1) }, 1, {}, removed)).placed).toBe(false)
    expect((await link({ '6.1.1': rows(1) }, 1, { '3.1': rows(0, 1) })).placed).toBe(false)
  })

  it('leaves a row from before rows named their parent to the editor', async () => {
    expect(await link({ '3.1': rows(0, 1), '6.1.1': rows(2) }, 2, { '3.1': rows(0, 1), '6.1.1': rows(2) }))
      .toEqual({ placed: true, rows: rows(2) })
  })
})

describe('groupsUnder', () => {
  it('names the groups inside the groups that follow this one', () => {
    expect(groupsUnder(tasks, '6.1.1')).toEqual([{ nestedId: '7.1.1', parentId: '7.1' }])
    expect(groupsUnder(tasks, '2.1')).toEqual([])
  })
})

describe('dropRowsUnder', () => {
  it('takes the rows and answers under a processing out, wherever they are', () => {
    const answers = {
      '3.1': rows(0),
      '5.1': [{ _index: 0, '5.1.1': answer }, { _index: 1, '5.1.1': answer }, { _index: 2, '5.1.1': answer }],
      '5.1.1': [{ _index: 0 }, { _index: 2, '5.1': 1 }],
      '6.1.1': [{ _index: 1 }],
      '6.1.1.1[1]': answer,
      '6.1.1.1[0]': answer,
      '5.1.1[2]': answer,
      '1.1': answer,
      '9.9[1]': answer,
    }
    dropRowsUnder(answers, tasks, '3.1', 1)
    expect(answers).toEqual({
      '3.1': rows(0),
      '5.1': [{ _index: 0, '5.1.1': answer }, { _index: 1 }, { _index: 2 }],
      '5.1.1': [{ _index: 0 }],
      '6.1.1.1[0]': answer,
      '1.1': answer,
      '9.9[1]': answer,
    })
  })

  it.each(['5.1', '9.9'])('takes nothing along for %s, which no other group follows', (groupId) => {
    const answers = { '5.1.1': [{ _index: 2, '5.1': 1 }] }
    dropRowsUnder(answers, tasks, groupId, 1)
    expect(answers).toEqual({ '5.1.1': [{ _index: 2, '5.1': 1 }] })
  })
})
