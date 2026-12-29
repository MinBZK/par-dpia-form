import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { rebuildState, replayRank, replaySave } from '../../src/utils/rebuildState.js'
import { db } from '../../src/db/connection.js'
import {
  assessmentEdits,
  assessmentInstances,
  assessmentVersions,
} from '../../src/db/schema.js'
import { truncateAll } from '../helpers/testDb.js'
import { createUser, createProject, createAssessment, type SeededUser } from '../helpers/fixtures.js'

let user: SeededUser
let projectId: string

beforeAll(async () => {})

afterAll(async () => {})

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  user = await createUser()
  const project = await createProject(user.id)
  projectId = project.id
})

async function addVersion(instanceId: string, version: number): Promise<string> {
  const [row] = await db
    .insert(assessmentVersions)
    .values({ assessmentInstanceId: instanceId, version, createdBy: user.id })
    .returning()
  return row.id
}

// editedAt is explicit so replay order is deterministic (ordered by version then editedAt).
async function addEdit(
  versionId: string,
  fieldId: string,
  editType: string,
  newValue: unknown,
  editedAt: Date,
  oldValue?: unknown,
): Promise<void> {
  await db.insert(assessmentEdits).values({
    assessmentVersionId: versionId,
    fieldId,
    editType,
    oldValue: oldValue as never,
    newValue: newValue as never,
    editedBy: user.id,
    editedAt,
  })
}

// oneSave: every edit carries the same time, as the edits of one save do.
async function rebuildFromEdits(
  edits: Array<{ fieldId: string; editType: string; newValue: unknown; oldValue?: unknown }>,
  options: { cachedState?: unknown; upToVersion?: number; oneSave?: boolean } = {},
): Promise<any> {
  const instance = await createAssessment(projectId, user.id, {
    cachedState: options.cachedState,
  })
  const versionId = await addVersion(instance.id, 1)
  let t = 0
  for (const e of edits) {
    await addEdit(versionId, e.fieldId, e.editType, e.newValue, new Date(2024, 0, 1, 0, 0, options.oneSave ? 0 : t++), e.oldValue)
  }
  return rebuildState(instance.id, options.upToVersion ?? 1)
}

// Every save has a time of its own, which its edits share.
async function rebuildFromSaves(
  saves: Array<Array<{ fieldId: string; editType: string; newValue: unknown; oldValue?: unknown }>>,
): Promise<any> {
  const instance = await createAssessment(projectId, user.id, {})
  const versionId = await addVersion(instance.id, 1)
  for (const [at, edits] of saves.entries()) {
    for (const e of edits) await addEdit(versionId, e.fieldId, e.editType, e.newValue, new Date(2024, 0, 1, 0, 0, at), e.oldValue)
  }
  return rebuildState(instance.id, 1)
}

describe('rebuildState — fallback when no edits exist', () => {
  it('returns the instance cachedState when present (?? left branch)', async () => {
    const cached = { answers: { '1.1': { value: 'legacy' } } }
    const instance = await createAssessment(projectId, user.id, { cachedState: cached })
    const result = await rebuildState(instance.id, 1)
    expect(result).toEqual(cached)
  })

  it('returns {} when the instance cachedState is null (?? right branch)', async () => {
    const instance = await createAssessment(projectId, user.id, { cachedState: null })
    const result = await rebuildState(instance.id, 1)
    expect(result).toEqual({})
  })

  it('returns {} when the instance does not exist (optional chaining undefined)', async () => {
    const result = await rebuildState('00000000-0000-0000-0000-000000000000', 1)
    expect(result).toEqual({})
  })

  it('ignores edits from versions above upToVersion (lte filter)', async () => {
    const instance = await createAssessment(projectId, user.id, { cachedState: { fromCache: true } })
    const v2 = await addVersion(instance.id, 2)
    await addEdit(v2, '1.1', 'answer_change', { value: 'v2only' }, new Date(2024, 0, 1))
    const result = await rebuildState(instance.id, 1)
    expect(result).toEqual({ fromCache: true })
  })
})

describe('rebuildState — initial_state normalization', () => {
  it('clones a flat initial_state as-is', async () => {
    const initial = {
      metadata: { createdAt: '2024-01-01', completedTasks: ['0'] },
      answers: { '1.1': { value: 'x' } },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
    ])
    expect(result.answers['1.1']).toEqual({ value: 'x' })
    expect(result.metadata.completedTasks).toEqual(['0'])
  })

  it('falls back to {} when initial_state newValue is null (?? branch)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: null },
      { fieldId: '1.1', editType: 'answer_change', newValue: { value: 'after-null' } },
    ])
    expect(result.answers['1.1']).toEqual({ value: 'after-null' })
  })

  it('unwraps the dpia namespace from answers (dpia truthy branch)', async () => {
    const initial = {
      metadata: { activeNamespace: 'dpia', createdAt: '2024-01-01' },
      answers: { dpia: { '2.1': { value: 'inside-dpia' } } },
      taskState: { dpia: { completedRootTaskIds: ['1'] } },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
    ])
    expect(result.answers['2.1']).toEqual({ value: 'inside-dpia' })
    expect(result.answers.dpia).toBeUndefined()
    expect(result.metadata.completedTasks).toEqual(['1'])
    expect(result.taskState).toBeUndefined()
    expect(result.metadata.activeNamespace).toBeUndefined()
  })

  it('unwraps the prescan namespace when only prescan is present (dpia falsy -> prescan branch)', async () => {
    const initial = {
      metadata: { createdAt: '2024-01-01' },
      answers: { prescan: { '3.1': { value: 'inside-prescan' } } },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
    ])
    expect(result.answers['3.1']).toEqual({ value: 'inside-prescan' })
    expect(result.answers.prescan).toBeUndefined()
  })

  it('handles taskState present but empty (tsNs falsy branch) and deletes it', async () => {
    const initial = {
      answers: {},
      taskState: {},
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
    ])
    expect(result.taskState).toBeUndefined()
    expect(result.metadata).toBeUndefined()
  })

  it('defaults completedTasks to [] when the namespace has no completedRootTaskIds (|| [] branch)', async () => {
    const initial = {
      taskState: { dpia: { currentRootTaskId: '1' } },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
    ])
    expect(result.metadata.completedTasks).toEqual([])
    expect(result.taskState).toBeUndefined()
  })

  it('creates metadata when taskState namespace exists but metadata is absent (metadata || {} branch)', async () => {
    const initial = {
      taskState: { prescan: { completedRootTaskIds: ['2'] } },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
    ])
    expect(result.metadata.completedTasks).toEqual(['2'])
  })

  it('leaves state with no answers/taskState/metadata untouched (all guards false)', async () => {
    const initial = { something: 'else' }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
    ])
    expect(result).toEqual({ something: 'else' })
  })
})

