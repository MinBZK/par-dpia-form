import { getTableColumns } from 'drizzle-orm'
import { assessmentInstances } from '../db/schema.js'

const { lastModifiedBy: _serverSide, ...columns } = getTableColumns(assessmentInstances)

// The assessment row as the API returns it. last_modified_by stays inside the
// server: /sync answers from it without saying who it is.
export const assessmentColumns = columns
