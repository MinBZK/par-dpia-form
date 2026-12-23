import { readFileSync } from 'node:fs'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { type EditRecord, diffStates } from '../../../apps/boekhouding-backend/src/utils/diffStates.js'
import { buildFieldUrn, parseFieldUrn } from '../../../apps/boekhouding-backend/src/utils/fieldId.js'
import {
  ANSWER_KEY_PATTERN,
  MAX_KEY_LENGTH,
  TASK_ID_PATTERN,
  editFieldKey,
  instanceAddress,
  parseAnswerAddress,
} from '../src/address.js'
import { changesOf } from '../src/changes.js'
import { orphansOf } from '../src/check.js'
import { readAnswer } from '../src/layout.js'
import { OUTPUT_SCHEMA_URL, applyStateToDoc, docFromState, stateFromDoc } from '../src/translate.js'
import type { AssessmentState, DocChanges } from '../src/types.js'
import { addInstance, removeAnswer, removeInstance, setText, setValue } from '../src/write.js'
import { isText as anyRule, operation, sharedState, value } from './helpers/arbitraries.js'
import { run } from './helpers/operations.js'
import { holds } from './helpers/property.js'
import { replicaOf } from './helpers/replicas.js'
import { schema, schemaErrors } from './helpers/schema.js'
import { AT, URN, answer, isText, stateOf, valuesOf } from './helpers/states.js'

/**
 * This package and the backend each have their own description of the same
 * fields. These tests keep the two from drifting apart.
 */

describe('the patterns are the ones in assessment-output.v2.schema.json', () => {
  it('answer keys', () => {
    expect(ANSWER_KEY_PATTERN.source).toBe(schema.$defs.answerKey.pattern)
  })

  it('task ids', () => {
    expect(TASK_ID_PATTERN.source).toBe(schema.properties.metadata.properties.completedTasks.items.pattern)
  })

  it('child keys of a row: an answer key, or _index', () => {
    const bare = ANSWER_KEY_PATTERN.source.slice(1, -1)
    expect(schema.$defs.indexedGroupElement.propertyNames.pattern).toBe(`^(_index|${bare})$`)
  })

  it('the schema url', () => {
    expect(OUTPUT_SCHEMA_URL).toBe(schema.properties.$schema.const)
  })
})

describe('the limit on a key leaves room for the questionnaires', () => {
  it('every task id in sources/ fits four times', () => {
    const ids = ['dpia', 'iama', 'prescan'].flatMap((name) => {
      const yaml = readFileSync(new URL(`../../../sources/${name}.yaml`, import.meta.url), 'utf-8')
      return [...yaml.matchAll(/^\s*(?:- )?id: "?([^"\s]+)"?\s*$/gm)].map((match) => match[1] as string)
    })
    const taskIds = ids.filter((id) => TASK_ID_PATTERN.test(id))
    expect(taskIds.length).toBeGreaterThan(400)
    expect(Math.max(...taskIds.map((id) => id.length)) * 4).toBeLessThanOrEqual(MAX_KEY_LENGTH)
  })
})

/**
 * The rule the README gives the server: `changesOf` says which fields to read
 * again and whose change it was, and the rows for assessment_edits come from
 * comparing the state before and after, as diffStates does. So no difference
 * between the two states may fall outside what `changesOf` reported.
 *
 * An answer under a row counts for the row too: when it is the first or the
 * last thing the row holds, the state gains or loses the row with it.
 */
function touchedFieldIds(urn: string, reported: DocChanges[]): Set<string> {
  const ids = new Set<string>()
  for (const changes of reported) {
    for (const marker of changes.instances) ids.add(buildFieldUrn(urn, marker))
    for (const address of changes.answers) {
      ids.add(buildFieldUrn(urn, editFieldKey(address)))
      const where = parseAnswerAddress(address) as NonNullable<ReturnType<typeof parseAnswerAddress>>
      if (where.group !== undefined) ids.add(buildFieldUrn(urn, instanceAddress(where.group, where.index)))
    }
    for (const taskId of changes.completed) ids.add(buildFieldUrn(urn, `completed.${taskId}`))
  }
  return ids
}

interface Arrival {
  reported: DocChanges[]
  edits: EditRecord[]
}