describe('rebuildState — answer_change', () => {
  it('creates answers object then sets a plain key (newValue non-null)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '1.1', editType: 'answer_change', newValue: { value: 'hello' } },
    ])
    expect(result.answers['1.1']).toEqual({ value: 'hello' })
  })

  it('deletes a plain key when newValue is null', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '1.1', editType: 'answer_change', newValue: { value: 'hello' } },
      { fieldId: '1.1', editType: 'answer_change', newValue: null },
    ])
    expect(result.answers['1.1']).toBeUndefined()
  })

  it('reuses an existing answers object on a second answer_change (!state.answers false branch)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '1.1', editType: 'answer_change', newValue: { value: 'a' } },
      { fieldId: '1.2', editType: 'answer_change', newValue: { value: 'b' } },
    ])
    expect(result.answers['1.1']).toEqual({ value: 'a' })
    expect(result.answers['1.2']).toEqual({ value: 'b' })
  })

  it('sets a grouped child into an existing array element found by _index', async () => {
    const initial = { answers: { '2.1': [{ _index: 0, '2.1.1': { value: 'old' } }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.2[0]', editType: 'answer_change', newValue: { value: 'child' } },
    ])
    const el = result.answers['2.1'].find((e: any) => e._index === 0)
    expect(el['2.1.2']).toEqual({ value: 'child' })
    expect(el['2.1.1']).toEqual({ value: 'old' })
  })

  it('creates a new array element when _index is not yet present (push + sort)', async () => {
    const initial = { answers: { '2.1': [{ _index: 2 }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: { value: 'first' } },
    ])
    const arr = result.answers['2.1']
    expect(arr[0]._index).toBe(0)
    expect(arr[0]['2.1.1']).toEqual({ value: 'first' })
    expect(arr[1]._index).toBe(2)
  })

  it('deletes a grouped child field when newValue is null', async () => {
    const initial = { answers: { '2.1': [{ _index: 0, '2.1.1': { value: 'keep' } }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: null },
    ])
    const el = result.answers['2.1'].find((e: any) => e._index === 0)
    expect(el['2.1.1']).toBeUndefined()
  })

  it('drops the loose copy once the answer is written into its row', async () => {
    const initial = { answers: { '2.1': [{ _index: 1 }], '2.1.1[0]': { value: 'loose' } } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: { value: 'in row' } },
    ])
    expect(result.answers).toEqual({
      '2.1': [{ _index: 0, '2.1.1': { value: 'in row' } }, { _index: 1 }],
    })
  })

  it('drops the loose copy of an answer that is emptied, and makes no row for it', async () => {
    const initial = { answers: { '2.1': [{ _index: 1 }], '2.1.1[0]': { value: 'loose' } } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: null },
    ])
    expect(result.answers).toEqual({ '2.1': [{ _index: 1 }] })
  })

  // An edit names the answer, not the place that holds it. A version rebuilt
  // for the DPIA can hold an answer of an inner group in the row of the outer.
  it('takes the answer out of the row of another group when it is written', async () => {
    const initial = {
      answers: {
        '6.1': [{ _index: 1, '6.1.1.3': { value: 'in the outer row' }, '6.1.2': { value: 'of the outer row' } }],
        '6.1.1': [{ _index: 0 }],
        '6.10': [{ _index: 1, '6.1.1.3': { value: 'in a third place' } }, { _index: 2, '6.1.1.3': { value: 'another row' } }],
      },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '6.1.1.3[1]', editType: 'answer_change', newValue: { value: 'written' } },
    ])
    expect(result.answers).toEqual({
      '6.1': [{ _index: 1, '6.1.2': { value: 'of the outer row' } }],
      '6.1.1': [{ _index: 0 }, { _index: 1, '6.1.1.3': { value: 'written' } }],
      '6.10': [{ _index: 1 }, { _index: 2, '6.1.1.3': { value: 'another row' } }],
    })
  })

  it('takes the answer out of every row when it is emptied', async () => {
    const initial = {
      answers: {
        '2.1': [{ _index: 0 }],
        '2.10': [null, { _index: 1, '2.1.1': { value: 'in a row of another group' } }],
        '2.1.1[1]': { value: 'loose' },
      },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.1[1]', editType: 'answer_change', newValue: null },
    ])
    expect(result.answers).toEqual({ '2.1': [{ _index: 0 }], '2.10': [null, { _index: 1 }] })
  })

  it('treats a grouped key as a plain key when no grouped parent array exists (findGroupedParent null)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: { value: 'plain-indexed' } },
    ])
    expect(result.answers['2.1.1[0]']).toEqual({ value: 'plain-indexed' })
  })

  it('treats a grouped key as plain when the matched parent is not an array (Array.isArray false)', async () => {
    const initial = { answers: { '2.1': { notAnArray: true } } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: { value: 'fallthrough' } },
    ])
    expect(result.answers['2.1.1[0]']).toEqual({ value: 'fallthrough' })
    expect(result.answers['2.1']).toEqual({ notAnArray: true })
  })
})

describe('rebuildState — section_complete', () => {
  it('marks a task complete using the completed. prefix (startsWith true)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: 'completed.1', editType: 'section_complete', newValue: true },
    ])
    expect(result.metadata.completedTasks).toContain('1')
  })

  it('marks a task complete using a plain key (startsWith false)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '5', editType: 'section_complete', newValue: true },
    ])
    expect(result.metadata.completedTasks).toContain('5')
  })

  it('does not duplicate an already-completed task (includes true branch)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: 'completed.1', editType: 'section_complete', newValue: true },
      { fieldId: 'completed.1', editType: 'section_complete', newValue: true },
    ])
    expect(result.metadata.completedTasks.filter((t: string) => t === '1')).toHaveLength(1)
  })

  it('removes a completed task when newValue is not true and it was present (idx !== -1)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: 'completed.1', editType: 'section_complete', newValue: true },
      { fieldId: 'completed.1', editType: 'section_complete', newValue: false },
    ])
    expect(result.metadata.completedTasks).not.toContain('1')
  })

  it('is a no-op when removing a task that is not present (idx === -1)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: 'completed.9', editType: 'section_complete', newValue: false },
    ])
    expect(result.metadata.completedTasks).toEqual([])
  })

  it('reuses existing metadata.completedTasks on a second toggle (both guards false)', async () => {
    const initial = { metadata: { completedTasks: ['1'] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: 'completed.2', editType: 'section_complete', newValue: true },
    ])
    expect(result.metadata.completedTasks).toEqual(['1', '2'])
  })
})

