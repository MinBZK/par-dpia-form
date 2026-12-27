import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { checkDoc, orphansOf } from '../src/check.js'
import { answerText, rootsOf } from '../src/layout.js'
import { applyStateToDoc, stateFromDoc } from '../src/translate.js'
import type { AssessmentState } from '../src/types.js'
import { addInstance, removeAnswer, removeInstance, setText, setValue, typeInText } from '../src/write.js'
import { exchange, replicaOf } from './helpers/replicas.js'
import { answer, isText, stateOf, valuesOf } from './helpers/states.js'

// The outcome of a concurrent write depends on the client ids: with equal
// clocks the higher id wins a map key and the lower id's text comes first.
// These tests fix the ids, so each expectation is the exact outcome.
const SERVER = 1
const ANNA = 10
const BRAM = 20
const LATE = 30

interface Two {
  anna: Y.Doc
  bram: Y.Doc
}

function start(state: AssessmentState): Two & { server: Y.Doc } {
  const server = new Y.Doc()
  server.clientID = SERVER
  applyStateToDoc(server, state, { isText })
  return { server, anna: replicaOf(server, ANNA), bram: replicaOf(server, BRAM) }
}

/** Both replicas hold the same, well-formed document: give its answers. */
function outcome(a: Y.Doc, b: Y.Doc): unknown {
  expect(checkDoc(a)).toEqual([])
  expect(checkDoc(b)).toEqual([])
  expect(JSON.stringify(stateFromDoc(b))).toBe(JSON.stringify(stateFromDoc(a)))
  expect(orphansOf(b)).toEqual(orphansOf(a))
  return valuesOf(stateFromDoc(a))
}

const row = (index: number, kind: string, who: string, why: string): Record<string, unknown> => ({
  _index: index,
  '2.1.1': answer(kind),
  '2.1.2': answer(who),
  '2.1.t': answer(why),
})
const twoRows = (): AssessmentState =>
  stateOf({
    '2.1': [
      row(0, 'E-mailadres', 'Medewerkers', 'Voor de nieuwsbrief.'),
      row(1, 'Telefoon', 'Klanten', 'Wij bellen klanten terug.'),
    ],
  })
const ROW_0 = { _index: 0, '2.1.1': 'E-mailadres', '2.1.2': 'Medewerkers', '2.1.t': 'Voor de nieuwsbrief.' }