/** What arrives at a document, as the server handles it. */
function arrival(doc: Y.Doc, arrive: () => void): Arrival {
  const before = stateFromDoc(doc)
  const reported: DocChanges[] = []
  const listener = (transaction: Y.Transaction): void => {
    reported.push(changesOf(transaction))
  }
  doc.on('afterTransaction', listener)
  arrive()
  doc.off('afterTransaction', listener)
  return { reported, edits: diffStates(before, stateFromDoc(doc), 'iemand') }
}

const outside = ({ reported, edits }: Arrival): string[] => {
  const touched = touchedFieldIds(URN, reported)
  return edits.map((edit) => edit.fieldId).filter((fieldId) => !touched.has(fieldId))
}

const FIELD = `${URN}?=task_id=`
const fieldsOf = (edits: EditRecord[]): string[] =>
  edits.map((edit) => `${edit.editType} ${edit.fieldId.replace(FIELD, '')}`).sort()

const answerChanges = (edits: EditRecord[]): unknown[] =>
  edits
    .map((edit) => [edit.fieldId.replace(FIELD, ''), edit.oldValue, edit.newValue])
    .sort(([a], [b]) => String(a).localeCompare(String(b)))

const send = (from: Y.Doc, to: Y.Doc): void => {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'remote')
}

describe('field ids match the ones the backend writes to assessment_edits', () => {
  it.each([
    ['0.1', 'urn:nl:dpia:3.0?=task_id=0.1'],
    ['1.a[2]', 'urn:nl:dpia:3.0?=task_id=1.a&task_index=2'],
    ['2.1[3]/2.1.2', 'urn:nl:dpia:3.0?=task_id=2.1.2&task_index=3'],
    ['2.1[0]/2.1.2[4]', 'urn:nl:dpia:3.0?=task_id=2.1.2[4]&task_index=0'],
    ['5.A.grp-gediend[12]/5.A.1', 'urn:nl:dpia:3.0?=task_id=5.A.1&task_index=12'],
  ])('answer %s', (address, fieldId) => {
    const key = editFieldKey(address)
    expect(buildFieldUrn(URN, key)).toBe(fieldId)
    expect(parseFieldUrn(fieldId)).toEqual({ namespace: 'dpia', key })
  })

  it('a row, by its marker', () => {
    expect(buildFieldUrn(URN, instanceAddress('2.1', 3))).toBe('urn:nl:dpia:3.0?=task_id=2.1&task_index=3')
  })
})

