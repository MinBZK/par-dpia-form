import { sql } from 'drizzle-orm'
import { config } from '../config.js'
import { assessmentVersions } from '../db/schema.js'

export interface LatestVersion {
  version: number
  changeDescription: string | null
  // Whether the closing of the version is recorded (closed_at).
  closed: boolean
  // Time since the last save into the version and since it was opened. The
  // database measures both against its own clock, which is also the clock that
  // wrote the timestamps. The host clock can differ from it.
  idleSeconds: number
  ageSeconds: number
}

// What the rule reads of a version row beside its number and description, for
// every query that puts a version to it.
export const sessionColumns = {
  closed: sql<boolean>`${assessmentVersions.closedAt} is not null`,
  idleSeconds: sql<number>`extract(epoch from now() - ${assessmentVersions.updatedAt})::float8`,
  ageSeconds: sql<number>`extract(epoch from now() - ${assessmentVersions.createdAt})::float8`,
}

// Whether a save is added to the latest version of an assessment or opens the
// next one. A version is a work session: it takes the saves of every member
// until it has been silent for idleMinutes or open for maxMinutes, or until
// its closing is recorded.
export function joinsRunningVersion(
  latest: LatestVersion | undefined,
  save: { forceNewVersion?: boolean; changeDescription?: string },
  limits: { idleMinutes: number; maxMinutes: number } = config.versionSession,
): boolean {
  if (!latest) return false
  // A recorded closing is final: the hash stored with it names this content.
  if (latest.closed) return false
  // Version 1 is the initial or imported state and stays as it was.
  if (latest.version === 1) return false
  if (save.forceNewVersion || save.changeDescription) return false
  // A description marks a version as a milestone, which closes it.
  if (latest.changeDescription) return false
  return latest.idleSeconds < limits.idleMinutes * 60 && latest.ageSeconds < limits.maxMinutes * 60
}
