import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { docFromState, orphansOf, readAnswer, type AssessmentState } from '@overheid-assessment/sync'
import { groupAnswers } from '../../../../packages/assessment-core/src/utils/groupedAnswers'
import { linksToParent, questionnaireFor, type Questionnaire } from '../../src/documents/questions.js'
import { stateOf } from '../helpers/savesClient.js'

interface Dependency { type: string; source?: { id: string } }
interface Task { id: string; type: string[]; repeatable?: boolean; dependencies?: Dependency[]; tasks?: Task[] }
interface Placed { task: Task; parent: Task | null; group?: string }

const sourceOf = (name: string) =>
  parse(readFileSync(new URL(`../../../../sources/${name}.yaml`, import.meta.url), 'utf-8')) as { urn: string; version: string; tasks: Task[] }

/** Every task with the nearest repeatable task around it. */
const place = (tasks: Task[], parent: Task | null = null, group?: string): Placed[] =>
  tasks.flatMap(task => [
    { task, parent, group },
    ...place(task.tasks ?? [], task, task.repeatable ? task.id : group),
  ])

const NO_QUESTION = ['task_group', 'informational']

describe.each(['dpia', 'prescan', 'iama'])('the questions of sources/%s.yaml', (name) => {
  const source = sourceOf(name)
  const placed = place(source.tasks)
  const byId = new Map(placed.map(item => [item.task.id, item]))
  const questionnaire = questionnaireFor(`${source.urn}:${source.version}`)!
  const questions = placed.filter(({ task }) => !task.type.some(type => NO_QUESTION.includes(type)))

  // What the form makes of an answer to each question, in the third row where there are rows.
  const flatTasks = Object.fromEntries(placed.map(({ task, parent }) => [
    task.id, { ...task, parentId: parent?.id ?? null, childrenIds: (task.tasks ?? []).map(({ id }) => id) },
  ]))
  const value = { value: 'x', lastEditedAt: '2026-01-01T00:00:00.000Z' }
  const addressOf = ({ task, group }: Placed) => {
    const id = group !== undefined || task.repeatable ? `${task.id}[2]` : task.id
    const state = stateOf(groupAnswers({ [id]: value } as never, flatTasks as never) as never, {}, `${source.urn}:${source.version}`)
    const doc = docFromState(state as unknown as AssessmentState, { isText: () => false })
    const candidates = [task.id, `${task.id}[2]`, `${group}[2]/${task.id}`]
    return candidates.find(address => readAnswer(doc, address) !== undefined)
  }

  it('are known at the address where the form puts their answer, with the kind they have', () => {
    expect(questions.length).toBeGreaterThan(30)
    for (const question of questions) {
      const kind = question.task.type.includes('open_text') ? 'text' : 'value'
      expect([question.task.id, questionnaire.kindAt(addressOf(question)!)]).toEqual([question.task.id, kind])
    }
  })

  it('and nowhere else', () => {
    const known = new Set(questions.map(addressOf))
    const groups = [undefined, ...questionnaire.groups.keys()]
    for (const { task } of placed) {
      for (const key of [task.id, `${task.id}[2]`]) {
        for (const group of groups) {
          const address = group === undefined ? key : `${group}[2]/${key}`
          expect([address, questionnaire.kindAt(address) !== undefined]).toEqual([address, known.has(address)])
        }
      }
    }
  })

  it('stand in rows of the groups that the questionnaire has', () => {
    const groups = placed.filter(({ task }) => task.repeatable).map(({ task, group }) => {
      const mapping = (task.dependencies ?? []).find(({ type }) => type === 'instance_mapping')?.source
      const followed = mapping && byId.get(mapping.id)!
      return [task.id, { parent: group, follows: followed && (followed.task.repeatable ? followed.task.id : followed.group) }]
    })
    expect(Object.fromEntries(questionnaire.groups)).toEqual(Object.fromEntries(groups))
  })

  it('are in chapters that can be completed, and so is the last step of the form', () => {
    expect([...questionnaire.chapters]).toEqual([...source.tasks.map(({ id }) => id), String(source.tasks.length)])
  })
})

describe('a questionnaire', () => {
  it('is the same in another version', () => {
    expect(questionnaireFor('urn:nl:dpia:2.0')).toBe(questionnaireFor('urn:nl:dpia:3.0'))
  })

  it.each([null, '', 'urn:nl:dpia', 'urn:nl:aiia:1.0'])('is unknown for %j', (urn) => {
    expect(questionnaireFor(urn)).toBeUndefined()
  })
})

describe('the link of a row to the row it is in', () => {
  const dpia = questionnaireFor('urn:nl:dpia:3.0') as Questionnaire

  it('is the one the form writes', () => {
    const state = stateOf({ '6.1': [{ _index: 1 }], '6.1.1': [{ _index: 4, '6.1': 1 }] })
    const doc = docFromState(state as unknown as AssessmentState, { isText: () => false })
    expect(orphansOf(doc)).toEqual([])
    const held = readAnswer(doc, '6.1.1[4]/6.1') as { raw: unknown }
    expect(linksToParent(dpia, '6.1.1[4]/6.1', held.raw)).toBe(true)
  })

  it.each([
    ['another group', '6.1.1[4]/8.1', 1],
    ['a group that is in no row', '6.1[4]/3.1', 1],
    ['an unknown group', '99[4]/6.1', 1],
    ['no row at all', '6.1', 1],
    ['a number that is not whole', '6.1.1[4]/6.1', 1.5],
    ['a number below zero', '6.1.1[4]/6.1', -1],
    ['a number past the last row', '6.1.1[4]/6.1', 1_000_000],
    ['a text', '6.1.1[4]/6.1', '1'],
  ])('is not one to %s', (_what, address, held) => {
    expect(linksToParent(dpia, address, held)).toBe(false)
  })
})