describe('a state written over a document: every edit of the backend is among the fields reported', () => {
  const between = (before: AssessmentState, after: AssessmentState): Arrival => {
    const doc = docFromState(before, { isText })
    const { reported } = arrival(doc, () => applyStateToDoc(doc, after, { isText }))
    return { reported, edits: diffStates(before, after, 'sam') }
  }

  it('one changed answer, one row added and one section completed', () => {
    const before = stateOf({ '0.1': answer('a'), '2.1': [{ _index: 0, '2.1.1': answer('rij 0') }] })
    const after: AssessmentState = {
      metadata: { urn: URN, createdAt: AT, completedTasks: ['2'] },
      answers: {
        '0.1': answer('b'),
        '2.1': [
          { _index: 0, '2.1.1': answer('rij 0'), '2.1.2': answer('nieuw veld') },
          { _index: 1, '2.1.1': answer('rij 1') },
        ],
      },
    }
    const seen = between(before, after)
    expect(fieldsOf(seen.edits)).toEqual([
      'answer_change 0.1',
      'answer_change 2.1.2&task_index=0',
      'instance_added 2.1&task_index=1',
      'section_complete completed.2',
    ])
    expect([...touchedFieldIds(URN, seen.reported)].sort()).toEqual(
      [
        `${FIELD}0.1`,
        `${FIELD}2.1&task_index=0`,
        `${FIELD}2.1&task_index=1`,
        `${FIELD}2.1.1&task_index=1`,
        `${FIELD}2.1.2&task_index=0`,
        `${FIELD}completed.2`,
      ].sort(),
    )
    expect(outside(seen)).toEqual([])
  })

  it('a repeatable question without sub-questions: the row and its answer share one field id', () => {
    const before = stateOf({ '7.1[0]': answer('eerste') })
    const after = stateOf({
      '7.1': [{ _index: 0 }, { _index: 1 }],
      '7.1[0]': answer('eerste'),
      '7.1[1]': answer('tweede'),
    })
    const seen = between(before, after)
    expect(fieldsOf(seen.edits)).toEqual(['answer_change 7.1&task_index=1', 'instance_added 7.1&task_index=1'])
    expect(outside(seen)).toEqual([])
  })

  it('the first answer in the first row of a new group is an edit of that answer, not of the row', () => {
    const before = stateOf({})
    const after = stateOf({ '2.1': [{ _index: 0, '2.1.1': answer('eerste rij') }] })
    const seen = between(before, after)
    expect(fieldsOf(seen.edits)).toEqual(['answer_change 2.1.1&task_index=0'])
    expect(outside(seen)).toEqual([])
    expect(fieldsOf(between(after, before).edits)).toEqual(['answer_change 2.1.1&task_index=0'])
    expect(outside(between(after, before))).toEqual([])
  })

  it('a nested row keeps the parent row it names, and moving it is an edit of that row', () => {
    const under = (parent: number): AssessmentState =>
      stateOf({
        '6.1': [{ _index: 0 }, { _index: 1 }],
        '6.1.1': [{ _index: 2, '6.1': parent, '6.1.1.1': answer('Leverancier') }],
      })
    expect(stateFromDoc(docFromState(under(1), { isText })).answers['6.1.1']).toEqual([
      { _index: 2, '6.1': 1, '6.1.1.1': { value: 'Leverancier' } },
    ])
    const seen = between(under(0), under(1))
    expect(fieldsOf(seen.edits)).toEqual(['instance_moved 6.1.1&task_index=2'])
    expect(outside(seen)).toEqual([])
  })

  it('an answer under a loose key and the same answer in its row are one field', () => {
    const loose = stateOf({ '2.1.1[0]': answer('uit een herbouwde versie') })
    const inRow = stateOf({ '2.1': [{ _index: 0, '2.1.1': answer('uit een herbouwde versie') }] })
    const changed = stateOf({ '2.1': [{ _index: 0, '2.1.1': answer('aangepast') }] })
    expect(between(loose, inRow).edits).toEqual([])
    expect(fieldsOf(between(loose, changed).edits)).toEqual(['answer_change 2.1.1&task_index=0'])
    expect(outside(between(loose, changed))).toEqual([])
  })

  // In a questionnaire a key is a group or an answer and stays that, and a
  // group without rows is not written. A version rebuilt from the edits holds
  // the answer of a row under a loose key, which is what `2.1.1[0]` is here.
  const stamped = value.map((item) => ({ value: item, lastEditedAt: AT }))
  const rows = fc
    .uniqueArray(fc.nat({ max: 3 }), { minLength: 1, maxLength: 3 })
    .chain((indices) =>
      fc.tuple(
        ...indices.map((index) =>
          fc
            .dictionary(
              fc.constantFrom('2.1.1', '2.1.2', '2.1.tekst', '4.2.b[1]'),
              fc.oneof({ weight: 5, arbitrary: stamped }, fc.integer({ min: 0, max: 2 })),
              { maxKeys: 3 },
            )
            .map((fields) => ({ _index: index, ...fields })),
        ),
      ),
    )
  const questionnaireState = fc
    .tuple(
      fc.dictionary(
        fc.constantFrom('0.1', '1.2', '9.1', '0.1[2]', '7.1[0]', '7.1[1]', '2.1.1[0]', '2.1.2[1]'),
        stamped,
        { maxKeys: 4 },
      ),
      fc.dictionary(fc.constantFrom('2.1', '4.2', '12.x-y', '7.1'), rows, { maxKeys: 2 }),
      fc.uniqueArray(fc.constantFrom('0', '1', '2', '2.A'), { maxLength: 3 }),
    )
    .map(([top, groups, completedTasks]) => ({
      $schema: OUTPUT_SCHEMA_URL,
      metadata: { urn: URN, createdAt: AT, completedTasks },
      answers: { ...top, ...groups },
    })) as fc.Arbitrary<AssessmentState>

  it('for any change between two states of a questionnaire', () =>
    holds(
      fc.property(questionnaireState, questionnaireState, (before, after) => {
        expect(schemaErrors(before)).toBe('')
        expect(outside(between(before, after))).toEqual([])
      }),
      5,
    ))
})

