import { expect, it } from 'vitest'
import { caretAfterChange } from '../../src/utils/caret'

it.each([
  ['a change behind it', 'Klanten van', 'Klanten van X', 'Kla'.length, 3],
  ['a change in front of it', 'Klanten van', 'De Klanten van', 'Kla'.length, 6],
  ['text at the end where it stands', 'Klanten', 'Klanten van', 7, 7],
  ['changes on both sides', 'Klanten van', 'De Klant', 5, 5],
  ['a shorter text', 'Klanten van', 'Nee', 5, 3],
])('gives the place of the caret after %s', (_what, before, after, caret, expected) => {
  expect(caretAfterChange(before, after, caret)).toBe(expected)
})
