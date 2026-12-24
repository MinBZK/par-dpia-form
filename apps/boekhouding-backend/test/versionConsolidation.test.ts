import { describe, it, expect } from 'vitest'
import { config } from '../src/config.js'
import { diffStates } from '../src/utils/diffStates.js'
import { joinsRunningVersion, type LatestVersion } from '../src/utils/versionSession.js'

const USER_A = 'user-a'
const USER_B = 'user-b'
const URN = 'urn:nl:dpia:3.0'

const answer = (value: string) => ({ value, lastEditedAt: '2026-01-01T00:00:00Z' })

function state(answers: Record<string, unknown>, completedTasks?: string[]) {
  return {
    metadata: {
      createdAt: '2026-01-01T00:00:00Z',
      urn: URN,
      ...(completedTasks && { completedTasks }),
    },
    answers,
  }
}

describe('version consolidation logic', () => {
  describe('joinsRunningVersion', () => {
    const LIMITS = { idleMinutes: 15, maxMinutes: 60 }
    const MINUTE = 60

    const latest = (overrides: Partial<LatestVersion> = {}): LatestVersion => ({
      version: 2,
      changeDescription: null,
      closed: false,
      idleSeconds: 0,
      ageSeconds: 0,
      ...overrides,
    })

    it('joins a version that was saved into a moment ago', () => {
      expect(joinsRunningVersion(latest(), {}, LIMITS)).toBe(true)
    })

    it('opens the first version after the initial one, never writes into version 1', () => {
      expect(joinsRunningVersion(latest({ version: 1 }), {}, LIMITS)).toBe(false)
    })

    it('opens a version when there is none yet', () => {
      expect(joinsRunningVersion(undefined, {}, LIMITS)).toBe(false)
    })

    it('joins up to the idle limit and not at it', () => {
      expect(joinsRunningVersion(latest({ idleSeconds: 15 * MINUTE - 1, ageSeconds: 15 * MINUTE - 1 }), {}, LIMITS)).toBe(true)
      expect(joinsRunningVersion(latest({ idleSeconds: 15 * MINUTE, ageSeconds: 15 * MINUTE }), {}, LIMITS)).toBe(false)
      expect(joinsRunningVersion(latest({ idleSeconds: 16 * MINUTE, ageSeconds: 16 * MINUTE }), {}, LIMITS)).toBe(false)
    })

    it('measures the silence from the last save, not from the opening', () => {
      expect(joinsRunningVersion(latest({ idleSeconds: 2 * MINUTE, ageSeconds: 40 * MINUTE }), {}, LIMITS)).toBe(true)
    })

    it('joins up to the maximum age and not at it, however recent the last save', () => {
      expect(joinsRunningVersion(latest({ idleSeconds: 1, ageSeconds: 60 * MINUTE - 1 }), {}, LIMITS)).toBe(true)
      expect(joinsRunningVersion(latest({ idleSeconds: 1, ageSeconds: 60 * MINUTE }), {}, LIMITS)).toBe(false)
    })

    it('follows the configured limits', () => {
      const short = { idleMinutes: 2, maxMinutes: 5 }
      expect(joinsRunningVersion(latest({ idleSeconds: 3 * MINUTE, ageSeconds: 3 * MINUTE }), {}, short)).toBe(false)
      expect(joinsRunningVersion(latest({ idleSeconds: 1 * MINUTE, ageSeconds: 6 * MINUTE }), {}, short)).toBe(false)
      expect(joinsRunningVersion(latest({ idleSeconds: 1 * MINUTE, ageSeconds: 4 * MINUTE }), {}, short)).toBe(true)
    })

    it('uses the limits from the configuration by default', () => {
      const { idleMinutes, maxMinutes } = config.versionSession
      expect(joinsRunningVersion(latest({ idleSeconds: idleMinutes * MINUTE - 1, ageSeconds: maxMinutes * MINUTE - 1 }), {})).toBe(true)
      expect(joinsRunningVersion(latest({ idleSeconds: idleMinutes * MINUTE }), {})).toBe(false)
      expect(joinsRunningVersion(latest({ ageSeconds: maxMinutes * MINUTE }), {})).toBe(false)
    })

    it('opens a version when the owner asks for one', () => {
      expect(joinsRunningVersion(latest(), { forceNewVersion: true }, LIMITS)).toBe(false)
    })

    it('opens a version for a save that carries a description, such as a restore', () => {
      expect(joinsRunningVersion(latest(), { changeDescription: 'Hersteld naar versie 3' }, LIMITS)).toBe(false)
    })

    it('leaves a version that has a description alone', () => {
      expect(joinsRunningVersion(latest({ changeDescription: 'Mijlpaal' }), {}, LIMITS)).toBe(false)
    })

    it('never joins a version whose closing is recorded, however recent its last save', () => {
      expect(joinsRunningVersion(latest({ closed: true }), {}, LIMITS)).toBe(false)
      expect(joinsRunningVersion(latest({ closed: true, version: 1 }), {}, LIMITS)).toBe(false)
    })
  })

  describe('edits accumulate during consolidation', () => {
    it('produces separate edits for each field change across saves', () => {
      const s0 = state({})
      const s1 = state({ '0.1': answer('Inleiding') })
      const s2 = state({ '0.1': answer('Inleiding'), '0.2': answer('Beschrijving') })

      const edits1 = diffStates(s0, s1, USER_A)
      const edits2 = diffStates(s1, s2, USER_A)

      expect(edits1).toHaveLength(1)
      expect(edits1[0].fieldId).toBe(`${URN}?=task_id=0.1`)

      expect(edits2).toHaveLength(1)
      expect(edits2[0].fieldId).toBe(`${URN}?=task_id=0.2`)
    })

    it('tracks overwritten values correctly across consolidated saves', () => {
      const s0 = state({})
      const s1 = state({ '1.1': answer('Eerste versie') })
      const s2 = state({ '1.1': answer('Gecorrigeerd') })

      const edits1 = diffStates(s0, s1, USER_A)
      const edits2 = diffStates(s1, s2, USER_A)

      expect(edits1[0]).toMatchObject({ oldValue: null, newValue: answer('Eerste versie') })
      expect(edits2[0]).toMatchObject({ oldValue: answer('Eerste versie'), newValue: answer('Gecorrigeerd') })
    })
  })

  describe('multi-user scenario', () => {
    it('different users editing different fields produces separate edits', () => {
      const base = state({ '0.1': answer('Inleiding') })
      const afterA = state({ '0.1': answer('Aangepaste inleiding') })
      const afterB = state({ '0.1': answer('Aangepaste inleiding'), '0.2': answer('Beschrijving') })

      const editsA = diffStates(base, afterA, USER_A)
      const editsB = diffStates(afterA, afterB, USER_B)

      expect(editsA).toHaveLength(1)
      expect(editsA[0]).toMatchObject({ fieldId: `${URN}?=task_id=0.1`, editedBy: USER_A })

      expect(editsB).toHaveLength(1)
      expect(editsB[0]).toMatchObject({ fieldId: `${URN}?=task_id=0.2`, editedBy: USER_B })
    })

    it('same field edited by two users shows both edits with correct attribution', () => {
      const s0 = state({ '1.1': answer('Origineel') })
      const s1 = state({ '1.1': answer('Door Sam') })
      const s2 = state({ '1.1': answer('Door Noor') })

      const editsA = diffStates(s0, s1, USER_A)
      const editsB = diffStates(s1, s2, USER_B)

      expect(editsA[0]).toMatchObject({ editedBy: USER_A, oldValue: answer('Origineel'), newValue: answer('Door Sam') })
      expect(editsB[0]).toMatchObject({ editedBy: USER_B, oldValue: answer('Door Sam'), newValue: answer('Door Noor') })
    })
  })

  describe('consolidation preserves edit history correctly', () => {
    it('consolidated saves produce independent edits that can be collapsed in the UI', () => {
      const s0 = state({ '1.1': answer('Eerste') })
      const s1 = state({ '1.1': answer('Tweede') })
      const s2 = state({ '1.1': answer('Derde') })

      const edits1 = diffStates(s0, s1, USER_A)
      const edits2 = diffStates(s1, s2, USER_A)

      expect(edits1[0]).toMatchObject({ oldValue: answer('Eerste'), newValue: answer('Tweede') })
      expect(edits2[0]).toMatchObject({ oldValue: answer('Tweede'), newValue: answer('Derde') })
    })

    it('same field edited back to original produces two edits that cancel out', () => {
      const s0 = state({ '1.1': answer('Origineel') })
      const s1 = state({ '1.1': answer('Gewijzigd') })
      const s2 = state({ '1.1': answer('Origineel') })

      expect(diffStates(s0, s1, USER_A)).toHaveLength(1)
      expect(diffStates(s1, s2, USER_A)).toHaveLength(1)
    })

    it('mixed field edits across consolidated saves track each field independently', () => {
      const s0 = state({ '0.1': answer('A'), '0.2': answer('X') })
      const s1 = state({ '0.1': answer('B'), '0.2': answer('X') })
      const s2 = state({ '0.1': answer('B'), '0.2': answer('Y') })

      const edits1 = diffStates(s0, s1, USER_A)
      const edits2 = diffStates(s1, s2, USER_A)

      expect(edits1).toHaveLength(1)
      expect(edits1[0].fieldId).toBe(`${URN}?=task_id=0.1`)

      expect(edits2).toHaveLength(1)
      expect(edits2[0].fieldId).toBe(`${URN}?=task_id=0.2`)
    })
  })

  describe('navigation-only saves do not create edits', () => {
    it('changing only metadata timestamp produces no edits', () => {
      const s1 = { metadata: { createdAt: '2026-01-01', urn: URN }, answers: { '0.1': answer('X') } }
      const s2 = { metadata: { createdAt: '2026-01-02', urn: URN }, answers: { '0.1': answer('X') } }
      expect(diffStates(s1, s2, USER_A)).toEqual([])
    })
  })
})