describe('rebuildState — instance_added', () => {
  it('creates the parent array and adds the element with bundled object values', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1[0]', editType: 'instance_added', newValue: { '2.1.1': { value: 'bundled' } } },
    ])
    const arr = result.answers['2.1']
    expect(arr).toHaveLength(1)
    expect(arr[0]._index).toBe(0)
    expect(arr[0]['2.1.1']).toEqual({ value: 'bundled' })
  })

  it('moves loose answers into their rows when the group gets its array', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '1.1[0]', editType: 'answer_change', newValue: { value: 'not of this group' } },
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: { value: 'first row' } },
      { fieldId: '2.1.2[0]', editType: 'answer_change', newValue: { value: 'first row too' } },
      { fieldId: '2.1.1[2]', editType: 'answer_change', newValue: { value: 'superseded by the row' } },
      { fieldId: '2.1.2[2]', editType: 'answer_change', newValue: { value: 'kept next to the row' } },
      { fieldId: '2.10.1[0]', editType: 'answer_change', newValue: { value: 'another group' } },
      { fieldId: '2.1[2]', editType: 'instance_added', newValue: { '2.1.1': { value: 'came with the row' } } },
    ])
    expect(result.answers).toEqual({
      '1.1[0]': { value: 'not of this group' },
      '2.10.1[0]': { value: 'another group' },
      '2.1': [
        { _index: 0, '2.1.1': { value: 'first row' }, '2.1.2': { value: 'first row too' } },
        { _index: 2, '2.1.1': { value: 'came with the row' }, '2.1.2': { value: 'kept next to the row' } },
      ],
    })
  })

  it('leaves loose answers alone when the group already had its array', async () => {
    const initial = { answers: { '2.1': [{ _index: 1 }], '2.1.1[0]': { value: 'loose from the start' } } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1[2]', editType: 'instance_added', newValue: null },
    ])
    expect(result.answers).toEqual({
      '2.1': [{ _index: 1 }, { _index: 2 }],
      '2.1.1[0]': { value: 'loose from the start' },
    })
  })

  it('adds an element with no bundled values when newValue is null (object guard false)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1[0]', editType: 'instance_added', newValue: null },
    ])
    const arr = result.answers['2.1']
    expect(arr).toEqual([{ _index: 0 }])
  })

  it('appends to an existing array and sorts by _index (push + sort, array already present)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1[2]', editType: 'instance_added', newValue: null },
      { fieldId: '2.1[0]', editType: 'instance_added', newValue: null },
    ])
    const arr = result.answers['2.1']
    expect(arr.map((e: any) => e._index)).toEqual([0, 2])
  })

  // An answer of the row can have made the row before the edit of the row
  // itself arrives. The edit says what the row held when it was added.
  it('gives a row that exists already the answers of the edit', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1[0]', editType: 'instance_added', newValue: { '2.1.1': { value: 'first' } } },
      { fieldId: '2.1.2[0]', editType: 'answer_change', newValue: { value: 'kept' } },
      { fieldId: '2.1[0]', editType: 'instance_added', newValue: { '2.1.1': { value: 'second' } } },
    ])
    expect(result.answers['2.1']).toEqual([{ _index: 0, '2.1.1': { value: 'second' }, '2.1.2': { value: 'kept' } }])
  })

  it('takes the answers of the edit out of every other place', async () => {
    const initial = {
      answers: {
        '2.1': [{ _index: 0 }],
        '2.10': [{ _index: 1, '2.1.1': { value: 'in a row of another group' }, '2.10.1': { value: 'stays' } }],
        '2.1.2[1]': { value: 'loose' },
      },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1[1]', editType: 'instance_added', newValue: { '2.1.1': { value: 'one' }, '2.1.2': { value: 'two' } } },
    ])
    expect(result.answers).toEqual({
      '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'one' }, '2.1.2': { value: 'two' } }],
      '2.10': [{ _index: 1, '2.10.1': { value: 'stays' } }],
    })
  })

  it('is a no-op when the field id has no [index] suffix (addMatch null)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1', editType: 'instance_added', newValue: null },
    ])
    expect(result.answers['2.1']).toBeUndefined()
  })

  it('reuses an existing answers object created by a prior edit (!state.answers false)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '1.1', editType: 'answer_change', newValue: { value: 'x' } },
      { fieldId: '2.1[0]', editType: 'instance_added', newValue: null },
    ])
    expect(result.answers['1.1']).toEqual({ value: 'x' })
    expect(result.answers['2.1']).toEqual([{ _index: 0 }])
  })
})

describe('rebuildState — instance_moved', () => {
  const added = { fieldId: '6.1.1[1]', editType: 'instance_added', newValue: { '6.1.1.1': { value: 'Partij' } } }

  it('sets and clears the parent row on the element', async () => {
    const moved = { fieldId: '6.1.1[1]', editType: 'instance_moved', newValue: { '6.1': 0 } }
    const row = { _index: 1, '6.1.1.1': { value: 'Partij' } }
    expect((await rebuildFromEdits([added, moved])).answers['6.1.1']).toEqual([{ ...row, '6.1': 0 }])

    const cleared = { ...moved, newValue: { '6.1': null } }
    expect((await rebuildFromEdits([added, moved, cleared])).answers['6.1.1']).toEqual([row])
  })

  // The first row of a group gets no edit when it comes.
  it('makes the row when its group is not there yet, with the answers that came before it', async () => {
    const answered = { fieldId: '6.1.1.1[0]', editType: 'answer_change', newValue: { value: 'Partij' } }
    const moved = { fieldId: '6.1.1[0]', editType: 'instance_moved', newValue: { '6.1': 1 } }
    const expected = { '6.1.1': [{ _index: 0, '6.1': 1, '6.1.1.1': { value: 'Partij' } }] }
    expect((await rebuildFromEdits([answered, moved])).answers).toEqual(expected)
    expect((await rebuildFromEdits([moved, answered])).answers).toEqual(expected)
  })

  it('clears nothing when the row or its group is not there', async () => {
    const cleared = { fieldId: '6.1.1[2]', editType: 'instance_moved', newValue: { '6.1': null } }
    expect((await rebuildFromEdits([added, cleared])).answers['6.1.1']).toHaveLength(1)
    expect((await rebuildFromEdits([cleared])).answers).toEqual({})
  })

  it('ignores a field id without a row', async () => {
    const moved = { fieldId: '6.1.1', editType: 'instance_moved', newValue: { '6.1': 0 } }
    expect((await rebuildFromEdits([added, moved])).answers['6.1.1']).toEqual([{ _index: 1, '6.1.1.1': { value: 'Partij' } }])
  })
})

