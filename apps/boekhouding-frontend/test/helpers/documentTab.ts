/**
 * A form that saves through the document, in a tab of its own: the stores, the
 * persistence, and what the form does around those. The test has the server.
 */
import { createHash } from 'node:crypto'
import { vi } from 'vitest'
import { setActivePinia } from 'pinia'
import { effectScope, nextTick, watch } from 'vue'
import { hasInstanceMapping, parseInstanceId, type AssessmentState, type FormType } from '@overheid-assessment/core'
import { stateFromDoc } from '@overheid-assessment/sync'
import { collectDeletedInstances } from '../../../../packages/assessment-core/src/utils/impactedAnswers'
import { versionContent } from '../../../boekhouding-backend/src/utils/versionHash'
import { createDocPersistence } from '../../src/documents/docPersistence'
import { useLeftAnswers } from '../../src/documents/leftAnswers'
import { useEditorStores } from '../../src/editorStores'
import type { DocumentServer } from './documentServer'
import { storesOf } from './editorTab'
import { FakeEditor } from './fakeEditor'

/** A clock that only the test moves. The digest answers at once too: the real one does when it is ready. */
export function stopTheClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_algorithm, text) =>
    Uint8Array.from(createHash('sha256').update(text as Uint8Array).digest()).buffer)
}

const open = new Set<DocumentTab>()
export function closeTabs() {
  for (const tab of open) tab.close()
  const { items, remove } = useLeftAnswers()
  for (const { id } of items.value) remove(id)
}

export type DocumentTab = Awaited<ReturnType<typeof openTab>>

type Stores = Pick<ReturnType<typeof storesOf>, 'taskStore' | 'answerStore'>

/** The rows that a load makes up under a number that is taken: a form asks the server for those. */
function madeUpRows({ taskStore, answerStore }: Stores, form: FormType, state: AssessmentState): string[] {
  const tasks = taskStore.flatTasks[form]
  return Object.values(taskStore.taskInstances[form]).filter(({ id, taskId, parentInstanceId }) => {
    if (!tasks[taskId].repeatable || !tasks[tasks[taskId].parentId!]?.repeatable) return false
    const { index } = parseInstanceId(id)
    const rows = state.answers[taskId]
    const isStored = Array.isArray(rows) && rows.some(({ _index }) => _index === index)
    const isAnswered = [taskId, ...tasks[taskId].childrenIds].some((question) => `${question}[${index}]` in answerStore.answers[form])
    return index !== parseInstanceId(parentInstanceId!).index && !isStored && !isAnswered
  }).map(({ id }) => id)
}

const contentOf = ({ taskStore, answerStore }: Stores, form: FormType) => ({
  answers: Object.fromEntries(Object.entries(answerStore.answers[form]).map(([key, { value }]) => [key, value])),
  completed: [...taskStore.completedRootTaskIds[form]].sort(),
  rows: Object.fromEntries(Object.values(taskStore.taskInstances[form]).map((row) => [row.id, row.parentInstanceId])),
})

export async function openTab(server: DocumentServer, id: string, form: FormType, wait: () => Promise<unknown> = nextTick) {
  const { pinia, taskStore, answerStore, syncInstances, fill } = storesOf(form)
  const [tell, onOtherAnswer, onForbidden] = [vi.fn(), vi.fn(), vi.fn()]
  const rights = { mayWrite: true }
  const persistence = createDocPersistence({
    assessmentId: id, userId: server.tab(id).user, form, live: server.live(id), loaded: { name: 'Toets', state: server.state }, tell, onOtherAnswer,
    mayWrite: () => rights.mayWrite, onForbidden,
  })
  const opening = persistence.open()
  await wait()
  const reason = await opening
  if (reason !== null) throw new Error(`The document did not open: ${reason}`)
  setActivePinia(pinia)
  const stores = useEditorStores(id, form)
  fill(persistence.loadAppState())
  persistence.snapshotBaseline()
  const scope = effectScope()
  const teardown = scope.run(() => {
    // As the form does after every change: the rows that follow other rows come from the document.
    const { isOwnChange } = persistence.hostWrites
    watch([() => answerStore.answers, () => taskStore.taskInstances], () => syncInstances.value(!isOwnChange!()), { deep: true })
    return persistence.setupWatchers()
  })!

  const doc = () => persistence.doc
  const tab = {
    id, form, persistence, taskStore, answerStore, tell, onOtherAnswer, onForbidden, rights,
    doc,
    /** What this tab has on the list of answers that are not stored. */
    left: () => useLeftAnswers().items.value.filter(({ assessmentId }) => assessmentId === id),
    answers: () => answerStore.answers[form],
    valueOf: (key: string) => answerStore.answers[form][key]?.value,
    set: (key: string, value: any) => answerStore.setAnswer(key, value),
    rowsOf: (group: string) => taskStore.getInstanceIdsForTask(group),
    /** The groups that somebody can add a row to, each with the rows that it can go in. */
    groups: () => Object.values(taskStore.flatTasks[form]).filter((task) => task.repeatable && !hasInstanceMapping(task)),
    addRow: async (group: string, parent?: string) => {
      setActivePinia(pinia)
      return persistence.hostWrites.requestRow!(group, parent)
    },
    /** An editor for a question, as the form gives it. */
    edit: (instanceId: string, editor = new FakeEditor()) => {
      setActivePinia(pinia)
      return { editor, release: persistence.hostWrites.bindText!(editor.asElement, instanceId) }
    },
    removeRow: (row: string) => {
      answerStore.removeAnswerForInstances(collectDeletedInstances(row, taskStore))
      taskStore.removeRepeatableTaskInstance(row)
      void nextTick(() => syncInstances.value())
    },
    /** What the form shows, and what it would show after a load of its document. */
    shown: () => contentOf({ taskStore, answerStore }, form),
    loaded: () => {
      const state = stateFromDoc(doc()) as unknown as AssessmentState
      const fresh = storesOf(form)
      fresh.fill(JSON.parse(JSON.stringify(state)))
      for (const row of madeUpRows(fresh, form, state)) fresh.taskStore.removeRepeatableTaskInstance(row)
      fresh.syncInstances.value()
      setActivePinia(pinia)
      return contentOf(fresh, form)
    },
    /** What a save of the whole form would store. */
    state: () => stores.buildApiState(),
    contentOfStores: () => versionContent(stores.buildApiState()),
    contentOfDocument: () => versionContent(stateFromDoc(doc())),
    close: () => {
      open.delete(tab)
      scope.stop()
      teardown()
    },
  }
  open.add(tab)
  return tab
}
