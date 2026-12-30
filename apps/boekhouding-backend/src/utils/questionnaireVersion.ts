import { ASSESSMENT_TYPE_URNS } from './normalizeCreateState.js'

function split(urn: string): { questionnaire: string; version: number[] } {
  const at = urn.lastIndexOf(':')
  return { questionnaire: urn.slice(0, at), version: urn.slice(at + 1).split('.').map(Number) }
}

export function isSameQuestionnaire(one: string, other: string): boolean {
  return split(one).questionnaire === split(other).questionnaire
}

/** This URN, or the other one when that names a later version of the same questionnaire. */
export function latestOf(urn: string, other: string): string {
  if (!isSameQuestionnaire(urn, other)) return urn
  const [held, offered] = [split(urn).version, split(other).version]
  const at = offered.findIndex((part, index) => part !== (held[index] ?? 0))
  return at !== -1 && offered[at] > (held[at] ?? 0) ? other : urn
}

/** The URN of the version that this server has of the questionnaire, unless the given one is later. */
export function renewedUrn(urn: string): string {
  return Object.values(ASSESSMENT_TYPE_URNS).reduce(latestOf, urn)
}

/**
 * The URN to store for a state that names one. Which version an assessment goes
 * to is up to this server: never back for a page from before a release, and
 * never on to a version that this server does not have.
 */
export function urnToStore(sent: string, stored: string | null): string {
  if (stored !== null && isSameQuestionnaire(sent, stored)) return renewedUrn(stored)
  const known = Object.values(ASSESSMENT_TYPE_URNS).find(urn => isSameQuestionnaire(urn, sent))
  return known !== undefined && latestOf(known, sent) !== known ? known : sent
}

/** The same state, for another version of its questionnaire. */
export function withUrn<State>(state: State, urn: string): State {
  return { ...state, metadata: { ...(state as { metadata?: object }).metadata, urn } }
}