describe('known limitations, to decide on before live typing ships', () => {
  it('S1: two people add a row at the same time and get one row with both their work in it', () => {
    const { anna, bram } = start(twoRows())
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
    exchange(anna, bram)

    // Anna's "BSN" is gone, and the two explanations are glued together.
    expect(outcome(anna, bram)).toEqual({
      '2.1': [
        ROW_0,
        { _index: 1, '2.1.1': 'Telefoon', '2.1.2': 'Klanten', '2.1.t': 'Wij bellen klanten terug.' },
        { _index: 2, '2.1.1': 'IBAN', '2.1.2': 'Leveranciers', '2.1.t': 'Nodig voor de aanvraag.Voor betalingen.' },
      ],
    })
    expect(orphansOf(anna)).toEqual([])
  })

  it('S12: when one of the two removes that row again before the merge, the client ids decide over the row of the other', () => {
    const bothAdd = (annaId: number, bramId: number): { anna: Y.Doc; bram: Y.Doc } => {
      const { server } = start(twoRows())
      const anna = replicaOf(server, annaId)
      const bram = replicaOf(server, bramId)
      anna.transact(() => {
        addInstance(anna, '2.1', 2)
        setValue(anna, '2.1[2]/2.1.1', 'BSN')
        setValue(anna, '2.1[2]/2.1.2', 'Aanvragers')
        setText(anna, '2.1[2]/2.1.t', 'Nodig voor de aanvraag.')
      })
      bram.transact(() => {
        addInstance(bram, '2.1', 2)
        setValue(bram, '2.1[2]/2.1.1', 'IBAN')
      })
      removeInstance(bram, '2.1', 2)
      exchange(anna, bram)
      return { anna, bram }
    }
    const rowTwo = (doc: Y.Doc): unknown => (valuesOf(stateFromDoc(doc)) as { '2.1': unknown[] })['2.1'][2]

    // Bram has the higher id: his marker and his "IBAN" replaced Anna's, and
    // his removal took them. What is left of Anna's row has no marker.
    const lost = bothAdd(ANNA, BRAM)
    expect(rowTwo(lost.anna)).toEqual({ _index: 2, '2.1.2': 'Aanvragers', '2.1.t': 'Nodig voor de aanvraag.' })
    expect(orphansOf(lost.anna)).toEqual(['2.1[2]/2.1.2', '2.1[2]/2.1.t'])
    removeInstance(lost.anna, '2.1', 2)
    exchange(lost.anna, lost.bram)
    expect(rowTwo(lost.bram)).toBeUndefined()
    outcome(lost.anna, lost.bram)

    // Anna has the higher id: Bram only removed what was his, and her row is whole.
    const kept = bothAdd(BRAM, ANNA)
    expect(rowTwo(kept.anna)).toEqual({
      _index: 2,
      '2.1.1': 'BSN',
      '2.1.2': 'Aanvragers',
      '2.1.t': 'Nodig voor de aanvraag.',
    })
    expect(orphansOf(kept.anna)).toEqual([])
    outcome(kept.anna, kept.bram)
  })

  it('S13: a short field that one person fills in while another fills it in and clears it: the client ids decide', () => {
    const typedAndCleared = (annaId: number, bramId: number): unknown => {
      const { server } = start(stateOf({ '1.2': answer('ja') }))
      const anna = replicaOf(server, annaId)
      const bram = replicaOf(server, bramId)
      setValue(anna, '1.2', 'nee')
      setValue(bram, '1.2', 'misschien')
      removeAnswer(bram, '1.2')
      exchange(anna, bram)
      return outcome(anna, bram)
    }
    expect(typedAndCleared(ANNA, BRAM)).toEqual({})
    expect(typedAndCleared(BRAM, ANNA)).toEqual({ '1.2': 'nee' })
  })

  it('S14: setText makes the text equal to what it is given, so an editor that lags behind undoes a change it has not shown', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('A C') }))
    setText(bram, '9.1', 'A B C')
    exchange(anna, bram)
    // Anna's document holds "A B C", her editor still shows "A C". She types "!".
    setText(anna, '9.1', 'A C!')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': 'A C!' })
  })

  it('S4: an index that is used again receives the late edits meant for the row it had before', () => {
    const { server, anna, bram } = start(twoRows())
    const late = replicaOf(server, LATE)

    removeInstance(anna, '2.1', 1)
    exchange(anna, bram)
    bram.transact(() => {
      addInstance(bram, '2.1', 1)
      setValue(bram, '2.1[1]/2.1.1', 'Kenteken')
    })
    setText(late, '2.1[1]/2.1.t', 'Wij bellen klanten ALTIJD terug.')
    exchange(bram, late)
    exchange(anna, bram)

    // "ALTIJD " was typed in the removed telephone row. It now sits in the new row.
    expect(outcome(anna, bram)).toEqual({
      '2.1': [ROW_0, { _index: 1, '2.1.1': 'Kenteken', '2.1.t': 'ALTIJD ' }],
    })
    expect(orphansOf(anna)).toEqual([])
  })

  it('S10: an edit at three places at once replaces everything between the first and the last', () => {
    const lines = 'Naam\nAdres\nTelefoon'
    const list = '- Naam\n- Adres\n- Telefoon'

    const typed = start(stateOf({ '9.1': answer(lines) }))
    setText(typed.anna, '9.1', list)
    setText(typed.bram, '9.1', 'Naam\nAdres en postcode\nTelefoon')
    exchange(typed.anna, typed.bram)
    // Bram's words are kept, but they are no longer behind "Adres".
    expect(outcome(typed.anna, typed.bram)).toEqual({ '9.1': ' en postcode- Naam\n- Adres\n- Telefoon' })

    const removed = start(stateOf({ '9.1': answer(lines) }))
    setText(removed.anna, '9.1', list)
    setText(removed.bram, '9.1', 'Naam\nTelefoon')
    exchange(removed.anna, removed.bram)
    // The line Bram removed is back.
    expect(outcome(removed.anna, removed.bram)).toEqual({ '9.1': list })
  })

  it('S9: two replicas that each build the document from the same state double every text', () => {
    const state = stateOf({ '0.1': answer('kort'), '9.1': answer('Bestaand antwoord.') })
    const anna = new Y.Doc()
    anna.clientID = ANNA
    const bram = new Y.Doc()
    bram.clientID = BRAM
    applyStateToDoc(anna, state, { isText })
    applyStateToDoc(bram, state, { isText })
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '0.1': 'kort', '9.1': 'Bestaand antwoord.Bestaand antwoord.' })
  })
})

