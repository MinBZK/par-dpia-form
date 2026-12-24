import type { IsText } from '@overheid-assessment/sync'

// The open_text questions of each questionnaire, by its URN without the
// version. This app does not read the question definitions, so
// test/documents/textTasksConformance.test.ts holds the list to sources/.
const TEXT_TASKS = new Map(Object.entries({
  'urn:nl:dpia':
    '0 1.1 2.3 3.2 4 5.1.1 5.2 6.2 7.1.1 7.2 8.2 9.2 10.1.1.5 10.2 11.1.1.2 11.2 12.1.2.5 12.2.2.4 12.3.2.4 12.4 ' +
    '13.1.1.6 13.2 14.1 14.2 15.1.2 15.1.4 15.2.2 15.2.4 15.3.2 15.3.4 15.4.2 15.4.4 15.5.2 15.5.4 15.6.2 15.6.4 ' +
    '15.7.2 15.7.4 15.8.2 15.8.4 16.1.1 16.1.2 16.2 17.1.5 17.2 17.3 18 19.5.7',
  'urn:nl:prescan': '0.2 0.3 1.1.3 1.4.2',
  'urn:nl:iama':
    '1.1.1 1.1.2 1.2.1 1.2.2 1.3.1.toelichting 1.3.2.toelichting 1.3.4 1.4.1.1 1.4.1.2 1.4.1.3 1.4.2 1.4.3 ' +
    '1.actiepunten.tekst 2.1.1.2 2.1.2 2.2A.1 2.2A.2 2.2A.3 2.2B.1 2.2B.2 2.2B.3 2.2B.4 2.3.1 2.3.2 2.3.3 2.4.1 ' +
    '2.4.2 2.4.3 2.5.1 2.5.2 2.5.3 2.actiepunten.tekst 3.1.1 3.1.2 3.1.3 3.1.4 3.1.5 3.2.1 3.2.2 3.2.3 3.2.4 3.3.1 ' +
    '3.3.2 3.3.3 3.3.4 3.4.1 3.4.2 3.4.3 3.4.4 3.4.5 3.5.1 3.5.2 3.5.3 3.5.4 3.5.5 3.5.6 3.5.7 3.actiepunten.tekst ' +
    '4.1.1.2 4.1.2.3 4.1.3 4.2.1 4.2.2 4.2.3 4.2.4 4.2.5 4.3.1 4.3.2 4.3.3 4.4.1 4.4.2 4.5.1 4.5.2 4.5.3 4.5.4 ' +
    '4.actiepunten.tekst 5.A.1 5.A.2 5.A.3 5.A.4 5.A.5 5.A.6 5.B 5.C',
}).map(([urn, ids]) => [urn, new Set(ids.split(' '))]))

/** Which answers of a questionnaire are open text. Of an unknown one: none. */
export function isTextFor(urn: string | null): IsText {
  const tasks = TEXT_TASKS.get(urn?.replace(/:[^:]*$/, '') ?? '') ?? new Set()
  return taskId => tasks.has(taskId)
}
