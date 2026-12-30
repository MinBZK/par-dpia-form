import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { LAYOUT_VERSION, OUTPUT_SCHEMA_URL, stateFromDoc } from '@overheid-assessment/sync'
import { db } from '../../src/db/connection.js'
import { assessmentDocuments } from '../../src/db/schema.js'
import { MAX_GENERATION } from '../../src/documents/documentCodec.js'
import { writeDocument } from '../../src/documents/documentService.js'
import type { EditRecord } from '../../src/utils/diffStates.js'
import { createAssessment, createProject, createUser } from '../helpers/fixtures.js'
import { truncateAll } from '../helpers/testDb.js'

const URN = 'urn:nl:dpia:3.0'
const AT = '2026-01-01T00:00:00.000Z'
const answer = (value: unknown) => ({ value, lastEditedAt: AT })
const stateOf = (answers: Record<string, unknown>, urn = URN) => ({
  $schema: OUTPUT_SCHEMA_URL,
  metadata: { urn, createdAt: AT },
  answers,
})

const log = { info: vi.fn(), warn: vi.fn() }
let assessmentId: string

beforeEach(async () => {
  await truncateAll(process.env.DATABASE_SERVER_FULL!)
  vi.clearAllMocks()
  const user = await createUser()
  const project = await createProject(user.id)
  assessmentId = (await createAssessment(project.id, user.id)).id
})

/** A save that takes the assessment from one revision to the next. */
const save = (state: unknown, lockedRevision: number, revision = lockedRevision + 1, edits: EditRecord[] = []) =>
  db.transaction(tx => writeDocument(tx, { assessmentId, state, edits, lockedRevision, revision, log }))

const rows = () => db.select().from(assessmentDocuments)

function read(bytes: Uint8Array, previous: ReturnType<typeof stateOf>) {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, bytes)
  return stateFromDoc(doc, { previous })
}