describe('a document has one line of descent', () => {
  it('S15: two replicas that each write the same state over the document double the edit to a text', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('Een tekst.') }))
    const restored = stateOf({ '9.1': answer('Een tekst. Hersteld.'), '9.2.t': answer('Nieuw tekstveld') })
    applyStateToDoc(anna, restored, { isText })
    applyStateToDoc(bram, restored, { isText })
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': 'Een tekst. Hersteld. Hersteld.', '9.2.t': 'Nieuw tekstveldNieuw tekstveld' })
  })

  it('S16: a replica of the document as it was before a rebuild doubles every text of the rebuilt one', () => {
    const state = stateOf({
      '9.1': answer('Bestaande tekst.'),
      '1.2': answer('ja'),
      '2.1': [{ _index: 0, '2.1.t': answer('rij') }],
    })
    const { server, anna } = start(state)
    setText(anna, '9.1', 'Bestaande tekst. Offline getypt.')

    const rebuilt = new Y.Doc()
    rebuilt.clientID = 2
    applyStateToDoc(rebuilt, stateFromDoc(server, { previous: state }), { isText })
    exchange(rebuilt, anna)

    // Nothing in the document tells the two apart: it follows the layout.
    expect(outcome(rebuilt, anna)).toEqual({
      '1.2': 'ja',
      '2.1': [{ _index: 0, '2.1.t': 'rijrij' }],
      '9.1': 'Bestaande tekst. Offline getypt.Bestaande tekst.',
    })
  })
})

describe('what a client that follows the questionnaire never does', () => {
  it('a key written as an answer by one and as a group by the other gives a document that stateFromDoc refuses', () => {
    const { anna, bram } = start(stateOf({}))
    setValue(anna, '2.1', 'een antwoord')
    addInstance(bram, '2.1', 0)
    exchange(anna, bram)
    for (const doc of [anna, bram]) {
      expect(checkDoc(doc)).toEqual([{ kind: 'answer-and-group', where: '2.1' }])
      expect(() => stateFromDoc(doc)).toThrow('answer-and-group at 2.1')
    }
  })
})

