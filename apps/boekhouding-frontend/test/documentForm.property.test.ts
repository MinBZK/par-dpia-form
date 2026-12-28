/**
 * Two people in the same form, who do anything in any order while the network
 * does what it likes. A form of which nobody is in a field shows what a load of
 * its document would show. At the end both hold what the server has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FormType, taskIsOfTaskType, type FlatTask } from '@overheid-assessment/core'
import { answerAddress, instanceAddress, orphansOf, parseAnswerAddress, stateFromDoc } from '@overheid-assessment/sync'
import { questionnaireFor } from '../../boekhouding-backend/src/documents/questions'
import { Rows } from '../../boekhouding-backend/src/documents/rows'
import { rowOf } from '../../boekhouding-backend/src/documents/workingDocument'
import { versionContent, versionHash } from '../../boekhouding-backend/src/utils/versionHash'
import { assessments } from '../src/api'
import { COMPOSITION_SETTLES_MS } from '../src/documents/bindEditor'
import { closeTabs, openTab, stopTheClock, type DocumentTab } from './helpers/documentTab'
import { DocumentServer } from './helpers/documentServer'
import { answer, dpiaState, iamaState } from './helpers/editorTab'

const network = vi.hoisted(() => ({ server: null as unknown as DocumentServer }))
vi.mock('../src/documents/transport', async (original) => ({
  ...(await original<object>()),
  createTransport: (id: string) => network.server.transport(id),
}))

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

function randomFrom(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
  const below = (end: number) => Math.floor(next() * end)
  return { below, chance: (part: number) => next() < part, of: <Item>(items: readonly Item[]): Item => items[below(items.length)] }
}

type Random = ReturnType<typeof randomFrom>

const IMAGE = 'data:image/png;base64,'
const WORDS = ['ja', 'nee', 'gegevens', 'é', '🙂', 'regel\nregel', 'nul\0nul', 'half\ud83d']

function valueFor(task: FlatTask, random: Random): unknown {
  if (task.type.includes('image')) return random.of([null, { data: `${IMAGE}${random.below(9)}`, title: random.of(WORDS) }])
  return random.of([null, '', random.of(WORDS), `${random.of(WORDS)} ${random.of(WORDS)}`, [random.of(WORDS), random.of(WORDS)], []])
}

/** The editor that somebody has open, and what is under way in it. */
const open = new WeakMap<DocumentTab, { text: string; isComposing: boolean; followsFrom: number } & ReturnType<DocumentTab['edit']>>()

/** Opens an editor, types in it, or puts a letter together. Colleagues do the same, and the editor goes on. */
function write(tab: DocumentTab, texts: string[], random: Random): string {
  const held = open.get(tab)
  if (held === undefined || !texts.includes(held.text) || random.chance(0.2)) {
    held?.release()
    const text = random.of(texts)
    open.set(tab, { text, isComposing: false, followsFrom: 0, ...tab.edit(text) })
    return `opened ${text}`
  }
  const { editor, text } = held
  if (random.chance(0.3)) {
    held.isComposing = !held.isComposing
    held.followsFrom = Date.now() + COMPOSITION_SETTLES_MS
    editor.dispatchEvent(new Event(held.isComposing ? 'compositionstart' : 'compositionend'))
    return `composes in ${text}: ${held.isComposing}`
  }
  const [at, word] = [random.below(editor.value.length + 1), random.of(WORDS)]
  editor.type(word, at, random.chance(0.8) ? at : editor.value.length)
  tab.set(text, 'past the editor')
  return `typed ${JSON.stringify(word)} at ${at} in ${text}`
}

/** What a person does in a form. */
async function act(tab: DocumentTab, random: Random): Promise<string> {
  const { taskStore, form } = tab
  const tasks = taskStore.flatTasks[form]
  const instances = Object.values(taskStore.taskInstances[form])
  const questions = instances.filter(({ taskId }) => !taskIsOfTaskType(tasks[taskId], 'task_group'))
  const inRows = questions.filter(({ id }) => id.includes('['))
  const { id, taskId } = random.of(random.chance(0.7) ? inRows : questions)
  const isText = taskIsOfTaskType(tasks[taskId], 'open_text')

  switch (random.below(8)) {
    case 0:
    case 1:
      tab.set(id, isText ? random.of(WORDS) : valueFor(tasks[taskId], random))
      return `${id} = ${JSON.stringify(tab.valueOf(id))}`
    case 2:
      return write(tab, questions.filter((question) => taskIsOfTaskType(tasks[question.taskId], 'open_text')).map((text) => text.id), random)
    case 3: {
      const key = random.of(Object.keys(tab.answers()))
      if (key !== undefined) tab.answerStore.removeAnswer(key)
      return `removed ${key}`
    }
    case 4:
      taskStore.toggleCompleteForTaskId(random.of(taskStore.rootTaskIds[form]))
      return 'completed'
    case 5: {
      const group = random.of(tab.groups())
      const parent = random.of(taskStore.getInstancesForTask(group.parentId!))
      if (parent === undefined) return 'no parent'
      void tab.addRow(group.id, parent.id).catch(() => null)
      return `asked for a row in ${group.id} of ${parent.id}`
    }
    default: {
      const rows = tab.groups().flatMap((group) => taskStore.getInstancesForTask(group.id))
        .filter((row) => taskStore.getInstanceIdsForTask(row.taskId, row.parentInstanceId!).length > 1)
      if (rows.length === 0) return 'no row'
      const row = random.of(rows)
      tab.removeRow(row.id)
      return `removed row ${row.id}`
    }
  }
}

