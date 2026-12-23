import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { checkDoc, docFromState, LAYOUT_VERSION, OUTPUT_SCHEMA_URL, stateFromDoc } from '../src/index.js'
import { answer, AT, stateOf } from './helpers/states.js'

// When a test here fails, the layout of the document changed. Documents that
// are already stored keep the old one, and only LAYOUT_VERSION tells them
// apart. So raise LAYOUT_VERSION and record the new layout below. Never adjust
// the recording while the number stays the same.
const RECORDED_VERSION = 1
const RECORDED_CONTENT = {
  answers: {
    '0.1': { t: 1 },
    '0.2': { t: 1 },
    '1.1': { v: 'Kort antwoord' },
    '1.2': { v: ['a', 'b'] },
    '1.3': { v: null },
    '2.1[0]/2.1.1': { v: 'E-mailadres' },
    '2.1[0]/2.1.3': { t: 1 },
    '6.1.1[1]/6.1': { r: 0 },
    '6.1.1[1]/6.1.1.1': { v: 'Geneste rij' },
    '6.1[0]/6.1.2': { v: 'Bovenliggende rij' },
  },
  completed: { '0': true, '1': true },
  instances: { '2.1[0]': true, '2.1[2]': true, '6.1.1[1]': true, '6.1[0]': true },
  meta: { urn: 'urn:nl:dpia:3.0', layout: 1 },
  prescan: {
    '1.1': { value: 'Uit de pre-scan', lastEditedAt: '2026-01-01T00:00:00.000Z' },
    '2.1': [{ _index: 0, '2.1.1': { value: 'Rij', lastEditedAt: '2026-01-01T00:00:00.000Z' } }],
  },
  't:0.1': 'Één regel **vet**\n\nen een tweede 👋',
  't:2.1[0]/2.1.3': 'Tekst in een rij',
}
// Y.encodeStateAsUpdate of the example, written under client id 1.
const RECORDED_UPDATE = [
  'ARYBACgBBG1ldGEDdXJuAXcPdXJuOm5sOmRwaWE6My4wKAEEbWV0YQZsYXlvdXQBfQEoAQdhbnN3ZXJzAzAuMQF2AQF0fQEEAQV0',
  'OjAuMSfDicOpbiByZWdlbCAqKnZldCoqCgplbiBlZW4gdHdlZWRlIPCfkYsoAQdhbnN3ZXJzAzAuMgF2AQF0fQEoAQdhbnN3ZXJz',
  'AzEuMQF2AQF2dw1Lb3J0IGFudHdvb3JkKAEHYW5zd2VycwMxLjIBdgEBdnUCdwFhdwFiKAEHYW5zd2VycwMxLjMBdgEBdn4oAQdh',
  'bnN3ZXJzDDIuMVswXS8yLjEuMQF2AQF2dwtFLW1haWxhZHJlcygBB2Fuc3dlcnMMMi4xWzBdLzIuMS4zAXYBAXR9AQQBDnQ6Mi4x',
  'WzBdLzIuMS4zEFRla3N0IGluIGVlbiByaWooAQdhbnN3ZXJzDDYuMS4xWzFdLzYuMQF2AQFyfQAoAQdhbnN3ZXJzEDYuMS4xWzFd',
  'LzYuMS4xLjEBdgEBdncLR2VuZXN0ZSByaWooAQdhbnN3ZXJzDDYuMVswXS82LjEuMgF2AQF2dxFCb3ZlbmxpZ2dlbmRlIHJpaigB',
  'CWluc3RhbmNlcwYyLjFbMF0BeCgBCWluc3RhbmNlcwYyLjFbMl0BeCgBCWluc3RhbmNlcwg2LjEuMVsxXQF4KAEJaW5zdGFuY2Vz',
  'BjYuMVswXQF4KAEJY29tcGxldGVkATABeCgBCWNvbXBsZXRlZAExAXgoAQdwcmVzY2FuAzEuMQF2AgV2YWx1ZXcPVWl0IGRlIHBy',
  'ZS1zY2FuDGxhc3RFZGl0ZWRBdHcYMjAyNi0wMS0wMVQwMDowMDowMC4wMDBaKAEHcHJlc2NhbgMyLjEBdQF2AgZfaW5kZXh9AAUy',
  'LjEuMXYCBXZhbHVldwNSaWoMbGFzdEVkaXRlZEF0dxgyMDI2LTAxLTAxVDAwOjAwOjAwLjAwMFoA',
].join('')

const isText = (taskId: string): boolean => ['0.1', '0.2', '2.1.3'].includes(taskId)

/** One of everything the layout has a place for. */
const EXAMPLE = stateOf(
  {
    '0.1': answer('Één regel **vet**\n\nen een tweede 👋'),
    '0.2': answer(''),
    '1.1': answer('Kort antwoord'),
    '1.2': answer(['a', 'b']),
    '1.3': answer(null),
    '2.1': [
      { _index: 0, '2.1.1': answer('E-mailadres'), '2.1.3': answer('Tekst in een rij') },
      { _index: 2 },
    ],
    '6.1': [{ _index: 0, '6.1.2': answer('Bovenliggende rij') }],
    '6.1.1': [{ _index: 1, '6.1': 0, '6.1.1.1': answer('Geneste rij') }],
  },
  {
    metadata: { urn: 'urn:nl:dpia:3.0', createdAt: AT, completedTasks: ['0', '1'] },
    _prescanAnswers: { '1.1': answer('Uit de pre-scan'), '2.1': [{ _index: 0, '2.1.1': answer('Rij') }] },
  },
)

/** What the document holds, root by root. An empty text is not stored, so it does not count. */
function contentOf(doc: Y.Doc): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const name of [...doc.share.keys()]) {
    const held = name.startsWith('t:') ? doc.getText(name).toString() : doc.getMap(name).toJSON()
    if (held !== '') content[name] = held
  }
  return content
}

const stored = (): Y.Doc => {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Buffer.from(RECORDED_UPDATE, 'base64'))
  return doc
}

describe('the recorded layout', () => {
  it('has the number the package writes', () => {
    expect(LAYOUT_VERSION).toBe(RECORDED_VERSION)
  })

  it('is what the package still writes', () => {
    expect(contentOf(docFromState(EXAMPLE, { isText }))).toEqual(RECORDED_CONTENT)
  })

  it('is what the package still reads from a document stored earlier', () => {
    const doc = stored()
    expect(checkDoc(doc, 'urn:nl:dpia:3.0')).toEqual([])
    expect(stateFromDoc(doc, { previous: EXAMPLE })).toEqual({ $schema: OUTPUT_SCHEMA_URL, ...EXAMPLE })
    expect(contentOf(doc)).toEqual(RECORDED_CONTENT)
  })
})