describe('a row removed while someone edits it', () => {
  it('S2: what was typed in the meantime stays, as an answer without a row marker', () => {
    const { anna, bram } = start(twoRows())
    removeInstance(anna, '2.1', 1)
    setText(bram, '2.1[1]/2.1.t', 'Wij bellen klanten terug als zij daarom vragen.')
    exchange(anna, bram)

    expect(outcome(anna, bram)).toEqual({ '2.1': [ROW_0, { _index: 1, '2.1.t': ' als zij daarom vragen' }] })
    expect(orphansOf(anna)).toEqual(['2.1[1]/2.1.t'])
    expect(rootsOf(anna).instances.has('2.1[1]')).toBe(false)
  })

  it('S3: a short field that was changed in the meantime stays too', () => {
    const { anna, bram } = start(twoRows())
    removeInstance(anna, '2.1', 1)
    setValue(bram, '2.1[1]/2.1.2', 'Burgers')
    exchange(anna, bram)

    expect(outcome(anna, bram)).toEqual({ '2.1': [ROW_0, { _index: 1, '2.1.2': 'Burgers' }] })
    expect(orphansOf(anna)).toEqual(['2.1[1]/2.1.2'])
  })

  it('S11: the same for a repeatable question without sub-questions, whose answer has the address of its row', () => {
    const points = '1.actiepunten.tekst'
    const { anna, bram } = start(
      stateOf({
        [points]: [{ _index: 0 }, { _index: 1 }],
        [`${points}[0]`]: answer('Eerste punt.'),
        [`${points}[1]`]: answer('Tweede punt.'),
      }),
    )
    removeInstance(anna, points, 1)
    setText(bram, `${points}[1]`, 'Tweede punt, met een aanvulling.')
    exchange(anna, bram)

    // The form does not show this answer: it only shows the rows it is told about.
    expect(outcome(anna, bram)).toEqual({
      [points]: [{ _index: 0 }],
      [`${points}[0]`]: 'Eerste punt.',
      [`${points}[1]`]: ', met een aanvulling',
    })
    expect(orphansOf(anna)).toEqual([`${points}[1]`])

    removeInstance(bram, points, 1)
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ [points]: [{ _index: 0 }], [`${points}[0]`]: 'Eerste punt.' })
    expect(orphansOf(anna)).toEqual([])
  })

  it('a write in a row that this document no longer has brings the row back, marker included', () => {
    const { anna, bram } = start(twoRows())
    removeInstance(anna, '2.1', 1)
    exchange(anna, bram)
    // Bram's form still shows the row when he types.
    setValue(bram, '2.1[1]/2.1.2', 'Burgers')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '2.1': [ROW_0, { _index: 1, '2.1.2': 'Burgers' }] })
    expect(orphansOf(anna)).toEqual([])
  })

  it('the first answer in the default row of a group without rows comes with its marker', () => {
    const { server, anna, bram } = start(stateOf({}))
    setValue(anna, '2.1[0]/2.1.1', 'eerste rij')
    setText(bram, '2.1[0]/2.1.t', 'Ook in de eerste rij.')
    exchange(anna, bram)
    exchange(server, anna)
    expect(outcome(server, bram)).toEqual({
      '2.1': [{ _index: 0, '2.1.1': 'eerste rij', '2.1.t': 'Ook in de eerste rij.' }],
    })
    expect(orphansOf(server)).toEqual([])
  })

  it('removing the row once more, where the leftovers are known, completes the removal', () => {
    const { anna, bram } = start(twoRows())
    removeInstance(anna, '2.1', 1)
    setText(bram, '2.1[1]/2.1.t', 'Wij bellen klanten terug als zij daarom vragen.')
    setValue(bram, '2.1[1]/2.1.2', 'Burgers')
    exchange(anna, bram)

    expect(removeInstance(anna, '2.1', 1)).toBe(true)
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '2.1': [ROW_0] })
    expect(orphansOf(bram)).toEqual([])
  })
})

describe('open text merges per character', () => {
  it('S5: two people typing in the same answer both keep their words', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('De verwerking is noodzakelijk.') }))
    setText(anna, '9.1', 'De verwerking is strikt noodzakelijk.')
    setText(bram, '9.1', 'De verwerking is noodzakelijk. Zie ook hoofdstuk 4.')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': 'De verwerking is strikt noodzakelijk. Zie ook hoofdstuk 4.' })
  })

  it('two people who start the same empty answer at the same time both keep their words', () => {
    const { anna, bram } = start(stateOf({}))
    setText(anna, '9.1', 'Anna typt dit.')
    setText(bram, '9.1', 'Bram typt dat.')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': 'Anna typt dit.Bram typt dat.' })
  })

  it('S7: making words bold does not undo what someone else changed between them', () => {
    const before = 'Dit is een belangrijk woord in de zin.'
    const bold = 'Dit is een **belangrijk woord** in de zin.'

    const inserted = start(stateOf({ '9.1': answer(before) }))
    setText(inserted.anna, '9.1', bold)
    setText(inserted.bram, '9.1', 'Dit is een belangrijk nieuw woord in de zin.')
    exchange(inserted.anna, inserted.bram)
    expect(outcome(inserted.anna, inserted.bram)).toEqual({ '9.1': 'Dit is een **belangrijk nieuw woord** in de zin.' })

    const deleted = start(stateOf({ '9.1': answer(before) }))
    setText(deleted.anna, '9.1', bold)
    setText(deleted.bram, '9.1', 'Dit is een woord in de zin.')
    exchange(deleted.anna, deleted.bram)
    expect(outcome(deleted.anna, deleted.bram)).toEqual({ '9.1': 'Dit is een **woord** in de zin.' })
  })

  it('S8: an answer that is removed while someone types in it keeps what was typed', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('Oude tekst.') }))
    removeAnswer(anna, '9.1')
    setText(bram, '9.1', 'Oude tekst. Met aanvulling.')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': ' Met aanvulling.' })
    expect(rootsOf(anna).answers.has('9.1')).toBe(false)
  })

  it('S17: a value written while someone types in the same answer stays hidden behind what was typed', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('Oude tekst.') }))
    setValue(anna, '9.1', ['a', 'b'])
    setText(bram, '9.1', 'Oude tekst. Met aanvulling.')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': ' Met aanvulling.' })
    expect(rootsOf(anna).answers.get('9.1')).toEqual({ v: ['a', 'b'] })

    // The value shows once the text is empty.
    answerText(bram, '9.1').delete(0, ' Met aanvulling.'.length)
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': ['a', 'b'] })
  })

  it('a state written over the document while someone types keeps what was typed', () => {
    const { server, bram } = start(stateOf({ '9.1': answer('De verwerking is noodzakelijk.') }))
    setText(bram, '9.1', 'De verwerking is noodzakelijk. Zie ook hoofdstuk 4.')
    applyStateToDoc(server, stateOf({ '9.1': answer('De verwerking is strikt noodzakelijk.') }), { isText })
    exchange(server, bram)
    expect(outcome(server, bram)).toEqual({ '9.1': 'De verwerking is strikt noodzakelijk. Zie ook hoofdstuk 4.' })
  })

  it('an editor bound to the text sees the changes of the other side as a delta', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('De verwerking is noodzakelijk.') }))
    const deltas: unknown[] = []
    answerText(anna, '9.1').observe((event) => deltas.push(event.delta))
    setText(bram, '9.1', 'De verwerking is strikt noodzakelijk.')
    exchange(anna, bram)
    expect(deltas).toEqual([[{ retain: 17 }, { insert: 'strikt ' }]])
  })
})

