import { MAX_INDEX_DIGITS, parseAnswerAddress, taskIdOf, type IsText } from '@overheid-assessment/sync'
import { isTextFor } from './textTasks.js'

export interface RowGroup {
  /** The group whose rows these are in: a row of `6.1.1` is in a row of `6.1`. */
  parent?: string
  /** The group that decides which rows there are: `6.1` has one for each row of `3.1`. */
  follows?: string
}

/** Where a questionnaire has questions and rows, for the checks of what a browser writes. */
export interface Questionnaire {
  isText: IsText
  groups: ReadonlyMap<string, RowGroup>
  /** The group whose rows hold the answers to this question. */
  groupAround: (id: string) => string | undefined
  /** The ids that can be completed. */
  chapters: ReadonlySet<string>
  /** How the answer at this address is held, or undefined when no question has its answer there. */
  kindAt: (address: string) => 'text' | 'value' | undefined
}

// Next to the open text questions in textTasks. This app does not read the
// question definitions, so test/documents/questionsConformance.test.ts holds
// these lists to sources/. `6.1=3.1` is a group that follows another one. The
// last chapter is the one the form adds itself.
const LISTS = {
  'urn:nl:dpia': {
    values:
      '1.2.1 2.1.1 2.1.2 2.1.3 2.1.4 2.1.5 2.1.6 2.1.7 2.1.8 2.1.9 3.1.1 3.1.2 3.1.3 3.3.1 6.1.1.1 6.1.1.2 6.1.1.3 ' +
      '6.1.1.4 6.1.1.5 8.1.1.1 8.1.1.2 8.1.1.3 9.1.1.1 9.1.1.2 10.1.1.1 10.1.1.2 10.1.1.3 10.1.1.4 11.1.1.1 12.1.1 ' +
      '12.1.2.1 12.1.2.2 12.1.2.3 12.1.2.4 12.2.1 12.2.2.1 12.2.2.2 12.2.2.3 12.3.1 12.3.2.1 12.3.2.2 12.3.2.3 ' +
      '13.1.1.1 13.1.1.2 13.1.1.3 13.1.1.4 13.1.1.5 15.1.1 15.1.3 15.2.1 15.2.3 15.3.1 15.3.3 15.4.1 15.4.3 15.5.1 ' +
      '15.5.3 15.6.1 15.6.3 15.7.1 15.7.3 15.8.1 15.8.3 16.1.3 16.1.4 16.1.5 16.1.6 16.1.7 16.1.8 17.1.1 17.1.2 ' +
      '17.1.3 17.1.4 17.1.6 17.1.7 19.1.1 19.1.2 19.1.3 19.2 19.3.1 19.3.2.1 19.3.2.2 19.3.2.3 19.3.2.4 19.4.1 ' +
      '19.4.2 19.4.3 19.4.4 19.4.5 19.4.6 19.5.1 19.5.2 19.5.3 19.5.4 19.5.5 19.5.6 19.5.8 20.1.1 20.1.2 20.1.3 ' +
      '20.1.4 20.1.5 20.1.6 20.1.7',
    groups:
      '1.2 2.1 3.1 3.3 5.1=3.1 5.1.1 6.1=3.1 6.1.1 7.1=6.1.1 7.1.1 8.1=3.1 8.1.1 9.1=3.1 9.1.1 10.1=3.1 10.1.1 ' +
      '11.1=3.1 11.1.1 12.1.2 12.2.2 12.3.2 13.1=3.1 13.1.1 16.1 17.1 19.1 19.3.2 20.1',
    chapters: '0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21',
  },
  'urn:nl:prescan': {
    values:
      '0.1 0.4 0.5.1 0.5.2 0.5.3 0.5.4 1.1.1 1.1.2 1.2.1 1.2.2 1.3.1 1.3.2 1.4.1 1.5.1 1.5.2 1.5.3 1.5.4 2.1.1 2.1.2 ' +
      '2.1.3 2.1.4 2.1.5 2.1.6 2.1.7 2.1.8 3.1 4.1 5.1.1 5.1.2 6.1.1 6.1.2 6.1.3 7.1.1 7.1.2 7.1.3',
    groups: '',
    chapters: '0 1 2 3 4 5 6 7 8',
  },
  'urn:nl:iama': {
    values: '1.3.1 1.3.2 2.1.1.1 2.2B.4.afbeeldingen.afbeelding 3.1.1.afbeeldingen.afbeelding 4.1.1.1 4.1.2.2',
    groups:
      '1.actiepunten.tekst 2.2B.4.afbeeldingen 2.actiepunten.tekst 3.1.1.afbeeldingen 3.actiepunten.tekst ' +
      '4.actiepunten.tekst',
    chapters: '0 1.0 2 3 4 5 6',
  },
}

const listOf = (ids: string): string[] => ids.split(' ').filter(id => id !== '')

function questionnaireOf(urn: string, lists: (typeof LISTS)[keyof typeof LISTS]): Questionnaire {
  const isText = isTextFor(`${urn}:`)
  const values = new Set(listOf(lists.values))
  const names = listOf(lists.groups).map(name => name.split('='))
  const groupIds = new Set(names.map(([id]) => id))
  // A question in a group has the id of the group in front of its own.
  const groupAround = (id: string): string | undefined => {
    for (let end = id.lastIndexOf('.'); end > 0; end = id.lastIndexOf('.', end - 1)) {
      if (groupIds.has(id.slice(0, end))) return id.slice(0, end)
    }
    return undefined
  }
  return {
    isText,
    groupAround,
    groups: new Map(names.map(([id, follows]) => [id, { parent: groupAround(id), follows }])),
    chapters: new Set(listOf(lists.chapters)),
    kindAt(address) {
      const { key, group } = parseAnswerAddress(address)!
      const id = taskIdOf(address)
      if (group !== groupAround(id)) return undefined
      // Only a repeatable question outside a row has the number of its row in its key.
      if ((key !== id) !== (group === undefined && groupIds.has(id))) return undefined
      if (isText(id)) return 'text'
      return values.has(id) ? 'value' : undefined
    },
  }
}

const QUESTIONNAIRES = new Map(
  Object.entries(LISTS).map(([urn, lists]) => [urn, questionnaireOf(urn, lists)]),
)

/** The questionnaire of a URN, whatever version it names. Undefined for one this server does not know. */
export function questionnaireFor(urn: string | null): Questionnaire | undefined {
  return QUESTIONNAIRES.get(urn?.replace(/:[^:]*$/, '') ?? '')
}

/** Whether this is the link of a row to the row it is in: `6.1.1[4]/6.1` holds the number of that one. */
export function linksToParent({ groups }: Questionnaire, address: string, held: unknown): boolean {
  const { key, group } = parseAnswerAddress(address)!
  return group !== undefined && groups.get(group)?.parent === key
    && Number.isInteger(held) && (held as number) >= 0 && (held as number) < 10 ** MAX_INDEX_DIGITS
}
