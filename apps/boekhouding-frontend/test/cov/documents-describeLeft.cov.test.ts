import { describe, expect, it } from 'vitest'
import { FormType } from '@overheid-assessment/core'
import type { Unplaced } from '@overheid-assessment/sync'
import { createDescriber } from '../../src/documents/describeLeft'
import { answer, dpiaState, iamaState, storesOf } from '../helpers/editorTab'

const { DPIA, IAMA } = FormType
const TEXT = '1.1.1'

function start(form: FormType, state: object) {
  const stores = storesOf(form)
  stores.fill(state as any)
  return { ...stores, ...createDescriber(form, { id: 'a1', name: 'Toets' }) }
}

const text = (address: string, value: string) => ({ kind: 'answer', address, since: 1, mine: { kind: 'text', value } })
const value = (address: string, held: unknown) => ({ kind: 'answer', address, since: 1, mine: { kind: 'value', value: held } })
const left = (entry: object, reason = 'changed', more = {}) => ({ id: 1, entry, stored: { kind: 'text', value: 'Van Noor' }, reason, ...more }) as unknown as Unplaced

describe('something that is not stored, in words', () => {
  it('has the question, what somebody had and what stands there', () => {
    const { describe: tell } = start(IAMA, iamaState({ [TEXT]: answer('Van Noor') }))
    expect(tell(left(text(TEXT, 'Van mij')))).toEqual([{
      id: 1, assessmentId: 'a1', assessmentName: 'Toets', address: TEXT, question: expect.stringMatching(/^Wat is de aanleiding/),
      why: 'Iemand anders heeft dit intussen ook gewijzigd. Die wijziging is blijven staan.', mine: 'Van mij', stored: 'Van Noor',
    }])
  })

  it.each([
    ['gone', 'De rij of het antwoord waar dit bij hoorde, is intussen verwijderd.'],
    ['forbidden', 'Je mocht dit assessment toen niet wijzigen.'],
    ['hidden', 'Een ander antwoord verbergt deze vraag nu.'],
    ['too-large', 'Dit antwoord is te groot om op te slaan.'],
    ['update-refused', 'De server kon dit niet opslaan.'],
    ['ahead', 'De server kon dit niet opslaan.'],
  ])('says why: %s', (reason, why) => {
    expect(start(IAMA, iamaState()).describe(left(text(TEXT, 'x'), reason))[0]).toMatchObject({ why, stored: 'Nog niet ingevuld' })
  })

  it('says so when there is no other answer', () => {
    const [item] = start(IAMA, iamaState()).describe(left(text(TEXT, 'x'), 'changed', { stored: null }))
    expect(item.why).toBe('De rij of het antwoord waar dit bij hoorde, is intussen verwijderd.')
  })

  it('names the question that hides it', () => {
    const [item] = start(IAMA, iamaState()).describe(left(text(TEXT, 'x'), 'hidden', { by: '1.3.1' }))
    expect(item.why).toMatch(/^Een ander antwoord verbergt deze vraag nu\. Dat is het antwoord op: Is het algoritme/)
  })

  it('has nothing to copy for what was emptied, ticked, removed or not kept', () => {
    const { describe: tell } = start(IAMA, iamaState())
    const why = (entry: object, reason?: string) => tell(left(entry, reason)).map((item) => [item.why, item.mine])
    const changed = 'Iemand anders heeft dit intussen ook gewijzigd. Die wijziging is blijven staan.'
    expect(why(text(TEXT, ''))).toEqual([[`Je had dit antwoord leeggemaakt. ${changed}`, null]])
    expect(why({ kind: 'answer', address: TEXT, since: 1, mine: null })).toEqual([[`Je had dit antwoord leeggemaakt. ${changed}`, null]])
    expect(why({ kind: 'completed', address: '1', mine: true })).toEqual([[`Je had deze stap als afgerond gemarkeerd. ${changed}`, null]])
    expect(why({ kind: 'completed', address: '1', mine: false })).toEqual([[`Je had de markering als afgerond weggehaald. ${changed}`, null]])
    expect(why({ kind: 'row', address: '3.1[1]', mine: false })).toEqual([[`Je had deze rij verwijderd. ${changed}`, null]])
    expect(why({ kind: 'left', address: TEXT }, 'not-kept')).toEqual([
      ['Je browser had geen ruimte om je antwoord te bewaren. We weten alleen nog bij welke vraag het hoorde.', null],
    ])
  })

  it('shows no answer next to the mark of a step with the id of a question', () => {
    const { describe: tell, storedNow } = start(DPIA, dpiaState({ '0': answer('Inleiding') }))
    const [item] = tell(left({ kind: 'completed', address: '0', mine: true }))
    expect(item.question).toMatch(/^Inleiding/)
    expect(storedNow(item)).toBeNull()
  })

  it('asks for an image again, and never shows what is in one', () => {
    const image = { filename: 'foto.png', data: 'data:image/png;base64,AAAA', mimeType: 'image/png' }
    const [item] = start(DPIA, dpiaState()).describe(left(value('0', image)))
    expect(item).toMatchObject({ mine: null, why: expect.stringMatching(/Voeg je afbeelding zo nodig opnieuw toe\.$/) })
  })

  it('gives back what somebody typed with an image', () => {
    const image = { data: 'data:image/png;base64,AAAA', title: 'Overzicht', description: '', source: 'Eigen werk' }
    const [item] = start(DPIA, dpiaState()).describe(left(value('0', image)))
    expect(item.mine).toBe('Overzicht\nEigen werk')
  })

  it('has nothing to say about white space', () => {
    const { describe: tell } = start(IAMA, iamaState())
    expect(tell(left(text(TEXT, ' \n ')))).toEqual([])
    expect(tell(left(text(TEXT, ' x ')))).toMatchObject([{ mine: ' x ' }])
  })

  it('names the row that something was in after that went', () => {
    const rows = [{ _index: 0, '3.1.1': answer('A') }, { _index: 4, '3.1.1': answer('B') }]
    const { describe: tell, noteRows, taskStore } = start(DPIA, dpiaState({ '3.1': rows }))
    const question = () => tell(left(text('3.1[4]/3.1.1', 'x'), 'gone'))[0].question
    noteRows()
    taskStore.removeRepeatableTaskInstance('3.1[4]')
    expect(question()).toMatch(/ \(rij 2\)$/)
    // Without another row a number says nothing.
    noteRows()
    expect(tell(left(text('3.1[0]/3.1.1', 'x'), 'gone'))[0].question).not.toContain('(rij')
  })

  it('names the row, the official number and the options as the form does', () => {
    const rows = [{ _index: 0, '3.1.1': answer('A') }, { _index: 4, '3.1.1': answer('B') }]
    const { describe: tell, taskStore } = start(DPIA, dpiaState({ '3.1': rows }))
    expect(tell(left(text('3.1[4]/3.1.1', 'x')))[0]).toMatchObject({ question: expect.stringMatching(/ \(rij 2\)$/), stored: 'B' })
    expect(tell(left(text('9.9.9', 'x')))[0]).toMatchObject({ question: 'Vraag 9.9.9', stored: null })
    const official = Object.values(taskStore.flatTasks[DPIA]).find((task) => task.is_official_id)!
    expect(tell(left(text(official.id, 'x')))[0].question).toMatch(new RegExp(`^${official.id}\\. \\S`))

    const labelled = Object.values(taskStore.flatTasks[DPIA]).find((task) => task.options?.some((option) => option.label))!
    const [option] = labelled.options!
    const mine = (held: unknown) => tell(left(value(labelled.id, held)))[0].mine
    expect([mine([String(option.value), 'Anders']), mine(null)]).toEqual([`${option.label}\nAnders`, null])
  })

  it('says that there is an image where one stands now', () => {
    const image = { filename: 'foto.png', data: 'data:image/png;base64,AAAA', mimeType: 'image/png' }
    const { describe: tell } = start(DPIA, dpiaState({ '0': answer(image) }))
    expect(tell(left(text('0', 'x')))[0].stored).toBe('Een afbeelding')
  })

  it('leaves out what the form adds itself', () => {
    const { describe: tell } = start(DPIA, dpiaState())
    expect(tell(left({ kind: 'row', address: '3.1[1]', mine: true }))).toEqual([])
    expect(tell(left({ kind: 'row', address: '3.1[1]', base: null, mine: false }))).toEqual([])
    expect(tell(left({ kind: 'answer', address: '6.1.1[2]/6.1', since: 1, mine: { kind: 'raw', raw: 1 } }))).toEqual([])
  })
})