describe('rebuildState — instance_removed', () => {
  it('removes a single element and deletes the empty parent array (length === 0 branch)', async () => {
    const initial = { answers: { '2.1': [{ _index: 0, '2.1.1': { value: 'gone' } }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1[0]', editType: 'instance_removed', newValue: null },
    ])
    expect(result.answers['2.1']).toBeUndefined()
  })

  it('removes one element but keeps the array when others remain (length !== 0 branch)', async () => {
    const initial = { answers: { '2.1': [{ _index: 0 }, { _index: 1 }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1[0]', editType: 'instance_removed', newValue: null },
    ])
    expect(result.answers['2.1']).toEqual([{ _index: 1 }])
  })

  // The edit of a removed row carries the answers the row held.
  it('drops the answers of the removed row wherever they are, and only those', async () => {
    const initial = {
      answers: {
        '1.1': { value: 'plain' },
        '2.1': [{ _index: 1 }],
        '2.10': [{ _index: 0, '2.1.1': { value: 'first row, in another group' }, '2.10.1': { value: 'another group' } }],
        '2.1.1[0]': { value: 'first row' },
        '2.1.2[0]': { value: 'first row too' },
        '2.1.3[0]': { value: 'not named by the edit' },
        '2.1.1[3]': { value: 'another row' },
      },
    }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      {
        fieldId: '2.1[0]',
        editType: 'instance_removed',
        oldValue: { '2.1.1': { value: 'first row' }, '2.1.2': { value: 'first row too' } },
        newValue: null,
      },
    ])
    expect(result.answers).toEqual({
      '1.1': { value: 'plain' },
      '2.1': [{ _index: 1 }],
      '2.10': [{ _index: 0, '2.10.1': { value: 'another group' } }],
      '2.1.3[0]': { value: 'not named by the edit' },
      '2.1.1[3]': { value: 'another row' },
    })
  })

  it('drops the loose answers of a removed row that never was in an array', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1.1[0]', editType: 'answer_change', newValue: { value: 'first row' } },
      { fieldId: '2.1[0]', editType: 'instance_removed', oldValue: { '2.1.1': { value: 'first row' } }, newValue: null },
    ])
    expect(result.answers).toEqual({})
  })

  // The rebuild puts an answer in the row of the nearest group it knows at
  // that moment. For a group inside a group that can be the row of the outer
  // one, which the answer does not go with.
  it('keeps an answer that an earlier edit left in the removed row and the edit does not name', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '6.1[1]', editType: 'instance_added', newValue: { '6.1.2': { value: 'of the outer row' } } },
      { fieldId: '6.1.1.3[1]', editType: 'answer_change', newValue: { value: 'of the inner group' } },
      { fieldId: '6.1[1]', editType: 'instance_removed', oldValue: { '6.1.2': { value: 'of the outer row' } }, newValue: null },
    ])
    expect(result.answers).toEqual({ '6.1.1.3[1]': { value: 'of the inner group' } })
  })

  it('breaks early when there are no answers at all (!state.answers true)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1[0]', editType: 'instance_removed', newValue: null },
    ])
    expect(result.answers).toBeUndefined()
  })

  it('is a no-op when the field id has no [index] suffix (removeMatch null)', async () => {
    const initial = { answers: { '2.1': [{ _index: 0 }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1', editType: 'instance_removed', newValue: null },
    ])
    expect(result.answers['2.1']).toEqual([{ _index: 0 }])
  })

  it('is a no-op when the parent key is not an array (Array.isArray false)', async () => {
    const initial = { answers: { '2.1': { notAnArray: true } } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1[0]', editType: 'instance_removed', newValue: null },
    ])
    expect(result.answers['2.1']).toEqual({ notAnArray: true })
  })
})

describe('rebuildState — legacy and unknown edit types', () => {
  it('ignores task_instance_add and task_instance_remove (legacy break cases)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '1.1', editType: 'answer_change', newValue: { value: 'kept' } },
      { fieldId: '2.1.3[1]', editType: 'task_instance_add', newValue: { value: 'E-mailadres' } },
      { fieldId: '2.1.3[1]', editType: 'task_instance_remove', newValue: null },
    ])
    expect(result.answers['1.1']).toEqual({ value: 'kept' })
    expect(result.answers['2.1.3[1]']).toBeUndefined()
  })
})

describe('rebuildState — parseFieldKey', () => {
  it('parses a URN field id without an index', async () => {
    const result = await rebuildFromEdits([
      { fieldId: 'urn:nl:dpia:3.0?=task_id=2.1.3', editType: 'answer_change', newValue: { value: 'urn' } },
    ])
    expect(result.answers['2.1.3']).toEqual({ value: 'urn' })
  })

  it('parses a URN field id with a task_index into a grouped key', async () => {
    const initial = { answers: { '2.1': [{ _index: 0 }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      {
        fieldId: 'urn:nl:dpia:3.0?=task_id=2.1.1&task_index=0',
        editType: 'answer_change',
        newValue: { value: 'urn-indexed' },
      },
    ])
    const el = result.answers['2.1'].find((e: any) => e._index === 0)
    expect(el['2.1.1']).toEqual({ value: 'urn-indexed' })
  })

  it('returns null and skips the edit for a malformed URN (if (!key) continue)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '1.1', editType: 'answer_change', newValue: { value: 'before' } },
      { fieldId: 'urn:not-a-valid-urn', editType: 'answer_change', newValue: { value: 'ignored' } },
    ])
    expect(result.answers['1.1']).toEqual({ value: 'before' })
    expect(Object.keys(result.answers)).toEqual(['1.1'])
  })

  it('strips the dpia. legacy prefix from a dot-format field id', async () => {
    const result = await rebuildFromEdits([
      { fieldId: 'dpia.2.1.3', editType: 'answer_change', newValue: { value: 'dpia-dot' } },
    ])
    expect(result.answers['2.1.3']).toEqual({ value: 'dpia-dot' })
  })

  it('strips the prescan. legacy prefix from a dot-format field id', async () => {
    const result = await rebuildFromEdits([
      { fieldId: 'prescan.3.1', editType: 'answer_change', newValue: { value: 'prescan-dot' } },
    ])
    expect(result.answers['3.1']).toEqual({ value: 'prescan-dot' })
  })

  it('keeps a plain key unchanged (no urn / dpia / prescan prefix)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '4.2', editType: 'answer_change', newValue: { value: 'plain' } },
    ])
    expect(result.answers['4.2']).toEqual({ value: 'plain' })
  })
})

describe('rebuildState — findGroupedParent', () => {
  it('returns null for a single-segment child id (loop never runs)', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '9[0]', editType: 'answer_change', newValue: { value: 'single-seg' } },
    ])
    expect(result.answers['9[0]']).toEqual({ value: 'single-seg' })
  })

  it('finds a grandparent array when the immediate parent is not an array (loop iterates down)', async () => {
    const initial = { answers: { '2.1': [{ _index: 0 }] } }
    const result = await rebuildFromEdits([
      { fieldId: '__initial__', editType: 'initial_state', newValue: initial },
      { fieldId: '2.1.4.5[0]', editType: 'answer_change', newValue: { value: 'deep' } },
    ])
    const el = result.answers['2.1'].find((e: any) => e._index === 0)
    expect(el['2.1.4.5']).toEqual({ value: 'deep' })
  })
})


