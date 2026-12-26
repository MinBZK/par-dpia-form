import { describe, it, expect } from 'vitest'
import { describeChanges, groupPeople, sameValue, summarizeNames } from '../../src/live/presence'

const ME = 'user-me'

function state(id: string, name: string, place: Record<string, unknown> = {}) {
  return { user: { id, name }, namespace: 'dpia', section: '2', field: null, ...place }
}

describe('groupPeople', () => {
  it('lists each colleague once, with the place of every tab', () => {
    const people = groupPeople([
      state('u-noor', 'Noor de Vries', { section: '2', field: '2.1.3[0]' }),
      state('u-sam', 'Sam Jansen', { section: '5' }),
      state('u-noor', 'Noor de Vries', { section: '7' }),
      state('u-noor', 'Noor de Vries', { namespace: 'prescan', section: '1' }),
    ], ME)

    expect(people).toEqual([
      {
        id: 'u-noor',
        name: 'Noor de Vries',
        places: [
          { namespace: 'dpia', section: '2', field: '2.1.3[0]' },
          { namespace: 'dpia', section: '7', field: null },
          { namespace: 'prescan', section: '1', field: null },
        ],
      },
      { id: 'u-sam', name: 'Sam Jansen', places: [{ namespace: 'dpia', section: '5', field: null }] },
    ])
  })

  it('never lists the reader, in whatever tab', () => {
    const people = groupPeople([
      state(ME, 'Ik Zelf'),
      state(ME, 'Ik Zelf', { section: '9' }),
      state('u-sam', 'Sam Jansen'),
    ], ME)
    expect(people.map((person) => person.id)).toEqual(['u-sam'])
  })

  it('lists nobody while the reader does not know their own id yet', () => {
    expect(groupPeople([state('u-sam', 'Sam Jansen'), state(ME, 'Ik Zelf')], null)).toEqual([])
  })

  it('leaves out a state the server did not put a user in', () => {
    const people = groupPeople([
      // What this tab publishes itself: a position without a user.
      { namespace: 'dpia', section: '2', field: null },
      {},
      null,
      undefined,
      'tekst',
      42,
      { user: null },
      { user: 'Sam' },
      { user: { name: 'Zonder id' } },
      { user: { id: '', name: 'Leeg id' } },
      { user: { id: 7, name: 'Getal als id' } },
      state('u-sam', 'Sam Jansen'),
    ], ME)
    expect(people.map((person) => person.name)).toEqual(['Sam Jansen'])
  })

  it('keeps a person whose name is missing, under a neutral name', () => {
    const people = groupPeople([
      { user: { id: 'u-1' } },
      { user: { id: 'u-2', name: '   ' } },
      { user: { id: 'u-3', name: 12 } },
    ], ME)
    expect(people.map((person) => person.name)).toEqual([
      'Collega zonder naam', 'Collega zonder naam', 'Collega zonder naam',
    ])
  })

  it('takes a name as the text it is, markup and other scripts included', () => {
    const names = ['<img src=x onerror=alert(1)>', 'Ærøskøbing Åse', '李小龍', '  Zoë  ', 'noor@example.com']
    const people = groupPeople(names.map((name, i) => state(`u-${i}`, name)), ME)
    expect(people.map((person) => person.name).sort()).toEqual(
      ['<img src=x onerror=alert(1)>', 'Ærøskøbing Åse', '李小龍', 'Zoë', 'noor@example.com'].sort(),
    )
  })

  it('reads a position that is not a short text as no position, and ignores other keys', () => {
    const [person] = groupPeople([{
      user: { id: 'u-sam', name: 'Sam Jansen', isAdmin: true },
      namespace: 3,
      section: { id: '2' },
      field: '',
      cursor: { x: 1 },
      __proto__: { polluted: true },
    }], ME)
    expect(person).toEqual({
      id: 'u-sam',
      name: 'Sam Jansen',
      places: [{ namespace: null, section: null, field: null }],
    })
  })

  it('orders by name, so the list does not shuffle when someone reconnects', () => {
    const first = groupPeople([state('u-b', 'Bas'), state('u-a', 'Anna'), state('u-c', 'chris')], ME)
    const second = groupPeople([state('u-c', 'chris'), state('u-b', 'Bas'), state('u-a', 'Anna')], ME)
    expect(first.map((person) => person.name)).toEqual(['Anna', 'Bas', 'chris'])
    expect(second).toEqual(first)
  })

  it('tells two people with the same name apart', () => {
    const people = groupPeople([state('u-2', 'Sam Jansen'), state('u-1', 'Sam Jansen')], ME)
    expect(people.map((person) => person.id)).toEqual(['u-1', 'u-2'])
  })

  it('copes with twenty people at once', () => {
    const states = Array.from({ length: 20 }, (_, i) => state(`u-${i}`, `Collega ${String(i).padStart(2, '0')}`))
    expect(groupPeople(states, ME)).toHaveLength(20)
  })
})

