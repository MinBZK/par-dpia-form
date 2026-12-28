import type { VersionStamp } from '@overheid-assessment/core'
import { assessments, type ClosedVersion } from './api'

// A colleague who keeps saving could hold an export up for as long as they type.
export const EXPORT_ROUNDS = 3

// The version an export names, or why it names none: this tab holds work the
// server does not have, the server did not answer or answered with an error, a
// change of a colleague is not in the form, or not all of it shows before a
// reload, or no version holds what the file will hold. `changed` is for a form
// that shows what others type: it changed again each time the version was found.
export type ExportVersion =
  | { stamp: VersionStamp }
  | { reason: 'unsaved' | 'unanswered' | 'failed' | 'behind' | 'reload' | 'changed' | 'none' }

/**
 * Ask which version holds what the file will hold, once all of that is stored.
 * The server compares it with `state`, or takes its own word for it without
 * one. `overtaken` says what came in between while the call was out, or null
 * when nothing did: with that, the answer no longer says anything about the file.
 */
export async function findVersion<Cause>(
  assessmentId: string,
  state: unknown,
  overtaken: (closed: ClosedVersion) => Cause | null,
): Promise<ExportVersion | { overtaken: Cause }> {
  let closed: ClosedVersion
  try {
    closed = await assessments.closeVersion(assessmentId, state)
  } catch (error) {
    // fetch() rejects with a TypeError when no answer came at all.
    return { reason: error instanceof TypeError ? 'unanswered' : 'failed' }
  }
  const cause = overtaken(closed)
  if (cause !== null) return { overtaken: cause }
  if (closed.version !== null) return { stamp: { version: closed.version, versionHash: closed.contentHash } }
  return { reason: closed.stateMatches === false ? 'reload' : 'none' }
}
