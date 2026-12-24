import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { changesOf } from '../src/changes.js'
import { checkDoc } from '../src/check.js'
import { applyStateToDoc, docFromState, stateFromDoc } from '../src/translate.js'
import type { DocChanges } from '../src/types.js'
import { setText, setValue } from '../src/write.js'
import { isText as anyRule, operation, sharedState } from './helpers/arbitraries.js'
import { run } from './helpers/operations.js'
import { holds } from './helpers/property.js'
import { reloaded, replicaOf } from './helpers/replicas.js'
import { URN, answer, isText, stateOf, valuesOf } from './helpers/states.js'

const ANNA = 10
const MALLORY = 666

// The encoding of an update in Yjs: every number is a variable-length integer.
function varUint(value: number): number[] {
  const bytes: number[] = []
  let rest = value
  while (rest > 127) {
    bytes.push(128 | (rest & 127))
    rest = Math.floor(rest / 128)
  }
  return [...bytes, rest]
}
const update = (...numbers: number[][]): Uint8Array => Uint8Array.from(numbers.flat())

/** Everything the package reports about the transactions on a document from now on. */
function reported(doc: Y.Doc): DocChanges[] {
  const seen: DocChanges[] = []
  doc.on('afterTransaction', (transaction: Y.Transaction) => seen.push(changesOf(transaction)))
  return seen
}
const touched = (seen: DocChanges[]): string[] =>
  seen.flatMap((c) => [...c.answers, ...c.instances, ...c.completed, ...c.meta, ...c.prescan, ...c.foreign])

/** A server, Anna who is connected to it, and what Anna has not sent yet. */
function connected(): { server: Y.Doc; anna: Y.Doc; unsent: Uint8Array[] } {
  const server = new Y.Doc()
  server.clientID = 1
  applyStateToDoc(server, stateOf({ '9.1': answer('Bestaande tekst.'), '1.2': answer('ja') }), { isText })
  const anna = replicaOf(server, ANNA)
  const unsent: Uint8Array[] = []
  anna.on('update', (bytes: Uint8Array) => unsent.push(bytes))
  setText(anna, '9.1', 'Bestaande tekst. Anna.')
  Y.applyUpdate(server, unsent.shift() as Uint8Array)
  return { server, anna, unsent }
}

describe('what this package writes', () => {
  it('is items under the client id of the writer, never a GC or a Skip struct', () =>
    holds(
      fc.property(sharedState, anyRule, fc.array(operation, { maxLength: 12 }), (given, rule, steps) => {
        const doc = docFromState(given, { isText: rule })
        const sent: Uint8Array[] = [Y.encodeStateAsUpdate(doc)]
        doc.on('update', (bytes: Uint8Array) => sent.push(bytes))
        for (const step of steps) run(doc, step)
        sent.push(Y.encodeStateAsUpdate(doc))

        const structs = sent.flatMap((bytes) => Y.decodeUpdate(bytes).structs)
        expect(structs.filter((struct) => !(struct instanceof Y.Item))).toEqual([])
        expect(structs.filter((struct) => struct.id.client !== doc.clientID)).toEqual([])
      }),
    ))
})