/** The document does not have the rows yet that follow the second one. */
const FOLLOWED = '3.1[1]'
const WITHOUT_FOLLOWING = dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }] })

/**
 * Somebody without a connection writes in a row and in the ones that follow
 * it. A colleague removes that row, and the document is built anew before the
 * first one is back.
 */
async function removeMeanwhile(server: DocumentServer, tabs: DocumentTab[], random: Random): Promise<string> {
  const [away, other] = random.chance(0.5) ? tabs : [...tabs].reverse()
  const { taskStore, form } = away
  server.tab(away.id).isOnline = false
  server.disconnect(away.id)
  const questions = Object.values(taskStore.taskInstances[form])
    .filter(({ id, taskId }) => id.endsWith('[1]') && !taskIsOfTaskType(taskStore.flatTasks[form][taskId], 'task_group'))
  const written = Array.from({ length: 1 + random.below(6) }, () => random.of(questions).id)
  for (const id of written) {
    away.set(id, random.of(WORDS))
    await pass(random.of([1, 800]))
  }
  other.removeRow(FOLLOWED)
  await pass(3_000)
  server.rebuild()
  server.tab(away.id).isOnline = true
  window.dispatchEvent(new Event('online'))
  return `${FOLLOWED} went while ${away.id} wrote in ${written.join(', ')}, and the document was built anew`
}

function interfere(server: DocumentServer, tabs: DocumentTab[], random: Random): string {
  const { id } = random.of(tabs)
  switch (random.below(8)) {
    case 0:
      server.tab(id).isOnline = !server.tab(id).isOnline
      if (server.tab(id).isOnline) window.dispatchEvent(new Event('online'))
      return `${id} online: ${server.tab(id).isOnline}`
    case 1:
      if (server.live(id).state.value === 'connected') server.disconnect(id)
      else server.connect(id)
      return `${id} ${server.live(id).state.value}`
    case 2:
      server.holdsBack = !server.holdsBack
      while (!server.holdsBack && server.carry());
      return `holds back: ${server.holdsBack}`
    case 3:
      if (server.holdsBack) return 'nothing'
      server.rebuild()
      return 'built anew'
    case 4: {
      const key = server.state.metadata.urn.includes('iama') ? '1.1.1' : '3.1[0]/3.1.1'
      server.answer(key, `saved at revision ${server.revision}`, !key.includes('['))
      return `the ordinary way: ${key}`
    }
    default:
      for (let count = random.below(6); count > 0; count--) server.carry()
      return 'carried'
  }
}

/**
 * Whether an answer stands in a row that went because of the row around it. The
 * server leaves it there, and a form then shows it in the first row that it has.
 */
function hasAnswerInGoneRow({ doc, state }: DocumentServer): boolean {
  const rows = new Rows(doc, questionnaireFor(state.metadata.urn)!)
  const addresses = Object.entries(stateFromDoc(doc).answers).flatMap(([key, held]) =>
    Array.isArray(held)
      ? held.flatMap(({ _index, ...answers }) => Object.keys(answers).map((child) => answerAddress(child, { group: key, index: _index })))
      : [key])
  return addresses.map(rowOf).some((row) => row !== null && !rows.takesAnswers(row.group, row.index))
}

/** An answer of a row that went, to a question that is a row itself: it stands in the row around it, which stays. */
function hasAnswerOfGoneRow({ doc, taskStore, form }: DocumentTab): boolean {
  const rows = [...doc().getMap('instances').keys()]
  return [...doc().getMap('answers').keys()].some((address) => {
    const { key, group, index } = parseAnswerAddress(address)!
    return group !== undefined && taskStore.flatTasks[form][key]?.repeatable
      && !rows.includes(instanceAddress(key, index)) && rows.some((row) => row.startsWith(`${key}[`))
  })
}

