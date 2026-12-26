import { eq, sql } from 'drizzle-orm'
import type { db } from '../db/connection.js'
import { assessmentEdits } from '../db/schema.js'
import type { EditRecord } from './diffStates.js'
import { isEmpty } from './versionHash.js'

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Run = { id: string; editedBy: string }

// The edits that can run on. Every other type adds, removes or moves a row.
const RUNNING_TYPES = ['answer_change', 'section_complete']

// Whether the edit leaves its answer without content, taken away or cleared.
function empties({ editType, newValue }: EditRecord): boolean {
  return editType === 'answer_change' && isEmpty((newValue as { value?: unknown } | null)?.value)
}

/**
 * Writes the edits of one save into the running version, one row per run of
 * typing: an edit that goes on with a run replaces the new value of its row.
 * The row keeps the old value and the time of the start of the run.
 *
 * A run is what one person changes in one field of a version, one save after
 * another. It ends when someone else changes that field, when a save adds,
 * removes or moves a row, whoever does it and in whatever group, and when a
 * save comes from another version of the form. The first row of a group, and a
 * key that switches between an answer and rows, come and go without an edit of
 * a row, so they end nothing. A rebuild replays the new value at the time the
 * run began, so nothing that decides where an answer goes, or whether it
 * stays, may lie between that time and the edit.
 *
 * An edit that empties an answer always starts a run: its old value is what
 * was in the field, which the version history can give back.
 *
 * The caller holds the row lock of the assessment.
 */
export async function writeEdits(tx: Transaction, versionId: string, edits: EditRecord[]): Promise<void> {
  if (edits.length === 0) return
  const runs = await openRuns(tx, versionId, edits)
  await tx
    .insert(assessmentEdits)
    .values(edits.map((edit) => {
      const run = empties(edit) ? undefined : runs.get(edit.fieldId)
      return { ...edit, id: run?.editedBy === edit.editedBy ? run.id : undefined, assessmentVersionId: versionId }
    }))
    .onConflictDoUpdate({ target: assessmentEdits.id, set: { newValue: sql`excluded.new_value` } })
}

// The rows of the version that an edit of this save may go on with, by field.
async function openRuns(tx: Transaction, versionId: string, edits: EditRecord[]): Promise<Map<string, Run>> {
  // A save that names a field twice says by the two together what happened to
  // it, which one row cannot. A state from before an index had one spelling
  // leads to that: "2.1.1[01]" and "2.1.1[1]" are one field.
  const fields = new Set(edits.map(edit => edit.fieldId))
  if (fields.size < edits.length || !edits.every(edit => RUNNING_TYPES.includes(edit.editType))) return new Map()

  const [form] = edits[0].fieldId.split('?=')
  const rows = tx
    .select({
      id: assessmentEdits.id,
      fieldId: assessmentEdits.fieldId,
      editedBy: assessmentEdits.editedBy,
      // Both windows take in the rows of the same time, which are those of the
      // same save.
      ofFieldSince: sql<number>`count(*) over (partition by ${assessmentEdits.fieldId} order by ${assessmentEdits.editedAt} desc)`.as('of_field_since'),
      ended: sql<boolean>`bool_or(
        ${assessmentEdits.editType} not in ${RUNNING_TYPES} or split_part(${assessmentEdits.fieldId}, '?=', 1) <> ${form}
      ) over (order by ${assessmentEdits.editedAt} desc)`.as('ended'),
    })
    .from(assessmentEdits)
    .where(eq(assessmentEdits.assessmentVersionId, versionId))
    .as('of_version')

  const open = await tx
    .select({ id: rows.id, fieldId: rows.fieldId, editedBy: rows.editedBy })
    .from(rows)
    .where(sql`${rows.ofFieldSince} = 1 and not ${rows.ended}`)
  return new Map(open.map(row => [row.fieldId, row]))
}
