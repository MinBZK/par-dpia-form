import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { isTextFor } from '../../src/documents/textTasks.js'

interface Task {
  id: string
  type?: string[]
  tasks?: Task[]
}

const withNested = (tasks: Task[]): Task[] => tasks.flatMap(task => [task, ...withNested(task.tasks ?? [])])

describe('the open text questions', () => {
  it.each([
    ['dpia', 48],
    ['prescan', 4],
    ['iama', 84],
  ])('of sources/%s.yaml are the ones the document edits per character', (name, count) => {
    const source = parse(readFileSync(new URL(`../../../../sources/${name}.yaml`, import.meta.url), 'utf-8'))
    const tasks = withNested(source.tasks)
    const isText = isTextFor(`${source.urn}:${source.version}`)

    const openText = tasks.filter(task => task.type?.includes('open_text')).map(task => task.id)
    expect(tasks.filter(task => isText(task.id)).map(task => task.id)).toEqual(openText)
    expect(new Set(openText).size).toBe(count)
  })

  it('are the same in another version of the questionnaire', () => {
    expect(isTextFor('urn:nl:dpia:2.0')('1.1')).toBe(true)
  })

  it.each([null, '', 'urn:nl:aiia:1.0', 'urn:nl:dpia'])('of %j: none', (urn) => {
    expect(isTextFor(urn)('1.1')).toBe(false)
  })
})
