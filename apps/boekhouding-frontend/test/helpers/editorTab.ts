/**
 * An editor in a tab of its own: the stores, the persistence that saves them,
 * and what the form does around those. Several can be open at the same time.
 */
import { vi } from 'vitest'
import { createPinia, getActivePinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, watch } from 'vue'
import {
  applyStateToStores, buildOutputData, exportToMarkdown, FormType, OUTPUT_SCHEMA_URL, rebuildRepeatableInstances, shouldShowTask,
  useAnswerStore, useSchemaStore, useTaskDependencies, useTaskStore, type AssessmentState,
} from '@overheid-assessment/core'
import { collectDeletedInstances } from '../../../../packages/assessment-core/src/utils/impactedAnswers'
import preScan from '../../../../sources/generated/PreScanDPIA.json'
import dpia from '../../../../sources/generated/DPIA.json'
import iama from '../../../../sources/generated/IAMA.json'
import { createApiPersistence } from '../../src/ApiPersistence'
import { save, server, type State } from './assessmentServer'

export const answer = (value: unknown) => ({ value, lastEditedAt: '2026-11-25T09:00:00.000Z' })

const stateOf = (definition: { urn: string; version: string }) => (answers: State = {}): State => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { createdAt: '2026-11-25T09:00:00.000Z', urn: `${definition.urn}:${definition.version}` },
  answers,
})
export const dpiaState = stateOf(dpia)
export const iamaState = stateOf(iama)
export const preScanState = stateOf(preScan)

// An editor that stays open keeps its clocks, and a save of it would land on
// the server of the next test.
const open = new Set<{ close: () => void }>()
export function closeEditors() {
  for (const tab of open) tab.close()
}

export type EditorTab = Awaited<ReturnType<typeof openEditor>>

// The stores of a form, and how a load fills them.
export function storesOf(form: FormType) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const schemaStore = useSchemaStore()
  schemaStore.init({ preScan: preScan as any, dpia: dpia as any, iama: iama as any })
  const taskStore = useTaskStore()
  const answerStore = useAnswerStore()
  taskStore.setActiveNamespace(form)
  answerStore.setActiveNamespace(form)
  const { syncInstances } = useTaskDependencies()

  const fill = (state: AssessmentState | null) => {
    taskStore.init(schemaStore.getSchema(form)!.tasks)
    if (state) {
      applyStateToStores(state, taskStore, answerStore)
      rebuildRepeatableInstances(taskStore, answerStore, state.answers)
    }
    syncInstances.value()
  }
  return { pinia, taskStore, answerStore, syncInstances, fill }
}
type Stores = Pick<ReturnType<typeof storesOf>, 'taskStore' | 'answerStore'>

// The text of the Markdown export, which reads the stores before it returns.
function markdownOf({ taskStore, answerStore }: Stores): Promise<string> {
  let text = Promise.resolve('')
  const spies = [
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      text = (blob as Blob).text()
      return 'blob:mock'
    }),
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {}),
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}),
  ]
  const written = exportToMarkdown(taskStore, answerStore)
  for (const spy of spies) spy.mockRestore()
  return written.then(() => text)
}

// The Markdown export of someone who loads this state and does nothing else.
export function markdownAfterLoad(form: FormType, state: State): Promise<string> {
  const active = getActivePinia()
  const loaded = storesOf(form)
  loaded.fill(JSON.parse(JSON.stringify(state)))
  const text = markdownOf(loaded)
  setActivePinia(active)
  return text
}

// Two tabs do not share their session storage, where edits are kept by the id
// of the assessment. The server here has only one assessment, whatever the id.
export async function openEditor(form: FormType = FormType.IAMA, { id = 'a1', startAt = '1.1' } = {}) {
  const { pinia, taskStore, answerStore, syncInstances, fill } = storesOf(form)
  const persistence = createApiPersistence(id)
  const saved = await persistence.loadAppState(form)
  setActivePinia(pinia)
  fill(saved)
  persistence.snapshotBaseline!()
  const watchers = effectScope()
  const teardown = watchers.run(() => persistence.setupWatchers()) as () => void
  const { sync, conflictState } = persistence

  // As the form does after every change: the rows that follow other rows.
  watchers.run(() => watch([() => answerStore.answers, () => taskStore.taskInstances], () => syncInstances.value(), { deep: true }))
  const settle = async () => {
    await nextTick()
    await nextTick()
  }
  const sectionOf = (fieldId: string) => taskStore.getRootTaskId(fieldId)
  const inSection = (fieldId: string) => { taskStore.currentRootTaskId[form] = sectionOf(fieldId) }

  const tab = {
    form, pinia, persistence, sync, conflictState, taskStore, answerStore, settle, sectionOf, inSection,
    answers: () => answerStore.answers[form],
    // Whether the form, and so a file, shows this question.
    isShown: (key: string) => {
      const instance = taskStore.getInstanceById(key)
      return !!instance && shouldShowTask(instance.taskId, key, taskStore, answerStore)
    },
    type: async (key: string, value: string) => {
      answerStore.setAnswer(key, value)
      await settle()
    },
    addRow: async (group: string, parent?: string) => {
      const row = taskStore.addRepeatableTaskInstance(group, parent ?? taskStore.flatTasks[form][group].parentId!)
      await settle()
      return row
    },
    removeRow: async (row: string) => {
      answerStore.removeAnswerForInstances(collectDeletedInstances(row, taskStore))
      taskStore.removeRepeatableTaskInstance(row)
      await settle()
    },
    // What the JSON export of this tab writes.
    json: () => buildOutputData(taskStore, answerStore),
    markdown: () => markdownOf({ taskStore, answerStore }),
    search: new AbortController(),
    tookOver: vi.fn(),
    exportVersion: () => sync.versionForExport(tab.search.signal, tab.tookOver),
    close: () => {
      open.delete(tab)
      watchers.stop()
      teardown()
    },
  }
  open.add(tab)
  inSection(startAt)
  return tab
}

// What a colleague does in a tab of their own, up to and with the save.
export async function colleagueIn(form: FormType, work: (tab: EditorTab) => Promise<unknown>, back?: EditorTab) {
  const theirs = await openEditor(form, { id: 'a2' })
  await work(theirs)
  await theirs.persistence.saveAppState()
  theirs.close()
  if (back) setActivePinia(back.pinia)
}

// A colleague's save of answers by their key, or of any other change to what is stored.
export function colleagueSaves(change: Record<string, string> | ((answers: State) => void)) {
  const state = JSON.parse(JSON.stringify(server.state))
  if (typeof change === 'function') change(state.answers)
  else for (const [key, value] of Object.entries(change)) state.answers[key] = answer(value)
  save(state)
}
