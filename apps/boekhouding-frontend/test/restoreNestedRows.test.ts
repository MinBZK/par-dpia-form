/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import {
  FormType, applyStateToStores, rebuildRepeatableInstances, useAnswerStore, useSchemaStore, useTaskStore,
} from '@overheid-assessment/core'
// The edits as the server records them, not as a test imagines them.
import { diffStates } from '../../boekhouding-backend/src/utils/diffStates'

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
const api = vi.hoisted(() => ({
  get: vi.fn(), versions: vi.fn(), version: vi.fn(), versionEdits: vi.fn(), update: vi.fn(),
}))
vi.mock('../src/api', () => ({ assessments: api }))

import VersionHistory from '../src/views/VersionHistory.vue'
import DPIA from '../../../sources/generated/DPIA.json'
import PreScanDPIA from '../../../sources/generated/PreScanDPIA.json'
import IAMA from '../../../sources/generated/IAMA.json'

const DIFF_TOGGLE = '.version-col--nr nldd-icon-button'

type Answers = Record<string, unknown>
const text = (value: string) => ({ value, lastEditedAt: '2026-12-01T00:00:00.000Z' })
const state = (answers: Answers) => ({ metadata: { urn: 'urn:nl:dpia:3.0', createdAt: '2026-01-01' }, answers })

const processings = [{ _index: 0, '3.1.1': text('A') }, { _index: 1, '3.1.1': text('B') }]
const partyA = { _index: 0, '6.1.1.1': text('partij A') }
const partyB = { _index: 1, '6.1.1.1': text('partij B') }
const extraPartyB = { _index: 2, '6.1': 1, '6.1.1.1': text('partij B2') }
const purposeA = { _index: 0, '5.1.1': text('doel A') }
const purposeB = { _index: 1, '5.1.1': text('doel B') }
const interestA = { _index: 0, '7.1.1': text('belang A') }
const interestB = { _index: 1, '7.1.1': text('belang B') }
const interestB2 = { _index: 2, '7.1.1': text('belang B2') }
const extraInterestB = { _index: 3, '7.1.1': text('nog een belang B') }
const extraPurposeB = { _index: 2, '5.1.1': text('doel B2') }

const complete: Answers = {
  '3.1': processings,
  '5.1': [purposeA, purposeB, extraPurposeB],
  '5.1.1': [{ _index: 0 }, { _index: 1 }, { _index: 2, '5.1': 1 }],
  '6.1.1': [partyA, partyB, extraPartyB],
  // 7.1 has a row per party, so the interests of B are under two of them.
  '7.1': [interestA, interestB, interestB2, extraInterestB],
  '7.1.1': [{ _index: 0 }, { _index: 1 }, { _index: 2 }, { _index: 3, '7.1': 1 }],
}
const withoutExtraRows: Answers = {
  '3.1': processings,
  '5.1': [purposeA, purposeB],
  '5.1.1': [{ _index: 0 }, { _index: 1 }],
  '6.1.1': [partyA, partyB],
  '7.1': [interestA, interestB],
  '7.1.1': [{ _index: 0 }, { _index: 1 }],
}
const withoutB: Answers = { '3.1': [processings[0]], '5.1': [purposeA], '6.1.1': [partyA], '7.1': [interestA] }

/** What the form shows after opening these answers: per processing its purposes and parties, per party its interests. */
function opened(answers: Answers) {
  setActivePinia(createPinia())
  useSchemaStore().init({ preScan: PreScanDPIA, dpia: DPIA, iama: IAMA } as never)
  const tasks = useTaskStore()
  const store = useAnswerStore()
  tasks.setActiveNamespace(FormType.DPIA)
  store.setActiveNamespace(FormType.DPIA)
  tasks.init(DPIA.tasks as never, true)
  applyStateToStores(state(answers) as never, tasks, store)
  rebuildRepeatableInstances(tasks, store, answers as never)

  const under = (nestedId: string, answerId: string) => Object.fromEntries(
    tasks.getInstanceIdsForTask(nestedId.slice(0, -2)).map(parent => [parent, tasks.getInstancesForTask(nestedId)
      .filter(({ parentInstanceId }) => parentInstanceId === parent)
      .map(({ id }) => store.answers[FormType.DPIA][id.replace(nestedId, answerId)]?.value ?? '')]))
  return { ...under('5.1.1', '5.1.1'), ...under('6.1.1', '6.1.1.1'), ...under('7.1.1', '7.1.1') }
}

let dialogText = ''