// The edits of one save carry one time, so their order is not in the rows.
// Each test hands them over in the order that gives another result.
describe('rebuildState, the edits of one save', () => {
  it('replays a row that went before the answer that outlives it', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1.1[1]', editType: 'answer_change', newValue: { value: 'outlives the row' } },
      { fieldId: '2.1[1]', editType: 'instance_removed', oldValue: { '2.1.1': { value: 'old' } }, newValue: null },
    ], { oneSave: true })
    expect(result.answers).toEqual({ '2.1.1[1]': { value: 'outlives the row' } })
  })

  it('replays a row that came before an answer of it', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1.1[1]', editType: 'answer_change', newValue: { value: 'changed in the same save' } },
      { fieldId: '2.1[1]', editType: 'instance_added', newValue: { '2.1.1': { value: 'came with the row' } } },
    ], { oneSave: true })
    expect(result.answers).toEqual({ '2.1': [{ _index: 1, '2.1.1': { value: 'changed in the same save' } }] })
  })

  it('replays a row that went before a row that came', async () => {
    const result = await rebuildFromEdits([
      { fieldId: '2.1[1]', editType: 'instance_added', newValue: { '2.1.2': { value: 'new row' } } },
      { fieldId: '2.1[1]', editType: 'instance_removed', oldValue: { '2.1.2': { value: 'new row' } }, newValue: null },
    ], { oneSave: true })
    expect(result.answers).toEqual({ '2.1': [{ _index: 1, '2.1.2': { value: 'new row' } }] })
  })

  // A save from before answers were compared by their id can name an answer
  // twice: for the place that lost it and for the place that got it.
  it('keeps the answer a row came with when the same save empties the loose key that held it', async () => {
    const result = await rebuildFromSaves([
      [{ fieldId: '5.1.1[0]', editType: 'answer_change', newValue: { value: 'twee' } }],
      [{ fieldId: '5.1[1]', editType: 'instance_added', newValue: null }],
      [
        { fieldId: '5.1.1[0]', editType: 'answer_change', newValue: null },
        { fieldId: '5.1[0]', editType: 'instance_added', newValue: { '5.1.1': { value: 'twee' } } },
      ],
    ])
    expect(result.answers).toEqual({ '5.1': [{ _index: 0, '5.1.1': { value: 'twee' } }, { _index: 1 }] })
  })

  it.each([
    ['the value first', [{ value: 'in its row' }, null]],
    ['the value last', [null, { value: 'in its row' }]],
  ])('keeps the value a save gave an answer when it also empties another place that held it: %s', async (_name, values) => {
    const result = await rebuildFromSaves([
      [{ fieldId: '', editType: 'initial_state', newValue: { answers: { '2.1': [{ _index: 1 }], '2.1.1[1]': { value: 'loose' } } } }],
      values.map(newValue => ({ fieldId: '2.1.1[1]', editType: 'answer_change', newValue })),
    ])
    expect(result.answers).toEqual({ '2.1': [{ _index: 1, '2.1.1': { value: 'in its row' } }] })
  })

  it('takes the answer away when a later save does, of the same version or of another one', async () => {
    const came = { fieldId: '5.1[1]', editType: 'instance_added', newValue: { '5.1.1': { value: 'came with the row' } } }
    const went = { fieldId: '5.1.1[1]', editType: 'answer_change', newValue: null }
    expect((await rebuildFromSaves([[came], [went]])).answers).toEqual({ '5.1': [{ _index: 1 }] })

    // Two versions can carry one time. They are two saves all the same.
    const instance = await createAssessment(projectId, user.id, {})
    const at = new Date(2024, 0, 1)
    await addEdit(await addVersion(instance.id, 1), came.fieldId, came.editType, came.newValue, at)
    await addEdit(await addVersion(instance.id, 2), went.fieldId, went.editType, went.newValue, at)
    expect((await rebuildState(instance.id, 2) as any).answers).toEqual({ '5.1': [{ _index: 1 }] })
  })

  it('ranks the edit types as the query orders them', () => {
    expect(['answer_change', 'instance_added', 'section_complete', 'instance_removed', 'initial_state']
      .sort((a, b) => replayRank(a) - replayRank(b)))
      .toEqual(['instance_removed', 'instance_added', 'answer_change', 'section_complete', 'initial_state'])
  })
})