describe('an edit in the editor is written by position', () => {
  const type = (doc: Y.Doc, value: string, caret: number): void => {
    typeInText(doc, '9.1', value, caret)
  }
  /** Two edits at the same time, the carets as "|": the outcome when Anna's id is the lower one, and when Bram's is. */
  const together = (text: string, annas: string, brams: string): unknown[] =>
    ([(both) => both, ({ anna, bram }) => ({ anna: bram, bram: anna })] as ((both: Two) => Two)[]).map((order) => {
      const { anna, bram } = order(start(stateOf({ '9.1': answer(text) })))
      type(anna, annas.replace('|', ''), annas.indexOf('|'))
      type(bram, brams.replace('|', ''), brams.indexOf('|'))
      exchange(anna, bram)
      return (outcome(anna, bram) as { '9.1': unknown })['9.1']
    })

  it('S10 as an editor reports it: the lines a colleague changes meanwhile stay as the colleague left them', () => {
    const list = '- Naam\n- Adres\n- Telefoon'
    const typed = start(stateOf({ '9.1': answer('Naam\nAdres\nTelefoon') }))
    type(typed.anna, list, list.length)
    type(typed.bram, 'Naam\nAdres en postcode\nTelefoon', 22)
    exchange(typed.anna, typed.bram)
    expect(outcome(typed.anna, typed.bram)).toEqual({ '9.1': '- Naam\n- Adres en postcode\n- Telefoon' })

    const removed = start(stateOf({ '9.1': answer('Naam\nAdres\nTelefoon') }))
    type(removed.anna, list, list.length)
    type(removed.bram, 'Naam\nTelefoon', 5)
    exchange(removed.anna, removed.bram)
    // The mark Anna put before the line stays where the line was.
    expect(outcome(removed.anna, removed.bram)).toEqual({ '9.1': '- Naam\n- - Telefoon' })
  })

  it('S18: a new item in a numbered list, while a colleague types in a later one', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('1. een\n2. twee\n3. drie') }))
    type(anna, '1. een\n2. \n3. twee\n4. drie', 10)
    type(bram, '1. een\n2. twee en meer\n3. drie', 22)
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': '1. een\n2. \n3. twee en meer\n4. drie' })
  })

  it('S19: an empty line more, while a colleague types on the empty line below', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('A\n\nB') }))
    // Anna presses Enter behind "A", Bram types on the line between the two.
    type(anna, 'A\n\n\nB', 2)
    type(bram, 'A\nx\nB', 3)
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': 'A\n\nx\nB' })
  })

  it('S20: a text with Windows line breaks keeps them, also around what two people type', () => {
    const { anna, bram } = start(stateOf({ '9.1': answer('een\r\ntwee\r\ndrie') }))
    type(anna, 'een!\ntwee\ndrie', 4)
    // Enter behind "twee".
    type(bram, 'een\ntwee\n\ndrie', 9)
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '9.1': 'een!\r\ntwee\n\r\ndrie' })
  })

  const LIST = '1. een\n2. twee\n3. drie'
  const ENTER = '1. een\n2. |\n3. twee\n4. drie'

  it('S21: a new item in a numbered list, while a colleague types right before or behind it', () => {
    const before = '1. een\n2. \n3. de twee\n4. drie'
    expect(together(LIST, ENTER, '1. een\n2. de |twee\n3. drie')).toEqual([before, before])
    const behind = '1. een en meer\n2. \n3. twee\n4. drie'
    expect(together(LIST, ENTER, '1. een en meer|\n2. twee\n3. drie')).toEqual([behind, behind])
  })

  it('S22: two people add an item to one numbered list, and only the numbers can be double until the next edit', () => {
    const both = '1. een\n2. \n3. twee\n4. \n4. drie'
    const third = '1. een\n2. twee\n3. |\n4. drie'
    expect(together(LIST, ENTER, third)).toEqual([both, both])
    expect(together(`${LIST}\n4. vier`, `${ENTER}\n5. vier`, `${third}\n5. vier`)).toEqual([
      `${both}\n55. vier`,
      `${both}\n55. vier`,
    ])
    const same = '1. een\n2. \n3. \n3. twee\n44. drie'
    expect(together(LIST, ENTER, ENTER)).toEqual([same, same])
  })

  it('S23: a text in the place of an old one stays whole when a colleague removes or replaces the old one', () => {
    const old = 'Kop. De gegevens worden bewaard.'
    const typed = 'Kop. Er is geen bewaartermijn afgesproken.|'
    // The full stop stood there already, so it goes with the old sentence.
    const removed = 'Kop. Er is geen bewaartermijn afgesproken'
    expect(together(old, typed, 'Kop. |')).toEqual([removed, removed])
    const added = 'Kop.  vijf jaarEr is geen bewaartermijn afgesproken.'
    expect(together(old, typed, 'Kop. De gegevens worden vijf jaar| bewaard.')).toEqual([added, added])
    expect(together('Een persoon mag dit.', 'Een betrokkene| mag dit.', 'Een burger| mag dit.')).toEqual([
      'Een betrokkeneburger mag dit.',
      'Een burgerbetrokkene mag dit.',
    ])
  })
})

