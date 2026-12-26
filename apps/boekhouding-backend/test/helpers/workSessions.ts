// Random work sessions: saves by several people that follow each other in small
// steps, as typing does, so that one person changes the same answer again and
// again while others work beside them.
import { dropRepeatedAnswers } from '../../src/utils/answersById.js'

export type Shape = {
  plain: string[]
  // Groups with the answers their rows can hold.
  groups: Record<string, string[]>
  // Keys that name a row and hold an answer beside the groups.
  loose: string[]
  // Of a nested group, the group whose rows its rows name as their parent.
  parentOf: Record<string, string>
  // Groups whose key holds a plain answer from time to time.
  plainOrRows: string[]
  // Whether the editor makes states of this shape.
  fromTheEditor: boolean
  // Whether everyone types in the same answer, with pauses in between. No
  // character comes twice in the texts of such a session.
  together?: boolean
}

export const SHAPES: Record<string, Shape> = {
  'a form with groups': {
    plain: ['0.1'],
    groups: { '2.1': ['2.1.1'], '6.1': ['6.1.2'], '6.1.1': ['6.1.1.3'], '7.2': [] },
    loose: ['7.2[1]'],
    parentOf: { '6.1.1': '6.1' },
    plainOrRows: [],
    fromTheEditor: true,
  },
  'a question that becomes a group and back': {
    plain: ['0.1'],
    groups: { '2.1': ['2.1.1', '2.1.2'], '6.1': ['6.1.2'], '6.1.1': ['6.1.1.3'] },
    loose: [],
    parentOf: { '6.1.1': '6.1' },
    plainOrRows: ['2.1', '6.1.1'],
    fromTheEditor: true,
  },
  // An answer under a loose key beside its group, in the row of the group
  // around its own, and in the row of a group that has nothing to do with it.
  'answers in places the editor does not use': {
    plain: ['0.1'],
    groups: { '2.1': ['2.1.1', '2.1.2'], '2.10': ['2.1.1', '2.10.1'], '6.1': ['6.1.1.3'], '6.1.1': ['6.1.1.3'] },
    loose: ['2.1.1[0]', '2.1.1[1]', '6.1.1.3[0]', '6.1.1.3[1]'],
    parentOf: { '6.1.1': '6.1' },
    plainOrRows: ['2.1'],
    fromTheEditor: false,
  },
  // Open questions, on their own and in rows, and beside them 0.1, 10.1.1.1
  // and the sections, which are none.
  'a form that people type in together': {
    plain: ['0.1', '2.3', '3.2'],
    groups: { '5.1': ['5.1.1'], '10.1': [], '10.1.1': ['10.1.1.1', '10.1.1.5'] },
    loose: [],
    parentOf: { '10.1.1': '10.1' },
    plainOrRows: [],
    fromTheEditor: true,
    together: true,
  },
}

export const URNS = ['urn:nl:dpia:3.0', 'urn:nl:dpia:3.1']

export type Save = {
  by: number
  // Whether it opens a version, which closes the one before it.
  opens: boolean
  // The seconds since the save before it.
  after: number
  state: any
}

const clone = (value: any) => JSON.parse(JSON.stringify(value))