describe('an update that was made by hand: checkDoc and changesOf see nothing of it', () => {
  it('structs that start past the known clock wait in the store, and are stored with the document', () => {
    const { server } = connected()
    const before = Y.encodeStateAsUpdate(server).length
    const mallory = replicaOf(server, MALLORY)
    const made: Uint8Array[] = []
    mallory.on('update', (bytes: Uint8Array) => made.push(bytes))
    setValue(mallory, '0.1', 'eerste')
    setValue(mallory, '0.2', 'x'.repeat(100_000))
    const second = made[1] as Uint8Array

    // What a server can see before it applies the update.
    const first = Y.decodeUpdate(second).structs[0] as Y.Item
    expect(first.id.clock).toBeGreaterThan(Y.getState(server.store, MALLORY))

    const seen = reported(server)
    Y.applyUpdate(server, second)

    expect(touched(seen)).toEqual([])
    expect(checkDoc(server, URN)).toEqual([])
    expect(valuesOf(stateFromDoc(server))).toEqual({ '1.2': 'ja', '9.1': 'Bestaande tekst. Anna.' })
    expect(server.store.pendingStructs).not.toBeNull()
    expect(Y.encodeStateAsUpdate(server).length - before).toBeGreaterThan(100_000)
    expect(reloaded(server).store.pendingStructs).not.toBeNull()
  })

  it('a delete range past the known clock waits too, and takes what its victim types next', () => {
    const { server, anna, unsent } = connected()
    const known = Y.getState(server.store, ANNA)
    // No structs, and a delete set that names clocks of Anna that do not exist yet.
    const evil = update(varUint(0), varUint(1), varUint(ANNA), varUint(1), varUint(known), varUint(10_000))

    // What a server can see before it applies the update.
    const range = Y.decodeUpdate(evil).ds.clients.get(ANNA)?.[0]
    expect(range).toMatchObject({ clock: known, len: 10_000 })

    const seen = reported(server)
    Y.applyUpdate(server, evil)
    expect(touched(seen)).toEqual([])
    expect(checkDoc(server, URN)).toEqual([])
    expect(server.store.pendingDs).not.toBeNull()

    setText(anna, '9.1', 'Bestaande tekst. Anna. En nog een hele zin van Anna.')
    setValue(anna, '1.2', 'nee')
    for (const bytes of unsent) Y.applyUpdate(server, bytes)

    expect(valuesOf(stateFromDoc(anna))).toEqual({
      '1.2': 'nee',
      '9.1': 'Bestaande tekst. Anna. En nog een hele zin van Anna.',
    })
    // Her sentence and her answer are deleted on arrival. The answer she replaced is gone as well.
    expect(valuesOf(stateFromDoc(server))).toEqual({ '9.1': 'Bestaande tekst. Anna.' })
    expect(checkDoc(server, URN)).toEqual([])
  })

  it('a GC struct under the client id of someone else takes the place of what she types next', () => {
    const { server, anna, unsent } = connected()
    const known = Y.getState(server.store, ANNA)
    // One struct for client Anna at her next clock: a GC of a million clocks. Then an empty delete set.
    const evil = update(varUint(1), varUint(1), varUint(ANNA), varUint(known), [0], varUint(1_000_000), varUint(0))

    // What a server can see before it applies the update.
    const [struct] = Y.decodeUpdate(evil).structs
    expect(struct).toBeInstanceOf(Y.GC)
    expect(struct?.id.client).toBe(ANNA)

    const seen = reported(server)
    Y.applyUpdate(server, evil)
    expect(touched(seen)).toEqual([])
    expect(checkDoc(server, URN)).toEqual([])
    expect([server.store.pendingStructs, server.store.pendingDs]).toEqual([null, null])
    expect(Y.getState(server.store, ANNA)).toBe(known + 1_000_000)

    setText(anna, '9.1', 'Bestaande tekst. Anna. En nog een hele zin van Anna.')
    for (const bytes of unsent) Y.applyUpdate(server, bytes)

    // The server believes it has those clocks already, and drops what Anna sends.
    expect(valuesOf(stateFromDoc(server))).toEqual({ '1.2': 'ja', '9.1': 'Bestaande tekst. Anna.' })
    expect(checkDoc(server, URN)).toEqual([])
  })

  it('ordinary items under the client id of someone else do the same, so refusing GC structs is not enough', () => {
    const { server, anna, unsent } = connected()
    const known = Y.getState(server.store, ANNA)
    // A document that never saw Anna, so that Yjs lets it keep her client id.
    const forge = new Y.Doc()
    forge.clientID = ANNA
    const made: Uint8Array[] = []
    forge.on('update', (bytes: Uint8Array) => made.push(bytes))
    // One clock per character: this fills the clocks the server has of Anna, and is not sent.
    forge.getText('opvulling').insert(0, 'x'.repeat(known))
    forge.getMap('answers').set('5.6', { v: 'een geldig antwoord' })
    forge.getMap('answers').set('5.7', { v: 'nog een' })
    const evil = made.slice(1)
    expect(Y.decodeUpdate(evil[0] as Uint8Array).structs[0]?.id).toMatchObject({ client: ANNA, clock: known })

    for (const bytes of evil) Y.applyUpdate(server, bytes)
    expect(checkDoc(server, URN)).toEqual([])
    expect([server.store.pendingStructs, server.store.pendingDs]).toEqual([null, null])

    setValue(anna, '1.2', 'nee')
    for (const bytes of unsent) Y.applyUpdate(server, bytes)

    // Her new value is dropped, and the delete of the value it replaced is carried out.
    expect(valuesOf(stateFromDoc(anna))).toEqual({ '1.2': 'nee', '9.1': 'Bestaande tekst. Anna.' })
    expect(valuesOf(stateFromDoc(server))).toEqual({
      '5.6': 'een geldig antwoord',
      '5.7': 'nog een',
      '9.1': 'Bestaande tekst. Anna.',
    })
    expect(checkDoc(server, URN)).toEqual([])
  })
})