let server: DocumentServer
beforeEach(() => {
  stopTheClock()
  sessionStorage.clear()
})
afterEach(() => {
  closeTabs()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const FORMS = [
  {
    form: FormType.IAMA,
    seeds: [1, 2, 3, 4],
    state: iamaState({
      '1.1.1': answer('Al ingevuld'),
      '1.actiepunten.tekst': [{ _index: 0 }, { _index: 2 }],
      '1.actiepunten.tekst[2]': answer('Een actie'),
    }),
  },
  {
    form: FormType.DPIA,
    seeds: [5, 6, 23, 25],
    state: dpiaState({
      '0': answer('Al ingevuld'),
      '3.1': [{ _index: 0, '3.1.1': answer('A') }, { _index: 1, '3.1.1': answer('B') }],
      '6.1.1': [{ _index: 0, '6.1.1.1': answer('x') }, { _index: 1, '6.1.1.1': answer('y'), '6.1': 0 }],
    }),
  },
]

describe.each(FORMS)('two people in a $form', { timeout: 60_000 }, ({ form, state, seeds }) => {
  it.each(seeds)('end with the same answers (%i)', async (seed) => {
    const random = randomFrom(seed)
    const beginsAway = form === FormType.DPIA && random.chance(0.3)
    server = new DocumentServer(beginsAway ? WITHOUT_FOLLOWING : state)
    network.server = server
    const tabs = [
      await openTab(server, 'a1:sam', form, () => pass(5)),
      await openTab(server, 'a1:noor', form, () => pass(5)),
    ]
    if (seed % 2 === 0) tabs.forEach(({ id }) => server.connect(id))
    const steps: string[] = []
    const check = (tab: DocumentTab) => {
      const told = [tab.id, ...steps].join('\n')
      expect(tab.shown(), told).toEqual(tab.loaded())
      const held = open.get(tab)
      const isShown = held && tab.taskStore.getInstanceById(held.text) !== null
      if (isShown && !held.isComposing && Date.now() >= held.followsFrom) expect(held.editor.value, told).toBe(tab.valueOf(held.text) ?? '')
    }

    if (beginsAway) steps.push(await removeMeanwhile(server, tabs, random))
    for (let step = 0; step < 60; step++) {
      const tab = random.of(tabs)
      steps.push(random.chance(0.3) ? interfere(server, tabs, random) : `${tab.id}: ${await act(tab, random)}`)
      await pass(random.of([0, 1, 120, 800, 3_000]))
      // Who still types in a short text sees their own until they leave the field.
      for (const tab of tabs.filter(() => random.chance(0.7))) {
        tab.persistence.leftField()
        // What somebody wrote in a row that is being removed is out of the form before it is out of the document.
        if (orphansOf(tab.doc()).length === 0 && !hasAnswerOfGoneRow(tab)) check(tab)
      }
    }

    for (const tab of tabs) {
      const held = open.get(tab)
      if (held?.isComposing) held.editor.dispatchEvent(new Event('compositionend'))
      if (held) held.isComposing = false
    }
    // Nothing is left on its way, and everybody asks for what the other did last.
    const settle = async () => {
      for (let round = 0; round < 3; round++) {
        tabs.forEach((tab) => tab.persistence.sync.retrySaveNow())
        await pass(20_000)
      }
    }
    server.holdsBack = false
    while (server.carry());
    tabs.forEach(({ id }) => { server.tab(id).isOnline = true })
    window.dispatchEvent(new Event('online'))
    await settle()

    // How the client puts an update together is not up to the form, and then it writes the work again.
    expect(server.refusals.filter((refusal) => /^update-refused: (?!items)/.test(refusal))).toEqual([])
    for (const tab of tabs) {
      check(tab)
      expect(tab.persistence.status.value).toMatchObject({ saved: true, stopped: null })
      expect(stateFromDoc(tab.doc()).answers).toEqual(stateFromDoc(server.doc).answers)
      expect(tab.left().filter(({ why }) => !/intussen|verbergt/.test(why))).toEqual([])
    }
    // An export names a version when that holds what the form shows.
    let sent: unknown
    vi.spyOn(assessments, 'closeVersion').mockImplementation(async (_id, content) => {
      sent = content
      const stateMatches = versionHash(content) === server.hash
      return { version: stateMatches ? 1 : null, contentHash: server.hash, currentVersion: server.revision, stateMatches }
    })
    const exportOf = async (tab: DocumentTab) => {
      const exported = tab.persistence.sync.versionForExport(new AbortController().signal, () => {})
      await pass(5_000)
      const found = await exported
      const hasNoVersion = 'reason' in found && found.reason === 'none' && hasAnswerInGoneRow(server)
      if (!hasNoVersion) expect(found).toEqual({ stamp: { version: 1, versionHash: server.hash } })
    }
    for (const tab of tabs) await exportOf(tab)
    await settle()
    for (const tab of tabs) {
      check(tab)
      if (hasAnswerInGoneRow(server)) continue
      // Without the rows that the form shows by itself and that wait for somebody to write in them.
      await exportOf(tab)
      expect(versionContent(sent as object)).toEqual(tab.contentOfDocument())
    }
  })
})