describe('describeChanges', () => {
  it('names one person who arrives', () => {
    expect(describeChanges(['Noor de Vries'], [])).toBe('Noor de Vries is nu ook aanwezig.')
  })

  it('names two and three people in one sentence', () => {
    expect(describeChanges(['Noor', 'Sam'], [])).toBe('Noor en Sam zijn nu ook aanwezig.')
    expect(describeChanges(['Noor', 'Sam', 'Ali'], [])).toBe('Noor, Sam en Ali zijn nu ook aanwezig.')
  })

  it('counts the rest past three names', () => {
    const many = Array.from({ length: 20 }, (_, i) => `Collega ${i + 1}`)
    expect(describeChanges(many, [])).toBe('Collega 1 en 19 anderen zijn nu ook aanwezig.')
  })

  it('names who left', () => {
    expect(describeChanges([], ['Sam Jansen'])).toBe('Sam Jansen is niet meer aanwezig.')
    expect(describeChanges([], ['Sam', 'Noor'])).toBe('Sam en Noor zijn niet meer aanwezig.')
  })

  it('says both in one message', () => {
    expect(describeChanges(['Noor'], ['Sam'])).toBe('Noor is nu ook aanwezig. Sam is niet meer aanwezig.')
  })

  it('says nothing when nobody came or went', () => {
    expect(describeChanges([], [])).toBe('')
  })
})

describe('sameValue', () => {
  it('compares the data and not the object', () => {
    expect(sameValue([{ id: 'u-1', places: [{ section: '2' }] }], [{ id: 'u-1', places: [{ section: '2' }] }])).toBe(true)
    expect(sameValue({ '2': ['Noor'] }, { '2': ['Noor'] })).toBe(true)
  })

  it('sees a changed, an added and a missing value', () => {
    expect(sameValue([{ section: '2' }], [{ section: '3' }])).toBe(false)
    expect(sameValue(['Noor'], ['Noor', 'Sam'])).toBe(false)
    expect(sameValue(undefined, [])).toBe(false)
  })
})

describe('summarizeNames', () => {
  it('names one and two people in full', () => {
    expect(summarizeNames(['Noor de Vries'])).toBe('Noor de Vries')
    expect(summarizeNames(['Noor de Vries', 'Sam Jansen'])).toBe('Noor de Vries en Sam Jansen')
  })

  it('counts everybody past the second name', () => {
    expect(summarizeNames(['Noor', 'Sam', 'Ali'])).toBe('Noor, Sam en 1 andere')
    const many = Array.from({ length: 20 }, (_, i) => `Collega ${i + 1}`)
    expect(summarizeNames(many)).toBe('Collega 1, Collega 2 en 18 anderen')
  })

  it('is empty for nobody', () => {
    expect(summarizeNames([])).toBe('')
  })
})
