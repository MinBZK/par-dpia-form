import { eq, sql } from 'drizzle-orm'
import type { db } from '../db/connection.js'
import { assessmentEdits } from '../db/schema.js'
import type { EditRecord } from './diffStates.js'
import { isEmpty } from './versionHash.js'

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
// An edit in the running version whose new value a next save may replace.
type ContinuableEdit = { id: string; editedBy: string }

// Every other type adds, removes or moves a row.
const CONTINUABLE_TYPES = ['answer_change', 'section_complete']

// Whether the edit leaves its answer without content, taken away or cleared.
function empties({ editType, newValue }: EditRecord): boolean {
  return editType === 'answer_change' && isEmpty((newValue as { value?: unknown } | null)?.value)
}

/**
 * Writes the edits of one save into the running version. When someone goes on
 * typing in a field, the edit of the save before gets the new value instead of
 * a next row. It keeps the old value and the time of when the typing began.
 *
 * That ends when someone else changes the field, when a save adds, removes or
 * moves a row, whoever does it and in whatever group, and when a save comes
 * from another version of the form. The first row of a group, and a key that
 * switches between an answer and rows, come and go without an edit of a row,
 * so they end nothing. A rebuild replays the new value at the time the typing
 * began, so nothing that decides where an answer goes, or whether it stays,
 * may lie between that time and the edit.
 *
 * An edit that empties an answer always gets a row of its own: its old value is
 * what was in the field, which the version history can give back.
 *
 * The caller holds the row lock of the assessment.
 */
export async function writeEdits(tx: Transaction, versionId: string, edits: EditRecord[]): Promise<void> {
  if (edits.length === 0) return
  const continuable = await findContinuableEdits(tx, versionId, edits)
  await tx
    .insert(assessmentEdits)
    .values(edits.map((edit) => {
      const earlier = empties(edit) ? undefined : continuable.get(edit.fieldId)
      return { ...edit, id: earlier?.editedBy === edit.editedBy ? earlier.id : undefined, assessmentVersionId: versionId }
    }))
    .onConflictDoUpdate({ target: assessmentEdits.id, set: { newValue: sql`excluded.new_value` } })
}

// The edits of the version that an edit of this save may continue, by field.
async function findContinuableEdits(
  tx: Transaction,
  versionId: string,
  edits: EditRecord[],
): Promise<Map<string, ContinuableEdit>> {
  // A save that names a field twice says by the two together what happened to
  // it, which one row cannot. A state from before an index had one spelling
  // leads to that: "2.1.1[01]" and "2.1.1[1]" are one field.
  const fields = new Set(edits.map(edit => edit.fieldId))
  if (fields.size < edits.length || !edits.every(edit => CONTINUABLE_TYPES.includes(edit.editType))) return new Map()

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
        ${assessmentEdits.editType} not in ${CONTINUABLE_TYPES} or split_part(${assessmentEdits.fieldId}, '?=', 1) <> ${form}
      ) over (order by ${assessmentEdits.editedAt} desc)`.as('ended'),
    })
    .from(assessmentEdits)
    .where(eq(assessmentEdits.assessmentVersionId, versionId))
    .as('of_version')

  const continuable = await tx
    .select({ id: rows.id, fieldId: rows.fieldId, editedBy: rows.editedBy })
    .from(rows)
    .where(sql`${rows.ofFieldSince} = 1 and not ${rows.ended}`)
  return new Map(continuable.map(edit => [edit.fieldId, edit]))
}
