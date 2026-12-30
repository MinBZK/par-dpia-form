import { describe, expect, it } from 'vitest'
import { ASSESSMENT_TYPE_URNS } from '../src/utils/normalizeCreateState.js'
import { isSameQuestionnaire, latestOf, renewedUrn, urnToStore, withUrn } from '../src/utils/questionnaireVersion.js'

const { dpia: DPIA, iama: IAMA } = ASSESSMENT_TYPE_URNS

describe('the version of a questionnaire', () => {
  it.each([
    ['a later one', 'urn:nl:dpia:3.0', 'urn:nl:dpia:3.1', 'urn:nl:dpia:3.1'],
    ['an earlier one', 'urn:nl:dpia:3.1', 'urn:nl:dpia:3.0', 'urn:nl:dpia:3.1'],
    ['an earlier one with a higher second number', 'urn:nl:dpia:3.0', 'urn:nl:dpia:2.9', 'urn:nl:dpia:3.0'],
    ['the same one', 'urn:nl:dpia:3.0', 'urn:nl:dpia:3.0', 'urn:nl:dpia:3.0'],
    ['numbers, not letters', 'urn:nl:dpia:3.9', 'urn:nl:dpia:3.10', 'urn:nl:dpia:3.10'],
    ['one with another number after it', 'urn:nl:dpia:3', 'urn:nl:dpia:3.1', 'urn:nl:dpia:3.1'],
    ['another questionnaire', 'urn:nl:dpia:3.0', 'urn:nl:iama:4.0', 'urn:nl:dpia:3.0'],
    ['no number', 'urn:nl:dpia:3.0', 'urn:nl:dpia:nieuw', 'urn:nl:dpia:3.0'],
  ])('is the latest of two: %s', (_name, held, offered, latest) => {
    expect(latestOf(held, offered)).toBe(latest)
  })

  it('is that of this server, unless the given one is later or unknown', () => {
    expect(renewedUrn('urn:nl:dpia:1.0')).toBe(DPIA)
    expect(renewedUrn('urn:nl:iama:1.0')).toBe(IAMA)
    expect(renewedUrn('urn:nl:dpia:99.0')).toBe('urn:nl:dpia:99.0')
    expect(renewedUrn('urn:nl:anders:1.0')).toBe('urn:nl:anders:1.0')
  })

  it.each([
    ['that of this server, for a page from before', 'urn:nl:dpia:2.9', 'urn:nl:dpia:2.9', DPIA],
    ['that of this server, for a page with a later one', DPIA, 'urn:nl:dpia:2.8', DPIA],
    ['the stored one, when it is later', DPIA, 'urn:nl:dpia:99.0', 'urn:nl:dpia:99.0'],
    ['that of this server, for one it does not have', 'urn:nl:dpia:99.0', 'urn:nl:dpia:2.8', DPIA],
    ['the stored one, for one it does not have', 'urn:nl:dpia:99.0', DPIA, DPIA],
    ['that of this server, for a first one it does not have', 'urn:nl:dpia:99.0', null, DPIA],
    ['the first one', 'urn:nl:dpia:2.9', null, 'urn:nl:dpia:2.9'],
    ['the one sent, over another questionnaire', 'urn:nl:dpia:2.9', IAMA, 'urn:nl:dpia:2.9'],
    ['the one sent, of a questionnaire it does not know', 'urn:nl:anders:1.0', null, 'urn:nl:anders:1.0'],
  ])('is stored as %s', (_name, sent, stored, expected) => {
    expect(urnToStore(sent, stored)).toBe(expected)
  })

  it('is no part of which questionnaire it is', () => {
    expect(isSameQuestionnaire('urn:nl:dpia:3.0', 'urn:nl:dpia:4.0')).toBe(true)
    expect(isSameQuestionnaire('urn:nl:dpia:3.0', 'urn:nl:iama:3.0')).toBe(false)
  })

  it('goes into a state without a change to the one given', () => {
    const state = { metadata: { urn: 'urn:nl:dpia:3.0', createdAt: 'toen' }, answers: {} }
    expect(withUrn(state, 'urn:nl:dpia:3.1')).toEqual({ metadata: { urn: 'urn:nl:dpia:3.1', createdAt: 'toen' }, answers: {} })
    expect(state.metadata.urn).toBe('urn:nl:dpia:3.0')
  })
})
