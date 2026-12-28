import { eq, max, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { assessmentInstances, assessmentVersions } from '../db/schema.js'

// Highest version number of the assessment_instances row of the enclosing
// query, null while it has no version rows.
//
// Kept as a nested query on purpose. Drizzle drops the table name from columns
// that sit directly in a selected sql`` of a single-table query, and an
// unqualified "id" inside the subquery would bind to assessment_versions.id.
export const latestVersionNumber = sql<number | null>`${db
  .select({ latest: max(assessmentVersions.version) })
  .from(assessmentVersions)
  .where(eq(assessmentVersions.assessmentInstanceId, assessmentInstances.id))}`
