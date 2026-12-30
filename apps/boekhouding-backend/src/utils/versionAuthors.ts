import { sql } from 'drizzle-orm'

// The outer columns are written out with their table name on purpose. Drizzle
// drops the table name from columns in a selected sql`` of a single-table
// query, and a bare "id" in here would bind to a table of the subquery.

// Display names of everyone who wrote into the assessment_versions row of the
// enclosing query: who opened it and the authors of its edits, in the order of
// their first contribution.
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
      union all
      select joined.user_id, joined.joined_at
      from assessment_edit_authors joined
      join assessment_edits edit on edit.id = joined.assessment_edit_id
      where edit.assessment_version_id = "assessment_versions"."id"
    ) part
    join users contributor on contributor.id = part.user_id
    group by contributor.id, contributor.display_name
  ) author
)`

export type EditAuthor = { userId: string; displayName: string }

// Everyone who wrote the assessment_edits row of the enclosing query, in the
// order they came to it: who began it, and who went on in it. Nobody for what
// the server did of its own accord.
export const editAuthors = sql<EditAuthor[]>`(
  select coalesce(json_agg(
    json_build_object('userId', author.id, 'displayName', author.display_name)
    order by part.joined_at nulls first, author.display_name
  ), '[]'::json)
  from (
    select "assessment_edits"."edited_by" as user_id, null::timestamptz as joined_at
    union all
    select joined.user_id, joined.joined_at
    from assessment_edit_authors joined
    where joined.assessment_edit_id = "assessment_edits"."id"
  ) part
  join users author on author.id = part.user_id
)`
