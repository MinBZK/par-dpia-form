import { describe, expect, it } from 'vitest'
import { rebaseText } from '../../src/rebase.js'

describe('rebaseText', () => {
  it('puts what one side typed into what the other side made of it', () => {
    expect(rebaseText('A C', 'A C!', 'A B C')).toBe('A B C!')
    expect(rebaseText('Een tekst.', 'Een lange tekst.', 'Een tekst. Met aanvulling.')).toBe(
      'Een lange tekst. Met aanvulling.',
    )
  })

  it('gives the text of the side that changed when the other did not', () => {
    expect(rebaseText('oud', 'nieuw', 'oud')).toBe('nieuw')
    expect(rebaseText('oud', 'oud', 'nieuw')).toBe('nieuw')
  })

  it('removes what either side removed', () => {
    expect(rebaseText('een twee drie', 'een drie', 'twee drie')).toBe('drie')
  })

  it('puts the text of the other side first at one place', () => {
    expect(rebaseText('', 'van mij', 'van hen ')).toBe('van hen van mij')
  })

  it('keeps items of a list apart when one side numbered them anew', () => {
    expect(rebaseText('1. een\n2. twee', '1. nul\n2. een\n3. twee', '1. een\n2. twee en meer')).toBe(
      '1. nul\n2. een\n3. twee en meer',
    )
  })

  it('does not double a text that both sides already hold', () => {
    expect(rebaseText('Een', 'Een zin.', 'Een zin.')).toBe('Een zin.')
    expect(rebaseText('', 'half \uD83D', 'half \uD83D')).toBe('half \uFFFD')
  })

  it('doubles what both hold as new when one of them holds more: seen twice, never gone', () => {
    expect(rebaseText('', 'getypt', 'getypt. Van een collega.')).toBe('getypt. Van een collega.getypt')
  })

  it('keeps the words of an answer that was written anew whole', () => {
    // The full stop stood in all but the last, so it goes with what was removed there.
    expect(rebaseText('Ja, want de wet eist het.', 'Nee, dat is niet nodig.', '')).toBe('Nee, dat is niet nodig')
    // So does a longer stretch in the middle.
    const base = 'Wij bewaren gegevens niet langer dan nodig.'
    expect(rebaseText(base, 'Het team bewaart dossiers niet langer dan vijf jaar.', '')).toBe(
      'Het team bewaart dossiers vijf jaar',
    )
    expect(rebaseText('De persoon mag dit', 'De betrokkene mag dit', 'De burger mag dit')).toBe(
      'De burgerbetrokkene mag dit',
    )
    expect(rebaseText('een bewaard', 'een burger bewaard', 'een ')).toBe('een burger ')
  })

  it('keeps a new word whole that begins with a word the other side removed', () => {
    const base = 'De gemeente geeft in juni advies.'
    expect(rebaseText(base, 'De gemeente geeft inzage in juni advies.', 'De gemeente geeft advies.')).toBe(
      'De gemeente geeft inzage advies.',
    )
    expect(rebaseText('Dit slaan wij op', 'Dit slaan wij opnieuw op', 'Dit slaan wij niet meer')).toBe(
      'Dit slaan wij opnieuw niet meer',
    )
  })

  it('doubles a word between two words that both replaced', () => {
    expect(rebaseText('gemeente en provincie', 'waterschap en rijk', 'bedrijf en stichting')).toBe(
      'bedrijf en stichtingwaterschap en rijk',
    )
  })

  it('keeps a correction of the other side next to a long new paragraph', () => {
    const [one, two] = ['Wij kennen de inwoner. De gegevens komen uit het register.', 'De termijn is vijf jaar.']
    const long = Array.from({ length: 300 }, (_, at) => `woord${(at * 7919) % 997}`).join(' ')
    const mine = `${one.replace('inwoner', 'burger')}\n\n${long}\n\n${two.replace('vijf', 'zeven')}`
    const theirs = `${one.replace('het register', 'de BRP')}\n\n${two}`
    expect(rebaseText(`${one}\n\n${two}`, mine, theirs)).toBe(mine.replace('het register', 'de BRP'))
  })
})