/** Restore one change of the version that went from `before` to `after`, on top of `now`. */
async function restore(label: string, before: Answers, after: Answers, now = after) {
  setActivePinia(createPinia())
  api.get.mockResolvedValue({ role: 'owner', projectId: 'p', currentVersion: 9, state: state(now) })
  api.versions.mockResolvedValue({ items: [{ id: 'v', version: 5, previousVersion: 4, createdByName: 'Sam', createdAt: '2026-12-01', updatedAt: '2026-12-01' }], total: 1 })
  api.version.mockResolvedValue({ state: state(after) })
  api.versionEdits.mockResolvedValue(diffStates(state(before), state(after), 'u'))
  api.update.mockResolvedValue({})

  const wrapper = mount(VersionHistory, { props: { assessmentId: 'a' } })
  await vi.waitFor(() => expect(wrapper.find(DIFF_TOGGLE).exists()).toBe(true), 2000)
  await wrapper.find(DIFF_TOGGLE).trigger('click')
  await flushPromises()
  const row = wrapper.findAll('.diff-row').find(el => el.text().includes(label))
  expect(row, wrapper.text()).toBeDefined()
  await row!.findAll('nldd-menu-item').find(el => el.attributes('text') === 'Herstel dit antwoord')!.trigger('select')
  const dialog = wrapper.findAll('nldd-modal-dialog').find(el => el.attributes('text')?.includes('Antwoord herstellen'))!
  dialogText = dialog.text()
  await dialog.findAll('nldd-button').find(el => el.attributes('text') === 'Herstellen')!.trigger('click')
  await flushPromises()
  return api.update.mock.calls[0]?.[1].answers as Answers | undefined
}

describe('restoring rows inside a processing', () => {
  const alert = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('alert', alert)
  })

  const all = opened(complete)

  it('starts from a form with two purposes and two parties under B', () => {
    expect(all).toEqual({
      '5.1[0]': ['doel A'], '5.1[1]': ['doel B', 'doel B2'],
      '6.1[0]': ['partij A'], '6.1[1]': ['partij B', 'partij B2'],
      '7.1[0]': ['belang A'], '7.1[1]': ['belang B', 'nog een belang B'], '7.1[2]': ['belang B2'],
    })
  })

  it('puts a deleted party back under its own processing', async () => {
    const saved = await restore('partij B2', complete, withoutExtraRows)
    expect(opened(saved!)['6.1[1]']).toEqual(['partij B', 'partij B2'])
    expect(dialogText).not.toContain('verdwijnen')
  })

  it('puts a deleted interest back under its own party', async () => {
    const without = { ...complete, '7.1': [interestA, interestB, interestB2], '7.1.1': [{ _index: 0 }, { _index: 1 }, { _index: 2 }] }
    const saved = await restore('nog een belang B', complete, without)
    expect(opened(saved!)).toEqual(all)
    expect(api.version).not.toHaveBeenCalled()
  })

  it('puts a deleted purpose back under its own processing', async () => {
    const saved = await restore('doel B2', complete, withoutExtraRows)
    expect(opened(saved!)).toMatchObject({ '5.1[0]': ['doel A'], '5.1[1]': ['doel B', 'doel B2'] })
  })

  it('puts back an answer of a party that was deleted later', async () => {
    const before = { ...complete, '6.1.1': [partyA, partyB, { ...extraPartyB, '6.1.1.1': text('eerder') }] }
    const saved = await restore('eerder', before, complete, withoutExtraRows)
    expect(opened(saved!)).toMatchObject({ '6.1[0]': ['partij A'], '6.1[1]': ['partij B', 'eerder'] })
  })

  it('takes the rows of a processing along when its adding is undone', async () => {
    const saved = await restore('#2', { ...complete, '3.1': [processings[0]] }, complete)
    expect(opened(saved!)).toEqual({ '5.1[0]': ['doel A'], '6.1[0]': ['partij A'], '7.1[0]': ['belang A'] })
    expect(dialogText).toContain('verdwijnen ook de antwoorden')
  })

  it('leaves a party of another processing where it is when a row with its number goes', async () => {
    const rows = [...processings, { _index: 2, '3.1.1': text('C') }]
    const before = { ...complete, '3.1': rows, '6.1': [{ _index: 0 }, { _index: 1 }] }
    const after = { ...before, '6.1': [...before['6.1'], { _index: 2 }] }
    const saved = await restore('#3', before, after)
    expect(saved!['6.1']).toEqual(before['6.1'])
    expect(opened(saved!)['6.1[1]']).toEqual(['partij B', 'partij B2'])
  })

  it('refuses a party whose processing is gone', async () => {
    expect(await restore('partij B2', complete, withoutExtraRows, withoutB)).toBeUndefined()
    expect(alert).toHaveBeenCalledWith(expect.stringContaining('Herstel dat onderdeel eerst'))
  })
})
