import { answerText, removeAnswer, type DocumentClient } from '@overheid-assessment/sync'

/** What this form typed of a text, with what the whole text was. */
export interface OwnText { own: string; all: string }

const NOTHING: OwnText = { own: '', all: '' }

/**
 * What this form typed of each open text. A colleague who hides a question
 * takes its text out, and what is left here is no more than the last letters.
 */
export function createTypedText(client: DocumentClient) {
  /** Every document of the client has an id of its own. */
  const ids = new Set<number>()
  const typed = new Map<string, OwnText>()
  /** What was here before somebody else took letters out, until the form went on. */
  const taken = new Map<string, OwnText>()
  /** Texts that were put together with words of others, which can be under the id of this client. */
  const mixed = new Set<string>()
  /** What this form wrote in a text without somebody typing it. */
  const putBack = new Map<string, { client: number; from: number; to: number }[]>()

  /** The pieces that somebody typed here, each with where it is in the text. */
  function piecesOf(address: string): { at: number; text: string }[] {
    ids.add(client.doc.clientID)
    const others = putBack.get(address) ?? []
    const pieces: { at: number; text: string }[] = []
    let at = 0
    for (let item = answerText(client.doc, address)._start; item !== null; item = item.right) {
      if (item.deleted || !item.countable) continue
      const { client: writer, clock } = item.id
      for (const [offset, letter] of ids.has(writer) ? item.content.getContent().entries() : []) {
        if (others.some(({ client: other, from, to }) => other === writer && from <= clock + offset && clock + offset < to)) continue
        const last = pieces.at(-1)
        if (last && last.at + last.text.length === at + offset) last.text += letter
        else pieces.push({ at: at + offset, text: letter })
      }
      at += item.length
    }
    return pieces
  }

  // Words from two places in a text do not make one word on the list.
  const read = (address: string): OwnText =>
    ({ own: piecesOf(address).map(({ text }) => text).join('\n'), all: answerText(client.doc, address).toString() })

  function follow(address: string, isOfOther: boolean): void {
    const [before, now] = [typed.get(address) ?? NOTHING, read(address)]
    typed.set(address, now)
    if (isOfOther && now.own.length < before.own.length && !taken.has(address)) taken.set(address, before)
  }

  /** The number that the next letter of this client gets. */
  function nextClock(): number {
    const last = client.doc.store.clients.get(client.doc.clientID)?.at(-1)
    return last ? last.id.clock + last.length : 0
  }

  return {
    follow,
    followAll: (): void => [...typed.keys()].forEach((address) => follow(address, true)),
    noteMixed: (addresses: readonly string[]): void => addresses.forEach((address) => mixed.add(address)),
    wasTaken: (address: string): boolean => taken.has(address),
    goOn: (): void => taken.clear(),

    /** What `write` puts in a text is there again, and nobody typed it. */
    notTyped(address: string, write: () => void): void {
      const from = nextClock()
      write()
      putBack.set(address, [...putBack.get(address) ?? [], { client: client.doc.clientID, from, to: nextClock() }])
    },
    hasPutBack: (address: string): boolean => putBack.has(address),

    /** Takes out of the document what somebody typed here, and nothing else. */
    remove(address: string): void {
      const text = answerText(client.doc, address)
      for (const { at, text: { length } } of piecesOf(address).reverse()) text.delete(at, length)
      if (text.length === 0) removeAnswer(client.doc, address)
    },

    /** All that was typed in a text, also when that went a moment ago. */
    take(address: string): OwnText {
      const held = taken.get(address) ?? read(address)
      taken.delete(address)
      return mixed.has(address) ? { ...held, own: '' } : held
    },
  }
}