/** The state a session starts from and the saves that follow it. */
export function workSession(shape: Shape, seedStart: number, saves: number, authors: number): { start: any; saves: Save[] } {
  let seed = seedStart
  // mulberry32
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T>(options: T[]): T => options[Math.floor(random() * options.length)]
  const { chance, typing } = shape.together
    ? { chance: { turn: 0.6, stay: 0.95, clear: 0.08 }, typing: 100 }
    : { chance: { turn: 0.3, stay: 0.6, clear: 0.15 }, typing: 6 }

  let typed = 0
  const fresh = (most: number) =>
    String.fromCharCode(...Array.from({ length: 1 + Math.floor(random() * most) }, () => 0x4e00 + typed++))
  // One change, or two with more in between than one word.
  const retyped = (text: string) => {
    const [from, to] = [random(), random()].map(part => Math.floor(part * (text.length + 1))).sort((a, b) => a - b)
    return pick([
      () => text + fresh(20),
      () => text.slice(0, from) + fresh(10) + text.slice(from),
      () => fresh(5) + text + fresh(5),
      () => text.slice(0, from) + text.slice(Math.min(to, from + 20)),
      () => text.slice(0, from) + fresh(10) + text.slice(Math.min(to, from + 40)),
      () => (text.length > 40 ? text.slice(3, -3) : text) + fresh(5),
      () => text.slice(0, from) + text.slice(to),
      () => text.slice(0, from) + fresh(60) + text.slice(to),
      // What moves is shorter than what it moves past.
      () => (from < 12 ? text : text.slice(from, Math.min(to, 2 * from)) + text.slice(0, from) + text.slice(Math.min(to, 2 * from))),
    ])()
  }
  const answer = (before?: { value: string }) => ({
    value: shape.together ? (before?.value ? retyped(before.value) : fresh(120)) : pick(['a', 'b', 'c', 'd', '', null]),
    lastEditedAt: '2026-01-01T00:00:00Z',
  })

  // The answer each person last changed: typing goes on in the same one.
  const typesIn = new Map<number, string>()

  // The answers that a save already changed are in busy.
  const change = (state: any, by: number, busy = new Set<string>()) => {
    const { answers, metadata } = state
    const groups = Object.keys(shape.groups)
    const rowsOf = (key: string): any[] => (Array.isArray(answers[key]) ? answers[key] : [])
    const group = pick(groups)
    const rows = rowsOf(group)
    const steps: Array<[number, () => void]> = [
      [typing, () => {
        const cells: Array<[string, any, string]> = [...shape.plain, ...shape.loose].map(key => [key, answers, key])
        for (const key of groups) {
          for (const row of rowsOf(key)) shape.groups[key].forEach(child => cells.push([`${key} ${row._index} ${child}`, row, child]))
        }
        const typist = shape.together ? 0 : by
        const free = cells.filter(([place]) => !busy.has(place))
        const same = free.find(([place]) => place === typesIn.get(typist))
        const [place, holder, key] = same && random() < chance.stay ? same : pick(free)
        if (busy.size === 0) typesIn.set(typist, place)
        if (shape.together) busy.add(place)
        if (random() < chance.clear) delete holder[key]
        else holder[key] = answer(holder[key])
      }],
      [2.5, () => {
        const free = [0, 1, 2].filter(index => !rows.some(row => row._index === index))
        if (free.length === 0) return
        const row: any = { _index: random() < 0.7 ? free[0] : pick(free) }
        for (const child of shape.groups[group]) if (random() < 0.4) row[child] = answer()
        if (shape.parentOf[group] && random() < 0.4) row[shape.parentOf[group]] = pick([0, 1, 2])
        answers[group] = [...rows, row].sort((a, b) => a._index - b._index)
      }],
      [2, () => {
        if (rows.length === 0) return
        const gone = pick(rows)
        const left = rows.filter(row => row !== gone)
        if (left.length > 0) answers[group] = left
        else delete answers[group]
      }],
      [0.4, () => {
        if (!shape.parentOf[group] || rows.length === 0) return
        const row = pick(rows)
        if (random() < 0.3) delete row[shape.parentOf[group]]
        else row[shape.parentOf[group]] = pick([0, 1, 2])
      }],
      [0.8, () => {
        const done = new Set(metadata.completedTasks)
        const section = pick(['1', '2'])
        if (!done.delete(section)) done.add(section)
        metadata.completedTasks = [...done]
      }],
      [shape.plainOrRows.length > 0 ? 1.5 : 0, () => {
        const key = pick(shape.plainOrRows)
        if (Array.isArray(answers[key]) || random() < 0.2) answers[key] = answer()
        else answers[key] = [Object.fromEntries([['_index', 0], ...shape.groups[key].filter(() => random() < 0.6).map(child => [child, answer()])])]
      }],
      [0.4, () => { metadata.urn = pick(URNS) }],
    ]
    let at = random() * steps.reduce((sum, [weight]) => sum + weight, 0)
    steps.find(([weight]) => (at -= weight) < 0)![1]()
  }

  // As a save stores it: with one copy of every answer.
  const stored = (state: any) => clone(dropRepeatedAnswers(state).state)

  const start = { metadata: { urn: URNS[0], completedTasks: [] as string[] }, answers: {} }
  for (let step = Math.floor(random() * 8); step > 0; step--) change(start, 0)
  let state = stored(start)
  let by = 0
  const made: Save[] = []
  while (made.length < saves) {
    state = clone(state)
    if (random() < chance.turn) by = Math.floor(random() * authors)
    const busy = new Set<string>()
    for (let step = pick([1, 1, 1, 2, 3]); step > 0; step--) change(state, by, busy)
    state = stored(state)
    // Not close to the 60 seconds that count for people who type together: what
    // a save itself takes is added to it.
    const after = shape.together ? pick([1, 1, 1, 1, 5, 5, 20, 20, 45, 45, 61, 300]) : 0
    made.push({ by, opens: made.length === 0 || random() < 0.06, after, state })
  }
  return { start: stored(start), saves: made }
}