describe('replaySave', () => {
  const edit = (fieldId: string, editType: string, oldValue: unknown, newValue: unknown) => ({ fieldId, editType, oldValue, newValue })

  // A save in which rows take the key of a plain answer records the going of
  // that answer too, and the rows of a save are replayed before its answers.
  it('leaves the rows that took a key alone when the plain answer under that key goes', () => {
    const after: any = replaySave({ answers: { '2.1': { value: 'plain' } } }, [
      edit('2.1', 'answer_change', { value: 'plain' }, null),
      edit('2.1[1]', 'instance_added', null, { '2.1.1': { value: 'new' } }),
    ])
    expect(after.answers).toEqual({ '2.1': [{ _index: 1, '2.1.1': { value: 'new' } }] })
  })

  it('takes a plain answer and an array without rows away when the answer under their key goes', () => {
    const gone = [edit('2.1', 'answer_change', { value: 'plain' }, null)]
    expect((replaySave({ answers: { '2.1': { value: 'plain' } } }, gone) as any).answers).toEqual({})
    expect((replaySave({ answers: { '2.1': [] } }, gone) as any).answers).toEqual({})
    // The last row went with an edit of its own, and took the key along.
    const emptied: any = replaySave({ answers: { '2.1': [{ _index: 1 }] } }, [
      edit('2.1[1]', 'instance_removed', null, null), ...gone,
    ])
    expect(emptied.answers).toEqual({})
  })

  // The first row of a group does not go with an edit of its own. An answer
  // in it that no edit takes away is held in another place by the state that
  // was saved: in a row of an inner group, or under a loose key.
  it('keeps what the rows of a group still hold when a plain answer takes the key of the group', () => {
    const rows = { answers: { '6.1': [{ _index: 0, '6.1.1.3': { value: 'inner' }, '6.1.2': { value: 'gone' } }, { _index: 2, '6.1.2': { value: 'stays' } }] } }
    const after: any = replaySave(rows, [
      edit('6.1.2[0]', 'answer_change', { value: 'gone' }, null),
      edit('6.1', 'answer_change', null, { value: 'plain' }),
    ])
    expect(after.answers).toEqual({
      '6.1': { value: 'plain' },
      '6.1.1.3[0]': { value: 'inner' },
      '6.1.2[2]': { value: 'stays' },
    })
    expect(rows.answers['6.1']).toHaveLength(2)

    // The answer is found under its loose key by the edits that follow.
    const later: any = replaySave(after, [edit('6.1.1.3[0]', 'answer_change', { value: 'inner' }, null)])
    expect(later.answers).toEqual({ '6.1': { value: 'plain' }, '6.1.2[2]': { value: 'stays' } })
  })

  // The row of each group holds the answer whose key the next group sits
  // under, so every group gives way to what the one before it held.
  it('keeps what the rows hold when a plain answer takes the key of the first of 5,000 groups that hold each other', () => {
    const LINKS = 5000
    const answers: Record<string, unknown> = { 'k0': [{ _index: 0, k1: 'held 1' }] }
    for (let link = 1; link < LINKS; link++) answers[`k${link}[0]`] = [{ _index: 0, [`k${link + 1}`]: `held ${link + 1}` }]

    const after: any = replaySave({ answers }, [edit('k0', 'answer_change', null, { value: 'plain' })])

    expect(Object.keys(after.answers)).toHaveLength(LINKS + 1)
    expect(after.answers.k0).toEqual({ value: 'plain' })
    for (let link = 1; link <= LINKS; link++) expect(after.answers[`k${link}[0]`]).toBe(`held ${link}`)
  })

  it('replays the rows of a save before its answers, and leaves the state it was given alone', () => {
    const before = {
      metadata: { completedTasks: ['1'] },
      answers: { '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'old' } }] },
    }
    const copy = structuredClone(before)

    const after: any = replaySave(before, [
      edit('2.1.1[1]', 'answer_change', { value: 'old' }, { value: 'outlives the row' }),
      edit('completed.2', 'section_complete', false, true),
      edit('2.1[2]', 'instance_added', null, { '2.1.2': { value: 'new row' } }),
      edit('2.1[1]', 'instance_removed', { '2.1.1': { value: 'old' } }, null),
    ])

    expect(after).toEqual({
      metadata: { completedTasks: ['1', '2'] },
      answers: {
        '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'outlives the row' } }, { _index: 2, '2.1.2': { value: 'new row' } }],
      },
    })
    expect(before).toEqual(copy)
  })

  it('reads a state from before the v2 format as a rebuild of its history reads it', () => {
    const legacy = { answers: { dpia: { '0.1': { value: 'old' } } }, taskState: { dpia: { completedRootTaskIds: ['0'] } } }

    const after = replaySave(legacy, [edit('0.2', 'answer_change', null, { value: 'new' })])

    expect(after).toEqual({
      metadata: { completedTasks: ['0'] },
      answers: { '0.1': { value: 'old' }, '0.2': { value: 'new' } },
    })
  })

  it('starts again from an initial state, and leaves that state alone', () => {
    const initial = { metadata: { completedTasks: ['1'] }, answers: { '0.1': { value: 'first' }, '2.1': [{ _index: 0 }] } }
    const copy = structuredClone(initial)

    const after: any = replaySave({ answers: { '9.9': { value: 'gone' } } }, [
      edit('__initial__', 'initial_state', null, initial),
      edit('2.1.1[0]', 'answer_change', null, { value: 'in the row' }),
      edit('completed.2', 'section_complete', false, true),
    ])

    expect(after).toEqual({
      metadata: { completedTasks: ['1', '2'] },
      answers: { '0.1': { value: 'first' }, '2.1': [{ _index: 0, '2.1.1': { value: 'in the row' } }] },
    })
    expect(initial).toEqual(copy)
  })

  it('starts from nothing when the state before it is no state', () => {
    expect(replaySave(null, [edit('0.1', 'answer_change', null, { value: 'new' })])).toEqual({ answers: { '0.1': { value: 'new' } } })
  })

  it('leaves alone the edits it is given, also one that writes a group', () => {
    const edits = [
      edit('2.1', 'answer_change', null, [{ _index: 3 }]),
      edit('2.1.1[1]', 'answer_change', null, { value: 'into a row of that group' }),
    ]
    const copy = structuredClone(edits)

    const after: any = replaySave({ answers: {} }, edits)

    expect(after.answers).toEqual({ '2.1': [{ _index: 1, '2.1.1': { value: 'into a row of that group' } }, { _index: 3 }] })
    expect(edits).toEqual(copy)
  })

  // The array of a group is put in order once, at the end. A sort after every
  // row that comes gives this order as well.
  it('puts the rows that came in the order of their numbers, whatever order they came in', () => {
    const before = {
      answers: {
        '2.1': [{ _index: 7 }, { _index: 3, '2.1.1': { value: 'three' } }],
        '2.2': [{ _index: 5 }, { _index: 1 }],
      },
    }

    const after: any = replaySave(before, [
      edit('2.1[9]', 'instance_added', null, null),
      edit('2.1[0]', 'instance_added', null, { '2.1.1': { value: 'zero' } }),
      edit('2.1[5]', 'instance_added', null, null),
      edit('2.1.1[4]', 'answer_change', null, { value: 'four' }),
      edit('2.1.1[2]', 'answer_change', null, { value: 'two' }),
    ])

    expect(after.answers['2.1']).toEqual([
      { _index: 0, '2.1.1': { value: 'zero' } },
      { _index: 2, '2.1.1': { value: 'two' } },
      { _index: 3, '2.1.1': { value: 'three' } },
      { _index: 4, '2.1.1': { value: 'four' } },
      { _index: 5 },
      { _index: 7 },
      { _index: 9 },
    ])
    // No row came here, so this group keeps the order it was stored in.
    expect(after.answers['2.2']).toEqual([{ _index: 5 }, { _index: 1 }])
  })

  it('keeps rows that went out of the group for the edits that follow in the same replay', () => {
    const before = {
      answers: { '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'one' } }, { _index: 2, '2.1.1': { value: 'two' } }] },
    }

    const after: any = replaySave(before, [
      edit('2.1[1]', 'instance_removed', { '2.1.1': { value: 'one' } }, null),
      edit('2.1[2]', 'instance_removed', { '2.1.1': { value: 'two' } }, null),
      edit('2.1[1]', 'instance_added', null, { '2.1.2': { value: 'again' } }),
      edit('2.1.1[2]', 'answer_change', null, null),
    ])

    expect(after.answers).toEqual({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.2': { value: 'again' } }] })
  })

  it('takes an answer out of the rows of two groups that hold it', () => {
    const before = {
      answers: {
        '2.1': [{ _index: 1, '2.1.1.1': { value: 'outer' } }, { _index: 2 }],
        '2.1.1': [{ _index: 1, '2.1.1.1': { value: 'inner' } }, { _index: 2 }],
      },
    }

    const one: any = replaySave(before, [edit('2.1.1.1[1]', 'answer_change', null, { value: 'new' })])
    expect(one.answers).toEqual({
      '2.1': [{ _index: 1 }, { _index: 2 }],
      '2.1.1': [{ _index: 1, '2.1.1.1': { value: 'new' } }, { _index: 2 }],
    })

    // The inner row goes with the answer its edit names. The outer row keeps
    // nothing of it either: the edit names the answer, not the place.
    const two: any = replaySave(before, [edit('2.1.1[1]', 'instance_removed', { '2.1.1.1': { value: 'inner' } }, null)])
    expect(two.answers).toEqual({ '2.1': [{ _index: 1 }, { _index: 2 }], '2.1.1': [{ _index: 2 }] })

    // An answer that the edit of a row does not name stays. The copy in the
    // outer row did not count, and is not the one that is read from now on.
    const three: any = replaySave(before, [edit('2.1.1[1]', 'instance_removed', null, null)])
    expect(three.answers).toEqual({
      '2.1': [{ _index: 1 }, { _index: 2 }],
      '2.1.1': [{ _index: 2 }],
      '2.1.1.1[1]': { value: 'inner' },
    })
  })

  // A state from before a save kept one copy of every answer.
  describe('over a state that holds an answer more than once', () => {
    it('starts from the copy that counts, and leaves the state it was given alone', () => {
      const before = {
        answers: {
          '2.1.1.1[1]': { value: 'loose' },
          '2.1': [{ _index: 1, '2.1.1.1': { value: 'outer' }, '2.1.2': { value: 'own' } }],
          '2.1.1': [{ _index: 1, '2.1.1.1': { value: 'inner' } }, 'no row', { _index: 'x', '2.1.1.1': { value: 'numberless' } }],
          '0.1': { value: 'plain' },
        },
      }
      const copy = structuredClone(before)

      const after: any = replaySave(before, [])

      expect(after.answers).toEqual({
        '2.1': [{ _index: 1, '2.1.2': { value: 'own' } }],
        '2.1.1': [{ _index: 1, '2.1.1.1': { value: 'inner' } }, 'no row', { _index: 'x', '2.1.1.1': { value: 'numberless' } }],
        '0.1': { value: 'plain' },
      })
      expect(before).toEqual(copy)
    })

    it('does not move a loose copy that did not count into the rows of a group that comes', () => {
      const before = { answers: { '6.1.1.3[0]': { value: 'loose' }, '6.1': [{ _index: 0, '6.1.1.3': { value: 'counts' } }] } }

      const after: any = replaySave(before, [edit('6.1.1[1]', 'instance_added', null, null)])

      expect(after.answers).toEqual({ '6.1': [{ _index: 0, '6.1.1.3': { value: 'counts' } }], '6.1.1': [{ _index: 1 }] })
    })

    it('does not read the copy of an outer row when a plain answer takes the key of the inner group', () => {
      const before = {
        answers: {
          '6.1.1.3[0]': { value: 'loose' },
          '6.1': [{ _index: 0, '6.1.1.3': { value: 'outer' } }],
          '6.1.1': [{ _index: 0, '6.1.1.3': { value: 'counts' } }],
        },
      }

      const after: any = replaySave(before, [edit('6.1.1', 'answer_change', null, { value: 'plain' })])

      expect(after.answers).toEqual({ '6.1': [{ _index: 0 }], '6.1.1': { value: 'plain' }, '6.1.1.3[0]': { value: 'counts' } })
    })
  })

  it('does not take the number of a row from the answers an edit carries', () => {
    const after: any = replaySave({ answers: { '2.1': [{ _index: 0 }] } }, [
      edit('2.1[1]', 'instance_added', null, { _index: 8, '2.1.1': { value: 'one' } }),
    ])

    expect(after.answers).toEqual({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'one' } }] })
  })

  it('leaves alone what is in a group without being a row with a number', () => {
    const before = { answers: { '2.1': [null, { '2.1.1': { value: 'no number' } }, { _index: '1', '2.1.1': { value: 'a text' } }, { _index: 1 }] } }

    const after: any = replaySave(before, [
      edit('2.1.1[1]', 'answer_change', null, { value: 'new' }),
      edit('2.2[0]', 'instance_added', null, null),
    ])

    expect(after.answers['2.1']).toEqual([
      null,
      { '2.1.1': { value: 'no number' } },
      { _index: '1', '2.1.1': { value: 'a text' } },
      { _index: 1, '2.1.1': { value: 'new' } },
    ])
  })

  // Rows under the key that an answer of a row has when it is held loose are
  // a group of their own. Only an import or a call of the API makes them.
  describe('over rows under the key of an answer of a row', () => {
    it('leaves the rows where they are when the group above them comes', () => {
      const before = { answers: { '2.1.1[1]': [{ _index: 4 }, { _index: 2 }] } }

      const after: any = replaySave(before, [
        edit('2.1.1[1][3]', 'instance_added', null, null),
        edit('2.1[1]', 'instance_added', null, null),
      ])

      expect(after.answers).toEqual({ '2.1.1[1]': [{ _index: 2 }, { _index: 3 }, { _index: 4 }], '2.1': [{ _index: 1 }] })
    })

    it('leaves the rows alone when the answer that had their key goes', () => {
      const after: any = replaySave({ answers: { '2.1.1[1]': { value: 'los' } } }, [
        edit('2.1.1[1]', 'answer_change', { value: 'los' }, null),
        edit('2.1.1[1][1]', 'instance_added', null, { '2.1.1.1': { value: 'in de rij' } }),
      ])
      expect(after.answers).toEqual({ '2.1.1[1]': [{ _index: 1, '2.1.1.1': { value: 'in de rij' } }] })
    })

    it('moves the answer that had their key into its row when no edit takes it away', () => {
      const before = { answers: { '2.1': [{ _index: 1 }], '2.1.1[1]': { value: 'stays' } } }
      const after: any = replaySave(before, [edit('2.1.1[1][2]', 'instance_added', null, null)])
      expect(after.answers).toEqual({ '2.1': [{ _index: 1, '2.1.1': { value: 'stays' } }], '2.1.1[1]': [{ _index: 2 }] })
    })

    it('leaves the rows alone when the answer is written into its row, with an edit of its own or with that row', () => {
      const before = { answers: { '2.1': [{ _index: 0 }], '2.1.1[1]': [{ _index: 2, '2.1.1.1': { value: 'x' } }] } }
      const rows = [{ _index: 2, '2.1.1.1': { value: 'x' } }]

      const written: any = replaySave(before, [edit('2.1.1[1]', 'answer_change', null, { value: 'b' })])
      expect(written.answers).toEqual({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'b' } }], '2.1.1[1]': rows })

      const came: any = replaySave(before, [edit('2.1[1]', 'instance_added', null, { '2.1.1': { value: 'b' } })])
      expect(came.answers).toEqual({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'b' } }], '2.1.1[1]': rows })
    })

    // The group above goes, and its row held the answer that now needs the key.
    it('gives the key to the answer when a plain answer takes the key of the group above, and keeps what the rows held', () => {
      const before = { answers: { '2.1': [{ _index: 1, '2.1.1': { value: 'a' } }], '2.1.1[1]': [{ _index: 2, '2.1.1.1': { value: 'c' } }] } }
      const after: any = replaySave(before, [edit('2.1', 'answer_change', null, { value: 'plain' })])
      expect(after.answers).toEqual({ '2.1': { value: 'plain' }, '2.1.1[1]': { value: 'a' }, '2.1.1.1[2]': { value: 'c' } })
    })
  })

  it('takes an array without rows away that stood under the key of an answer, when that answer is written into its row', () => {
    const before = { answers: { '2.1': [{ _index: 1 }], '2.1.1[1]': [] } }
    const after: any = replaySave(before, [edit('2.1.1[1]', 'answer_change', null, { value: 'b' })])
    expect(after.answers).toEqual({ '2.1': [{ _index: 1, '2.1.1': { value: 'b' } }] })
  })

  it('moves an array without rows that stood under the key of an answer into its row', () => {
    const before = { answers: { '2.1.1[1]': ['b', 'a'] } }
    const after: any = replaySave(before, [edit('2.1[1]', 'instance_added', null, null)])
    expect(after.answers).toEqual({ '2.1': [{ _index: 1, '2.1.1': ['b', 'a'] }] })
  })

  it('leaves a loose answer where it is when a nearer group than the one that comes holds its rows', () => {
    const before = { answers: { '2.1.1': [{ _index: 0 }], '2.1.1.1[1]': { value: 'of the inner group' }, '2.1.2[1]': { value: 'of the outer group' } } }

    const after: any = replaySave(before, [edit('2.1[0]', 'instance_added', null, null)])

    expect(after.answers).toEqual({
      '2.1.1': [{ _index: 0 }],
      '2.1.1.1[1]': { value: 'of the inner group' },
      '2.1': [{ _index: 0 }, { _index: 1, '2.1.2': { value: 'of the outer group' } }],
    })
  })

  it('gives a row the later of two loose answers that are written differently', () => {
    const before = { answers: { '2.1.1[1]': { value: 'first key' }, '2.1.1[01]': { value: 'second key' } } }

    const after: any = replaySave(before, [edit('2.1[0]', 'instance_added', null, null)])

    expect(after.answers).toEqual({ '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'second key' } }] })
  })

  it('takes every row of a number out of a group that holds the number twice, and keeps what the first one held', () => {
    const before = {
      answers: { '2.1': [{ _index: 0 }, { _index: 1, '2.1.1': { value: 'first' } }, { _index: 1, '2.1.1': { value: 'second' }, '2.1.2': { value: 'only here' } }] },
    }

    const written: any = replaySave(before, [edit('2.1.1[1]', 'answer_change', null, { value: 'new' })])
    expect(written.answers['2.1']).toEqual([{ _index: 0 }, { _index: 1, '2.1.1': { value: 'new' } }, { _index: 1, '2.1.2': { value: 'only here' } }])

    const removed: any = replaySave(before, [edit('2.1[1]', 'instance_removed', null, null)])
    expect(removed.answers).toEqual({ '2.1': [{ _index: 0 }], '2.1.1[1]': { value: 'first' } })
  })

  it('gives null when the replay takes more steps than it may', () => {
    const before = { metadata: { completedTasks: ['1', '2'] }, answers: { '0.1': { value: 'a' }, '2.1': [{ _index: 0, '2.1.1': { value: 'b' } }] } }
    const edits = [edit('0.1', 'answer_change', { value: 'a' }, { value: 'c' })]

    // Two completed sections, two keys, the two keys of the row, the edit and its write.
    expect(replaySave(before, edits, 8)).toEqual({ ...before, answers: { ...before.answers, '0.1': { value: 'c' } } })
    expect(replaySave(before, edits, 7)).toBeNull()
  })

  it('counts the sections it scans', () => {
    const completed = Array.from({ length: 500 }, (_, index) => `1.${index}`)
    expect(replaySave({ metadata: { completedTasks: completed } }, [
      edit('completed.a', 'section_complete', false, true),
      edit('completed.b', 'section_complete', false, true),
    ], 1000)).toBeNull()
  })

  // The deepest task id in the forms has 5 segments and the longest has 30
  // characters. An id far beyond that is not taken apart to look for a group.
  it('looks for no group above a task id with more segments or characters than the forms have', () => {
    const before = { answers: { '2.1': [{ _index: 0 }] } }
    const segments = (count: number) => `2.1.${Array.from({ length: count - 2 }, () => 'a').join('.')}`
    const long = `2.1.${'a'.repeat(253)}`

    const after: any = replaySave(before, [
      edit(`${segments(32)}[0]`, 'answer_change', null, { value: 'as deep as it may be' }),
      edit(`${segments(33)}[0]`, 'answer_change', null, { value: 'too deep' }),
      edit(`${long.slice(0, 256)}[0]`, 'answer_change', null, { value: 'as long as it may be' }),
      edit(`${long}[0]`, 'answer_change', null, { value: 'too long' }),
    ])

    expect(after.answers).toEqual({
      '2.1': [{ _index: 0, [segments(32)]: { value: 'as deep as it may be' }, [long.slice(0, 256)]: { value: 'as long as it may be' } }],
      [`${segments(33)}[0]`]: { value: 'too deep' },
      [`${long}[0]`]: { value: 'too long' },
    })
  })

  it('takes a number of steps that does not grow with the depth of a task id beyond the forms', () => {
    const deep = `2.1.${Array.from({ length: 5000 }, () => 'a').join('.')}`
    const edits = Array.from({ length: 100 }, (_, index) => edit(`${deep}[${index}]`, 'answer_change', null, { value: 'x' }))

    // Per edit: the edit, the answer it takes out of every place, and the key it writes.
    expect(replaySave({ answers: { '2.1': [{ _index: 0 }] } }, edits, 400)).not.toBeNull()
  })

  it('passes on what goes wrong in a replay', () => {
    expect(() => replaySave({ metadata: 'no metadata' }, [edit('completed.1', 'section_complete', false, true)])).toThrow(TypeError)
  })
})
