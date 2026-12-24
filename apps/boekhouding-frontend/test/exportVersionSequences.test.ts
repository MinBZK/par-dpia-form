/**
 * @vitest-environment jsdom
 *
 * A file with the number of a version it does not hold, or an export without
 * a number for people who did nothing out of the ordinary: so far each of
 * those came from ordinary steps in an order nobody had written a test for.
 * Here two people take such steps, each in a tab of their own, in orders drawn
 * from a seed. Every file that names a version is held against that version.
 *
 * More sequences, or one seed again: EXPORT_SEQUENCES=2000, EXPORT_SEED=417.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setActivePinia } from 'pinia'
import { FormType, parseInstanceId, type VersionStamp } from '@overheid-assessment/core'
import { isParentLink } from '../../boekhouding-backend/src/utils/answersById'
import { canonicalJson } from '../../boekhouding-backend/src/utils/canonicalJson'
import { versionContent, versionHash } from '../../boekhouding-backend/src/utils/versionHash'

vi.mock('../src/api', () => import('./helpers/assessmentServer'))

import { save, server, serverHolds, SessionExpiredError, type State } from './helpers/assessmentServer'
import { answer, closeEditors, dpiaState, iamaState, markdownAfterLoad, openEditor, type EditorTab } from './helpers/editorTab'

const SEQUENCES = Number(process.env.EXPORT_SEQUENCES ?? 10)
const FIRST_SEED = Number(process.env.EXPORT_SEED ?? 1)
const STEPS = 30
const EXPORT_LIMIT_MS = 5_000

type Group = { id: string; child: string }
type Questions = {
  plain: string[]
  // A question, and the one that only shows when the first is answered with yes.
  conditional: [string, string][]
  groups: Group[]
  // Groups and fields that repeat inside the row of another.
  inner: Group[]
}
const group = (id: string, child = id): Group => ({ id, child })

// The first two lists have no question and no group in common.
const QUESTIONS: Partial<Record<FormType, { start: State; mine: Questions; theirs: Questions }>> = {
  [FormType.DPIA]: {
    start: dpiaState({ '3.1': [{ _index: 0, '3.1.1': answer('Verwerking') }] }),
    mine: {
      plain: ['0', '1.1', '3.2'],
      conditional: [['2.1.6', '2.1.7'], ['15.1.1', '15.1.2']],
      groups: [group('2.1', '2.1.1'), group('3.1', '3.1.1')],
      inner: [group('5.1.1'), group('6.1.1', '6.1.1.1'), group('8.1.1', '8.1.1.1')],
    },
    theirs: {
      plain: ['4', '16.2'],
      conditional: [['15.2.1', '15.2.2']],
      groups: [group('16.1', '16.1.1'), group('19.1', '19.1.1')],
      inner: [],
    },
  },
  [FormType.IAMA]: {
    start: iamaState(),
    mine: {
      plain: ['1.1.1', '2.1.2'],
      conditional: [['1.3.2', '1.3.4']],
      groups: [group('1.actiepunten.tekst')],
      inner: [],
    },
    theirs: {
      plain: ['1.1.2', '3.1.1'],
      conditional: [],
      groups: [group('2.actiepunten.tekst'), group('3.actiepunten.tekst')],
      inner: [],
    },
  },
}
const together = (a: Questions, b: Questions): Questions => ({
  plain: [...a.plain, ...b.plain],
  conditional: [...a.conditional, ...b.conditional],
  groups: [...a.groups, ...b.groups],
  inner: [...a.inner, ...b.inner],
})

// mulberry32
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TOKEN = /TOK\d+K/g
const tokensIn = (text: string) => [...new Set(text.match(TOKEN))].sort()

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
async function until<T>(work: Promise<T>): Promise<T> {
  let done = false
  work.then(() => { done = true }, () => { done = true })
  while (!done) await vi.advanceTimersByTimeAsync(10)
  return work
}

// The rows of the groups the steps use, and the row each of them is in. Every
// group has its first row without anyone adding it.
function rowsOf(state: State, form: FormType): string[] {
  const { mine, theirs } = QUESTIONS[form]!
  return [...mine.groups, ...mine.inner, ...theirs.groups].flatMap(({ id }) =>
    (Array.isArray(state.answers[id]) ? state.answers[id] : []).flatMap((row: State) => {
      const parent = Object.entries(row).find(([key, value]) => isParentLink(id, key, value))
      return row._index === 0 && !parent ? [] : [`${id}[${row._index}]${parent ? ` in ${parent[0]}[${parent[1]}]` : ''}`]
    })).sort()
}
function rowsShown(tab: EditorTab): string[] {
  const { mine, theirs } = QUESTIONS[tab.form]!
  return [...mine.groups, ...mine.inner, ...theirs.groups].flatMap(({ id }) =>
    tab.taskStore.getInstanceIdsForTask(id).filter((row) => parseInstanceId(row).index !== 0)).sort()
}

// Everything in which the files of a tab differ from the version they name.
async function differences(tab: EditorTab, stamp: VersionStamp): Promise<string[]> {
  setActivePinia(tab.pinia)
  const json = tab.json()
  const rows = rowsShown(tab)
  const markdown = tab.markdown()

  const state = server.closed.get(stamp.version)
  if (!state || versionHash(state) !== stamp.versionHash) return ['the stamp is not that of a version the server closed']
  const version = versionContent(state)
  const file = versionContent(json)
  // The one exception: no file has the answer to a question that is not shown.
  // Of those the JSON file keeps what has no place in the form at all, and
  // then someone who loads this version does not see it either.
  const notShown = Object.keys(version.answers).filter((key) => !tab.isShown(key))
  const visible = Object.fromEntries(Object.entries(version.answers).filter(([key]) => key in file.answers || !notShown.includes(key)))
  const inMarkdown = notShown.length > 0 ? await markdownAfterLoad(tab.form, state) : JSON.stringify(version.answers)

  const compared: [string, unknown, unknown][] = [
    ['content', notShown.length > 0 ? null : versionHash(json), notShown.length > 0 ? null : stamp.versionHash],
    ['form', file.urn, version.urn],
    ['completed sections', file.completedTasks, version.completedTasks],
    ['answers', file.answers, visible],
    ['rows', rowsOf(json, tab.form), rowsOf(state, tab.form)],
    ['rows shown', rows, rowsOf(state, tab.form).map((row) => row.split(' in ')[0]).filter((row) => !row.endsWith('[0]')).sort()],
    ['Markdown', tokensIn(await markdown), tokensIn(inMarkdown)],
  ]
  return compared
    .filter(([, here, there]) => canonicalJson(here) !== canonicalJson(there))
    .map(([what, here, there]) => `${what}: the file has ${canonicalJson(here)} and version ${stamp.version} has ${canonicalJson(there)}`)
}

type Seen = { exports: number; stamps: number; reasons: Record<string, number>; wrong: string[] }

function count(seen: Seen, reason: string) {
  seen.reasons[reason] = (seen.reasons[reason] ?? 0) + 1
}

// Someone with the form open, and what they can do in it. A load puts an empty
// row back where the last row inside another one was removed, and no version
// has that row. `removesAll` says whether they do that too.
async function person(form: FormType, id: string, questions: Questions, random: () => number, token: () => string, removesAll = true) {
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]
  let tab = await until(openEditor(form, { id }))
  let exporting = false
  let reloading = false
  // What they typed last in every question that is still there.
  const typed = new Map<string, string>()

  const goTo = (key: string) => {
    if (tab.sectionOf(key) === tab.taskStore.currentRootTaskId[form]) return
    tab.persistence.flushSave!()
    tab.inSection(key)
    if (tab.sync.hasDeferredChanges()) tab.sync.applyDeferredOnNavigate()
  }
  const type = async (key: string, value = token()) => {
    if (!tab.isShown(key)) return
    goTo(key)
    typed.set(key, value)
    await tab.type(key, value)
  }
  const rowsHere = (groupId: string) => tab.taskStore.getInstanceIdsForTask(groupId)
  const siblings = (row: string) => {
    const { taskId, parentInstanceId } = tab.taskStore.getInstanceById(row)!
    return tab.taskStore.getInstanceIdsForTask(taskId, parentInstanceId!)
  }
  const inRow = (row: string, child: string) => `${child}[${parseInstanceId(row).index}]`
  const parentOf = (groupId: string) => tab.taskStore.flatTasks[form][groupId].parentId!

  const fills = ({ id, child }: Group) => {
    const rows = rowsHere(id)
    return rows.length > 0 ? type(inRow(pick(rows), child)) : undefined
  }
  const adds = async ({ id }: Group) => {
    const parents = tab.taskStore.getInstanceIdsForTask(parentOf(id))
    if (parents.length === 0) return
    goTo(id)
    await tab.addRow(id, pick(parents))
  }
  const removes = async ({ id }: Group) => {
    const rows = rowsHere(id).filter((row) => removesAll || siblings(row).length > 1)
    if (rows.length === 0) return
    goTo(id)
    const before = Object.keys(tab.answers())
    await tab.removeRow(pick(rows))
    for (const key of before) if (!(key in tab.answers())) typed.delete(key)
  }
  const answersYesOrNo = ([question]: [string, string]) => {
    const keys = tab.taskStore.getInstanceIdsForTask(question)
    return keys.length > 0 ? type(pick(keys), pick(['true', 'false'])) : undefined
  }
  const fillsWhatFollows = ([, follower]: [string, string]) => {
    const keys = tab.taskStore.getInstanceIdsForTask(follower)
    return keys.length > 0 ? type(pick(keys)) : undefined
  }
  const completes = async () => {
    const question = pick(questions.plain)
    goTo(question)
    tab.taskStore.toggleCompleteForTaskId(tab.sectionOf(question))
    await tab.settle()
  }

  const work: (() => unknown)[] = [
    () => type(pick(questions.plain)), () => type(pick(questions.plain)), completes,
    () => goTo(pick(questions.plain)),
    ...questions.conditional.flatMap((pair) => [() => answersYesOrNo(pair), () => fillsWhatFollows(pair)]),
    ...[...questions.groups, ...questions.inner].flatMap((item) => [() => fills(item), () => fills(item), () => adds(item), () => removes(item)]),
  ]

  const me = {
    typed,
    get tab() { return tab },
    works: async () => {
      // A conflict is in front of the form until there is a choice, and a page
      // that is still loading has no form.
      if (tab.conflictState.active || reloading) return
      setActivePinia(tab.pinia)
      await pick(work)()
    },
    chooses: (own = random() < 0.5) => {
      if (!tab.conflictState.active) return
      tab.conflictState.resolve(new Map(tab.conflictState.fields.map((field) => [field.fieldId, own ? 'mine' : 'theirs'] as const)))
    },
    polls: () => {
      if (server.revision === tab.sync.knownVersion.value) return
      void tab.sync.handleRemoteChange(tab.taskStore.currentRootTaskId[form]).catch(() => {})
    },
    takesOver: () => { void tab.sync.applyDeferredChanges() },
    // The browser warns someone who leaves with an edit that was not sent yet.
    reloads: async (heedsTheWarning = false) => {
      tab.persistence.flushSave!()
      while (heedsTheWarning && tab.sync.hasUnsavedChanges.value) await vi.advanceTimersByTimeAsync(100)
      tab.close()
      exporting = false
      reloading = true
      tab = await until(openEditor(form, { id }))
      reloading = false
    },
    exports: async (seen: Seen, where: string, limit = EXPORT_LIMIT_MS) => {
      if (exporting) return 'busy'
      exporting = true
      const here = tab
      const search = new AbortController()
      const timer = setTimeout(() => {
        search.abort()
        exporting = false
      }, limit)
      const found = await here.sync.versionForExport(search.signal, () => {})
      if (search.signal.aborted || reloading || here !== tab) return 'stopped'
      clearTimeout(timer)
      exporting = false
      seen.exports++
      if ('reason' in found) {
        count(seen, found.reason)
        return found.reason
      }
      seen.stamps++
      seen.wrong.push(...(await differences(here, found.stamp)).map((what) => `${where}: ${what}`))
      return 'stamp'
    },
  }
  return me
}
type Person = Awaited<ReturnType<typeof person>>

// Nothing more happens, and everybody has what the server has.
async function comesToRest(people: Person[], where: string, seen: Seen) {
  Object.assign(server, {
    failPut: null, failGet: null, failClose: null, loseAnswer: false, afterPut: null, duringClose: null, delay: () => wait(10),
  })
  for (let round = 0; round < 4; round++) {
    for (const one of people) {
      one.chooses(true)
      one.polls()
    }
    await vi.advanceTimersByTimeAsync(60_000)
    for (const one of people) one.takesOver()
    await vi.advanceTimersByTimeAsync(10_000)
  }
  for (const { tab } of people) {
    if (tab.conflictState.active) seen.wrong.push(`${where}: a conflict keeps coming back`)
    if (tab.sync.hasUnsavedChanges.value) seen.wrong.push(`${where}: an edit is never sent`)
    if (tab.sync.knownVersion.value !== server.revision) seen.wrong.push(`${where}: a tab stays behind`)
  }
}

const pickFrom = (random: () => number) => <T>(items: T[]): T => items[Math.floor(random() * items.length)]

function setUp(seed: number, answers: State = {}) {
  const form = seed % 2 ? FormType.DPIA : FormType.IAMA
  const questions = QUESTIONS[form]!
  const random = seeded(seed)
  let tokens = 0
  serverHolds({ ...questions.start, answers: { ...questions.start.answers, ...answers } })
  return { form, questions, random, pick: pickFrom(random), token: () => `TOK${++tokens}K` }
}

beforeEach(() => {
  vi.useFakeTimers()
  for (const method of ['error', 'warn', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => {})
})

afterEach(() => {
  closeEditors()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function runs(sequence: (seed: number, seen: Seen) => Promise<void>): Promise<Seen> {
  const seen: Seen = { exports: 0, stamps: 0, reasons: {}, wrong: [] }
  for (let seed = FIRST_SEED; seed < FIRST_SEED + SEQUENCES; seed++) {
    sessionStorage.clear()
    await sequence(seed, seen)
    closeEditors()
    vi.clearAllTimers()
    vi.clearAllMocks()
  }
  if (process.env.EXPORT_SEQUENCES) process.stdout.write(`${JSON.stringify({ sequences: SEQUENCES, ...seen, wrong: seen.wrong.length })}\n`)
  return seen
}

describe('two people who work in the same assessment', () => {
  // Each in questions of their own, and the server answers.
  async function apart(seed: number, seen: Seen) {
    // With something in the form that stays: what is all gone at once comes back
    // with the next save of a colleague.
    const { form, questions, random, pick, token } = setUp(seed, seed % 2 ? { '0': answer('Inleiding') } : { '4.1.3': answer('Besluit') })
    // A row inside another row does not come over to a tab that is open, so with
    // those the colleague reads along: a save of theirs would leave it out.
    const nested = seed % 4 === 1
    server.delay = () => wait(pick([0, 10, 80]))
    const me = await person(form, 'a1', nested ? questions.mine : { ...questions.mine, inner: [] }, random, token, false)
    const colleague = await person(form, 'a2', questions.theirs, random, token, false)
    const people = [me, colleague]

    for (let step = 0; step < STEPS; step++) {
      const one = pick([me, me, colleague])
      const chance = random()
      if (chance < 0.60) await (nested ? me : one).works()
      else if (chance < 0.66) one.polls()
      else if (chance < 0.70) one.takesOver()
      else if (chance < 0.74) await one.reloads(true)
      else if (chance < 0.78) void one.exports(seen, `seed ${seed}, step ${step}`, pick([0, 30, 200]))
      else {
        const where = `seed ${seed}, step ${step}`
        // One thing more while the export is busy.
        if (random() < 0.4) setTimeout(() => { void (nested ? me : pick(people)).works() }, pick([0, 20, 60, 150]))
        let outcome = await until(one.exports(seen, where))
        // Another save can pass while the page loads, and then it takes one more.
        for (let again = 0; nested && one === colleague && outcome === 'reload' && again < 3; again++) {
          await one.reloads(true)
          outcome = await until(one.exports(seen, where))
        }
        if (outcome !== 'stamp' && outcome !== 'busy') seen.wrong.push(`${where}: an export without a version for ${one === me ? 'me' : 'the colleague'}, ${outcome}`)
      }
      await vi.advanceTimersByTimeAsync(pick([0, 20, 200, 600, 3_000]))
      if (people.some(({ tab }) => tab.conflictState.active)) seen.wrong.push(`seed ${seed}, step ${step}: a conflict about nothing`)
    }

    await comesToRest(people, `seed ${seed}, at the end`, seen)
    const { answers } = versionContent(server.state)
    for (const { typed } of people) {
      for (const [key, value] of typed) {
        if (answers[key] !== value) seen.wrong.push(`seed ${seed}: ${value} in ${key} is lost, the server has ${answers[key]}`)
      }
    }
  }

  it('get a version for every export, and lose nothing', async () => {
    const seen = await runs(apart)

    expect(seen.wrong.slice(0, 10)).toEqual([])
    expect(seen.stamps).toBeGreaterThan(SEQUENCES)
  }, 60_000 + SEQUENCES * 2_000)
})

describe('two people in the same questions, with a server that is slow, fails and forgets the session', () => {
  async function anything(seed: number, seen: Seen) {
    const { form, questions, random, pick, token } = setUp(seed)
    const all = together(questions.mine, questions.theirs)
    server.delay = () => wait(pick([0, 0, 20, 200, 1_500, 4_000]))
    const me = await person(form, 'a1', all, random, token)
    const colleague = await person(form, 'a2', all, random, token)
    const people = [me, colleague]

    const restores = () => {
      const versions = [...server.closed.values()]
      if (versions.length > 0) save(pick(versions))
    }
    const fault = () => pick([
      () => { server.failPut = server.failPut ? null : () => new TypeError('Failed to fetch') },
      () => { server.failGet = server.failGet ? null : () => new TypeError('Failed to fetch') },
      () => { server.failClose = server.failClose ? null : () => new TypeError('Failed to fetch') },
      () => { server.loseAnswer = true },
    ])()
    let expired = false
    const session = async () => {
      expired = !expired
      const over = expired ? () => new SessionExpiredError() : null
      Object.assign(server, { failPut: over, failGet: over, failClose: over })
      // Signing in again loads the page again.
      if (!expired) for (const one of people) await one.reloads()
    }

    for (let step = 0; step < STEPS; step++) {
      const one = pick([me, me, colleague])
      const chance = random()
      if (chance < 0.45) await one.works()
      else if (chance < 0.52) one.polls()
      else if (chance < 0.57) one.takesOver()
      else if (chance < 0.63) one.chooses()
      else if (chance < 0.66) await one.reloads()
      else if (chance < 0.68) restores()
      else if (chance < 0.72) fault()
      else if (chance < 0.73) await session()
      // Something happens at the very moment that a save or a version is stored.
      else if (chance < 0.78) server.afterPut = () => pick(people).works()
      else if (chance < 0.83) server.duringClose = () => pick(people).works()
      else void one.exports(seen, `seed ${seed}, step ${step}`, pick([EXPORT_LIMIT_MS, EXPORT_LIMIT_MS, 300]))
      await vi.advanceTimersByTimeAsync(pick([0, 20, 200, 600, 3_000, 10_000]))
    }

    if (expired) await session()
    await comesToRest(people, `seed ${seed}, at the end`, seen)

    // The notice names the way out, and that way leads to a version.
    for (const one of people) {
      const where = `seed ${seed}, at last`
      const wayOut: Record<string, () => Promise<unknown>> = {
        reload: () => one.reloads(),
        none: async () => {
          one.tab.answers()['1.1'] = answer(token())
          await one.tab.settle()
        },
      }
      const notices: string[] = []
      let outcome = await until(one.exports(seen, where))
      while (outcome !== 'stamp' && wayOut[outcome] && !notices.includes(outcome)) {
        notices.push(outcome)
        await wayOut[outcome]()
        outcome = await until(one.exports(seen, where))
      }
      if (outcome !== 'stamp') seen.wrong.push(`${where}: ${outcome} after ${notices.join(' and ') || 'nothing'}`)
    }
  }

  it('get a file that holds what it says, and the way to a version', async () => {
    const seen = await runs(anything)

    expect(seen.wrong.slice(0, 10)).toEqual([])
    // The steps have to reach the exports that this is about: with and without a version.
    expect(seen.stamps).toBeGreaterThan(SEQUENCES / 2)
    expect(seen.exports - seen.stamps).toBeGreaterThan(SEQUENCES / 4)
  }, 60_000 + SEQUENCES * 2_000)
})