describe('writeDocument', () => {
  it('makes one row at the first save and overwrites it after that', async () => {
    const first = stateOf({ '1.1': answer('Een voorstel') })
    const second = stateOf({ '1.1': answer('Een beter voorstel') })

    const created = await save(first, 1)
    expect(created.kind).toBe('created')
    const [before] = await rows()
    expect(before).toMatchObject({ assessmentInstanceId: assessmentId, generation: 1, layout: LAYOUT_VERSION, revision: 2, seq: 0 })
    expect(read(before.state, first)).toEqual(first)
    expect(before.updatedAt).toEqual(before.createdAt)

    expect((await save(second, 2)).kind).toBe('updated')
    const after = await rows()
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ generation: 1, revision: 3, lineage: before.lineage, seq: 1, createdAt: before.createdAt })
    expect(after[0].updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime())
    expect(read(after[0].state, second)).toEqual(second)
    expect(log.info).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('stores the bytes the document was encoded to', async () => {
    const outcome = await save(stateOf({ '1.1': answer('é 😀 \\x00 \' " \n') }), 1)
    expect(outcome).toMatchObject({ kind: 'created' })
    const [row] = await rows()
    expect(Buffer.compare(row.state, (outcome as { state: Uint8Array }).state)).toBe(0)
  })

  it('stores a document of 5 MB', async () => {
    const image = { data: `data:image/png;base64,${'A'.repeat(5 * 1024 * 1024)}`, title: 'Gegevensstromen' }
    const state = stateOf({ '0.4': answer(image) })
    await save(state, 1)
    const [row] = await rows()
    expect(row.state.length).toBeGreaterThan(5 * 1024 * 1024)
    expect(read(row.state, state)).toEqual(state)
  })

  it('only corrects the revision when the document holds the state already', async () => {
    const state = stateOf({ '1.1': answer('Een voorstel') })
    await save(state, 1)
    const [before] = await rows()

    expect((await save(state, 2)).kind).toBe('unchanged')
    const [after] = await rows()
    expect(after).toEqual({ ...before, revision: 3, updatedAt: expect.any(Date) })
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime())
  })

  it('leaves the row alone when the revision is right as well', async () => {
    const state = stateOf({ '1.1': answer('Een voorstel') })
    await save(state, 1)
    const before = await rows()
    expect((await save(state, 2, 2)).kind).toBe('unchanged')
    expect(await rows()).toEqual(before)
  })

  it('catches up with saves that went past it, and says how many', async () => {
    await save(stateOf({ '1.1': answer('Een voorstel') }), 1)
    const state = stateOf({ '1.1': answer('Een voorstel, vijf keer bijgewerkt') })
    expect((await save(state, 6)).kind).toBe('updated')

    const [row] = await rows()
    expect(row).toMatchObject({ generation: 1, revision: 7 })
    expect(read(row.state, state)).toEqual(state)
    expect(log.info.mock.calls).toEqual([[{ assessmentId, behind: 4 }, 'Document: was behind the stored state']])
  })

  it('builds the document anew when it cannot take the state, and says why', async () => {
    await save(stateOf({ '1.1': answer('Een voorstel') }), 1)
    const [{ lineage }] = await rows()
    const state = stateOf({ '1.1.1': answer('Een voorstel') }, 'urn:nl:iama:2.0')
    expect((await save(state, 2)).kind).toBe('rebuilt')

    const [row, ...others] = await rows()
    expect(others).toEqual([])
    expect(row).toMatchObject({ generation: 2, layout: LAYOUT_VERSION, revision: 3, seq: 1 })
    expect(row.lineage).not.toBe(lineage)
    expect(read(row.state, state)).toEqual(state)
    expect(log.warn.mock.calls).toEqual([[{ assessmentId, reason: 'urn', generation: 2 }, 'Document: rebuilt']])
  })

  it('corrects the layout version of a document it builds anew', async () => {
    const state = stateOf({ '1.1': answer('Een voorstel') })
    await save(state, 1)
    await db.update(assessmentDocuments).set({ layout: 0 })
    await save(state, 2)
    expect((await rows())[0]).toMatchObject({ generation: 2, layout: LAYOUT_VERSION })
  })

  describe('for a state no document can take', () => {
    const refused = { metadata: { urn: URN }, answers: { Kluisnummer: 7 } }
    const line = [{ assessmentId: expect.any(String), error: 'InvalidStateError' }, 'Document: not written']

    it('makes none', async () => {
      expect(await save(refused, 1)).toEqual({ kind: 'skipped', error: 'InvalidStateError' })
      expect(await rows()).toEqual([])
      expect(log.warn.mock.calls).toEqual([line])
    })

    // The second is a save that changes no answer.
    it.each([
      ['on the revision it was on', 3, 2],
      ['one behind the assessment', 2, 1],
    ])('empties the one there is and leaves it %s', async (_name, revision, documentRevision) => {
      await save(stateOf({ '1.1': answer('Naam: Geheimschrift'), '2.1.1': answer('Kluisnummer') }), 1)
      const [before] = await rows()
      expect(Buffer.from(before.state).includes('Geheimschrift')).toBe(true)
      expect(Buffer.from(before.state).includes('Kluisnummer')).toBe(true)

      await save(refused, 2, revision)
      const [after] = await rows()
      expect(after).toMatchObject({ generation: 2, revision: documentRevision, seq: 1, createdAt: before.createdAt })
      expect(after.lineage).not.toBe(before.lineage)
      expect(Buffer.from(after.state).includes('Geheim')).toBe(false)
      expect(Buffer.from(after.state).includes('Kluisnummer')).toBe(false)
    })

    it('leaves an empty one alone, and writes the next state it can take into it', async () => {
      await save(stateOf({ '1.1': answer('Een voorstel') }), 1)
      await save(refused, 2)
      const empty = await rows()
      await save(refused, 3)
      expect(await rows()).toEqual(empty)

      const state = stateOf({ '1.1': answer('Een beter voorstel') })
      expect((await save(state, 4)).kind).toBe('updated')
      const [row, ...others] = await rows()
      expect(others).toEqual([])
      expect(row).toMatchObject({ generation: 2, revision: 5, lineage: empty[0].lineage, seq: 2 })
      expect(read(row.state, state)).toEqual(state)
      expect(log.warn.mock.calls).toEqual([line, line])
    })
  })

  it('leaves the document empty for good once the last generation has been emptied', async () => {
    await save(stateOf({ '1.1': answer('Een voorstel') }), 1)
    await db.update(assessmentDocuments).set({ generation: MAX_GENERATION })
    await save({ metadata: { urn: URN }, answers: { Kluisnummer: 7 } }, 2)
    const empty = await rows()
    expect(empty).toMatchObject([{ generation: MAX_GENERATION + 1, revision: 2 }])

    expect(await save(stateOf({ '1.1': answer('Een beter voorstel') }), 3)).toEqual({ kind: 'skipped', error: 'GenerationLimit' })
    expect(await rows()).toEqual(empty)
  })

  it('goes back with the transaction it is part of', async () => {
    await expect(db.transaction(async (tx) => {
      await writeDocument(tx, { assessmentId, state: stateOf({}), edits: [], lockedRevision: 1, revision: 2, log })
      throw new Error('de rest van de opslag mislukt')
    })).rejects.toThrow('de rest van de opslag mislukt')
    expect(await rows()).toEqual([])
  })

  it('lets an error of the database through', async () => {
    await expect(db.transaction(tx => writeDocument(tx, {
      assessmentId: '00000000-0000-4000-8000-000000000000', state: stateOf({}), edits: [], lockedRevision: 1, revision: 2, log,
    }))).rejects.toMatchObject({ cause: { code: '23503' } })
  })
})