describe('changes that arrive one after the other: every edit is among the fields reported', () => {
  const row = (index: number, kind: string, who: string, why: string): Record<string, unknown> => ({
    _index: index,
    '2.1.1': answer(kind),
    '2.1.2': answer(who),
    '2.1.t': answer(why),
  })
  const twoRows = (): AssessmentState =>
    stateOf({ '2.1': [row(0, 'E-mail', 'Medewerkers', 'Nieuwsbrief.'), row(1, 'Telefoon', 'Klanten', 'Terugbellen.')] })

  function start(state: AssessmentState, annaId = 10, bramId = 20): { server: Y.Doc; anna: Y.Doc; bram: Y.Doc } {
    const server = new Y.Doc()
    server.clientID = 1
    applyStateToDoc(server, state, { isText })
    return { server, anna: replicaOf(server, annaId), bram: replicaOf(server, bramId) }
  }

  const bothAddRowTwo = (anna: Y.Doc, bram: Y.Doc): void => {
    anna.transact(() => {
      addInstance(anna, '2.1', 2)
      setValue(anna, '2.1[2]/2.1.1', 'BSN')
      setText(anna, '2.1[2]/2.1.t', 'Nodig voor de aanvraag.')
    })
    bram.transact(() => {
      addInstance(bram, '2.1', 2)
      setValue(bram, '2.1[2]/2.1.1', 'IBAN')
      setValue(bram, '2.1[2]/2.1.2', 'Leveranciers')
      setText(bram, '2.1[2]/2.1.t', 'Voor betalingen.')
    })
  }

  it('two people add the same row: the second arrival is no new row but changes in the first one', () => {
    const { server, anna, bram } = start(twoRows(), 10, 20)
    bothAddRowTwo(anna, bram)

    const first = arrival(server, () => send(anna, server))
    expect(first.edits).toEqual([
      {
        fieldId: `${FIELD}2.1&task_index=2`,
        editType: 'instance_added',
        editedBy: 'iemand',
        oldValue: null,
        newValue: { '2.1.1': { value: 'BSN' }, '2.1.t': { value: 'Nodig voor de aanvraag.' } },
      },
    ])
    expect(outside(first)).toEqual([])

    const second = arrival(server, () => send(bram, server))
    expect(second.reported).toHaveLength(1)
    expect([...(second.reported[0] as DocChanges).instances]).toEqual(['2.1[2]'])
    expect(answerChanges(second.edits)).toEqual([
      ['2.1.1&task_index=2', { value: 'BSN' }, { value: 'IBAN' }],
      ['2.1.2&task_index=2', null, { value: 'Leveranciers' }],
      ['2.1.t&task_index=2', { value: 'Nodig voor de aanvraag.' }, { value: 'Nodig voor de aanvraag.Voor betalingen.' }],
    ])
    expect(second.edits.every((edit) => edit.editType === 'answer_change')).toBe(true)
    expect(outside(second)).toEqual([])
  })

  it('two people add the same row, the other client id the higher one: the short field of the first stays', () => {
    const { server, anna, bram } = start(twoRows(), 20, 10)
    bothAddRowTwo(anna, bram)
    expect(outside(arrival(server, () => send(anna, server)))).toEqual([])

    const second = arrival(server, () => send(bram, server))
    expect(answerChanges(second.edits)).toEqual([
      ['2.1.2&task_index=2', null, { value: 'Leveranciers' }],
      ['2.1.t&task_index=2', { value: 'Nodig voor de aanvraag.' }, { value: 'Voor betalingen.Nodig voor de aanvraag.' }],
    ])
    expect(readAnswer(server, '2.1[2]/2.1.1')).toEqual({ kind: 'value', value: 'BSN' })
    expect(outside(second)).toEqual([])
  })

  it.each([
    [10, 20],
    [20, 10],
  ])('two people add the same row, client ids %i and %i, in the other order of arrival', (annaId, bramId) => {
    const { server, anna, bram } = start(twoRows(), annaId, bramId)
    bothAddRowTwo(anna, bram)
    const first = arrival(server, () => send(bram, server))
    expect(fieldsOf(first.edits)).toEqual(['instance_added 2.1&task_index=2'])
    expect(outside(first)).toEqual([])
    const second = arrival(server, () => send(anna, server))
    expect(second.edits.length).toBeGreaterThan(0)
    expect(second.edits.every((edit) => edit.editType === 'answer_change')).toBe(true)
    expect(outside(second)).toEqual([])
  })

  it('an edit in a row that someone else removed, and the cleanup after it', () => {
    const { server, anna, bram } = start(twoRows())
    removeInstance(anna, '2.1', 1)
    setValue(bram, '2.1[1]/2.1.2', 'Burgers')

    const removal = arrival(server, () => send(anna, server))
    expect(fieldsOf(removal.edits)).toEqual(['instance_removed 2.1&task_index=1'])
    expect(outside(removal)).toEqual([])

    // The answer comes without a marker, and the state gains a row with it.
    const orphan = arrival(server, () => send(bram, server))
    expect([...(orphan.reported[0] as DocChanges).answers]).toEqual(['2.1[1]/2.1.2'])
    expect((orphan.reported[0] as DocChanges).instances.size).toBe(0)
    expect(orphan.edits.map((edit) => [edit.editType, edit.fieldId.replace(FIELD, ''), edit.newValue])).toEqual([
      ['instance_added', '2.1&task_index=1', { '2.1.2': { value: 'Burgers' } }],
    ])
    expect(outside(orphan)).toEqual([])
    expect(orphansOf(server)).toEqual(['2.1[1]/2.1.2'])

    const cleanup = arrival(server, () => {
      server.transact(() => {
        for (const address of orphansOf(server)) removeAnswer(server, address)
      }, 'opruimen')
    })
    expect(fieldsOf(cleanup.edits)).toEqual(['instance_removed 2.1&task_index=1'])
    expect(outside(cleanup)).toEqual([])
    expect(orphansOf(server)).toEqual([])
    expect(valuesOf(stateFromDoc(server))).toEqual({
      '2.1': [{ _index: 0, '2.1.1': 'E-mail', '2.1.2': 'Medewerkers', '2.1.t': 'Nieuwsbrief.' }],
    })
  })

  it('the first answer in the first row of a new group, typed in a browser', () => {
    const { server, anna } = start(stateOf({}))
    setValue(anna, '2.1[0]/2.1.1', 'eerste rij')
    const seen = arrival(server, () => send(anna, server))
    expect([...(seen.reported[0] as DocChanges).instances]).toEqual(['2.1[0]'])
    expect(fieldsOf(seen.edits)).toEqual(['answer_change 2.1.1&task_index=0'])
    expect(outside(seen)).toEqual([])
    expect(orphansOf(server)).toEqual([])
  })

  it('a write that loses is reported and gives no edit: the rule holds in one direction only', () => {
    const { server, anna, bram } = start(stateOf({ '1.2': answer('ja') }))
    setValue(anna, '1.2', 'nee')
    setValue(bram, '1.2', 'onbekend')
    expect(fieldsOf(arrival(server, () => send(bram, server)).edits)).toEqual(['answer_change 1.2'])
    const lost = arrival(server, () => send(anna, server))
    expect([...(lost.reported[0] as DocChanges).answers]).toEqual(['1.2'])
    expect(lost.edits).toEqual([])
  })

  const steps = fc.array(operation, { maxLength: 8 })

  it('for any two people who each made their changes, arriving update by update', () =>
    holds(
      fc.property(sharedState, anyRule, steps, steps, fc.boolean(), (given, rule, stepsA, stepsB, annaFirst) => {
        const server = new Y.Doc()
        server.clientID = 1
        applyStateToDoc(server, given, { isText: rule })
        const outboxes = [
          { clientID: 10, steps: stepsA },
          { clientID: 20, steps: stepsB },
        ].map(({ clientID, steps: own }) => {
          const doc = replicaOf(server, clientID)
          const sent: Uint8Array[] = []
          doc.on('update', (update: Uint8Array) => sent.push(update))
          for (const step of own) run(doc, step)
          return sent
        })
        const [a, b] = outboxes as [Uint8Array[], Uint8Array[]]
        for (const update of annaFirst ? [...a, ...b] : [...b, ...a]) {
          expect(outside(arrival(server, () => Y.applyUpdate(server, update, 'remote')))).toEqual([])
        }
        const cleanup = arrival(server, () => {
          server.transact(() => {
            for (const address of orphansOf(server)) removeAnswer(server, address)
          })
        })
        expect(outside(cleanup)).toEqual([])
        expect(orphansOf(server)).toEqual([])
      }),
    ))
})
