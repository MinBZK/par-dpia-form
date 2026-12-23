import { sql } from 'drizzle-orm'

// Display names of everyone who wrote into the assessment_versions row of the
// enclosing query: who opened it and the authors of its edits, in the order of
// their first contribution.
//
// The outer columns are written out with their table name on purpose. Drizzle
// drops the table name from columns in a selected sql`` of a single-table
// query, and a bare "id" in here would bind to assessment_edits.id.
export const versionAuthorNames = sql<string[]>`(
  select coalesce(json_agg(author.display_name order by author.first_at, author.display_name), '[]'::json)
  from (
    select contributor.display_name, min(part.contributed_at) as first_at
    from (
      select "assessment_versions"."created_by" as user_id, "assessment_versions"."created_at" as contributed_at
      union all
      select edit.edited_by, edit.edited_at
      from assessment_edits edit
      where edit.assessment_version_id = "assessment_versions"."id"
    ) part
    join users contributor on contributor.id = part.user_id
    group by contributor.id, contributor.display_name
  ) author
)`