describe('short fields and choices are last-writer-wins', () => {
  it('S6: of two values written at the same time the one with the higher client id stays', () => {
    const { anna, bram } = start(stateOf({ '1.2': answer('ja') }))
    setValue(anna, '1.2', 'nee')
    setValue(bram, '1.2', 'onbekend')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '1.2': 'onbekend' })
  })

  it('a list of choices is one value: ticking different boxes at the same time keeps one list', () => {
    const { anna, bram } = start(stateOf({ '1.3': answer(['a']) }))
    setValue(anna, '1.3', ['a', 'b'])
    setValue(bram, '1.3', ['a', 'c'])
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '1.3': ['a', 'c'] })
  })

  it('a value written while someone else removes the answer stays', () => {
    const { anna, bram } = start(stateOf({ '1.2': answer('ja') }))
    removeAnswer(bram, '1.2')
    setValue(anna, '1.2', 'nee')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '1.2': 'nee' })
  })

  it('an answer with content that two people both write as text does not double', () => {
    const { anna, bram } = start(stateOf({ '1.4': answer('Bestaand antwoord.') }))
    setText(anna, '1.4', 'Bestaand antwoord. Van Anna.')
    setText(bram, '1.4', 'Bestaand antwoord. Van Bram.')
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({ '1.4': 'Bestaand antwoord. Van Bram.' })
  })

  it('different fields never touch each other', () => {
    const { anna, bram } = start(twoRows())
    setValue(anna, '2.1[0]/2.1.1', 'Postadres')
    setValue(bram, '2.1[0]/2.1.2', 'Burgers')
    addInstance(anna, '2.1', 2)
    addInstance(bram, '2.1', 3)
    exchange(anna, bram)
    expect(outcome(anna, bram)).toEqual({
      '2.1': [
        { ...ROW_0, '2.1.1': 'Postadres', '2.1.2': 'Burgers' },
        { _index: 1, '2.1.1': 'Telefoon', '2.1.2': 'Klanten', '2.1.t': 'Wij bellen klanten terug.' },
        { _index: 2 },
        { _index: 3 },
      ],
    })
  })
})