describe('the edits of a save next to what it changed in the document', () => {
  const edit = (id: string, oldValue: unknown, newValue: unknown): EditRecord =>
    ({ fieldId: `${URN}?=task_id=${id}`, editType: 'answer_change', editedBy: 'iemand', oldValue, newValue })
  const first = stateOf({ '1.1': answer('Een voorstel') })
  const next = stateOf({ '1.1': answer('Een beter voorstel') })
  const touched = edit('1.1', answer('Een voorstel'), answer('Een beter voorstel'))
  const outside = [edit('1.2', null, answer('Geheimschrift')), edit('3.1', answer('Geheimschrift'), null)]

  it('are all accounted for in an ordinary save', async () => {
    await save(first, 1)
    await save(next, 2, 3, [touched])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('are counted in one line when the document did not change with them, and the save goes on', async () => {
    await save(first, 1)
    expect((await save(next, 2, 3, [touched, ...outside])).kind).toBe('updated')
    expect((await rows())[0].revision).toBe(3)
    expect(log.warn.mock.calls).toEqual([[{ assessmentId, count: 2 }, 'Document: edits outside the reported changes']])
  })

  it.each([
    ['changed the content', 3],
    ['did not', 2],
  ])('are not compared after a save that %s left the document empty', async (_name, revision) => {
    await save(first, 1)
    await save({ ...first, _prescanAnswers: [] }, 2, revision)
    expect((await save(next, revision, revision + 1, outside)).kind).toBe('updated')
    expect(log.warn.mock.calls.map(([, line]) => line)).toEqual(['Document: not written'])
  })

  it('are not compared when the document did not hold the previous state', async () => {
    await save(first, 1, 2, outside)
    await save(next, 5, 6, outside)
    await save(stateOf({ '1.1.1': answer('Een voorstel') }, 'urn:nl:iama:2.0'), 6, 7, outside)
    expect(log.warn.mock.calls.map(([, line]) => line)).toEqual(['Document: rebuilt'])
  })
})
