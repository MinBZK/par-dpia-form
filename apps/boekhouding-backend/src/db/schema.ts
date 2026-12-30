import { pgTable, uuid, text, timestamp, integer, bigint, jsonb, uniqueIndex, index, primaryKey, pgEnum, customType } from 'drizzle-orm/pg-core'

// drizzle-orm has no bytea column of its own. The driver reads and writes it.
const bytea = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' })

export const projectRoleEnum = pgEnum('project_role', ['owner', 'editor', 'commenter', 'viewer'])

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  oidcSub: text('oidc_sub').unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const projects = pgTable('projects', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const projectMembers = pgTable('project_members', {
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: projectRoleEnum('role').notNull().default('editor'),
  invitedAt: timestamp('invited_at', { withTimezone: true }).notNull().defaultNow(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.userId] }),
])

export const assessmentTypeEnum = pgEnum('assessment_type', ['dpia', 'prescan', 'iama'])

export const assessmentInstances = pgTable('assessment_instances', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  assessmentType: assessmentTypeEnum('assessment_type').notNull(),
  name: text('name').notNull(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  // Who made the last content change. Null until the first save after this
  // column was added: the creator of the newest version stands in until then.
  lastModifiedBy: uuid('last_modified_by').references(() => users.id),
  currentVersion: integer('current_version').notNull().default(1),
  cachedState: jsonb('cached_state'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  // Supports GET /projects/:id/assessments and cascade-delete when project is removed.
  index('assessment_instances_project_idx').on(table.projectId),
])

// The Yjs document of an assessment: a copy of cached_state in the form that
// live collaboration works on. Written by src/documents/documentService.ts and
// by nothing else. A table of its own, so that a query for an assessment does
// not bring it along.
export const assessmentDocuments = pgTable('assessment_documents', {
  assessmentInstanceId: uuid('assessment_instance_id').primaryKey().references(() => assessmentInstances.id, { onDelete: 'cascade' }),
  // One higher each time the document is built anew or emptied. Also the Yjs
  // client id the server writes under, see documentCodec.
  generation: integer('generation').notNull().default(1),
  // LAYOUT_VERSION of assessment-sync that the document was built with.
  layout: integer('layout').notNull(),
  // The current_version this content belongs to. Any other number than that of
  // the assessment means the document is behind. The same number does not prove
  // that it is up to date: not every save raises current_version.
  revision: integer('revision').notNull(),
  // Y.encodeStateAsUpdate of the whole document.
  state: bytea('state').notNull(),
  // Which series of bytes this is: a new one each time the document is built
  // anew or emptied. A generation can start over, a lineage cannot.
  lineage: uuid('lineage').notNull().defaultRandom(),
  // One higher each time the bytes change.
  seq: bigint('seq', { mode: 'number' }).notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Which user writes in the document under which Yjs client id. A page takes a
// random one each time it opens the document.
export const assessmentDocumentClients = pgTable('assessment_document_clients', {
  assessmentInstanceId: uuid('assessment_instance_id').notNull().references(() => assessmentInstances.id, { onDelete: 'cascade' }),
  clientId: bigint('client_id', { mode: 'number' }).notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.assessmentInstanceId, table.clientId] }),
  // Supports cascade-delete when a user is removed.
  index('assessment_document_clients_user_idx').on(table.userId),
])

// The numbers that the server gave to new rows, by the request that asked for
// them. None is given twice, and a repeated request gets the same one. Has also
// the highest number of a document that was built anew, without such a request.
export const assessmentDocumentRows = pgTable('assessment_document_rows', {
  assessmentInstanceId: uuid('assessment_instance_id').notNull().references(() => assessmentInstances.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id').notNull(),
  rowIndex: integer('row_index').notNull(),
}, (table) => [
  primaryKey({ columns: [table.assessmentInstanceId, table.requestId] }),
])

export const assessmentVersions = pgTable('assessment_versions', {
  id: uuid('id').primaryKey().defaultRandom(),
  assessmentInstanceId: uuid('assessment_instance_id').notNull().references(() => assessmentInstances.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  createdBy: uuid('created_by').notNull().references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  changeDescription: text('change_description'),
  // When the closing of the version was recorded. From then on it takes no
  // more saves. Null while it runs, and on versions older than this column.
  closedAt: timestamp('closed_at', { withTimezone: true }),
  // SHA-256 (lower-case hex) of the content at that moment, see versionHash.
  contentHash: text('content_hash'),
  // The URN that hash was taken under: the one the stored state named at that
  // moment. Null when it named none.
  contentUrn: text('content_urn'),
}, (table) => [
  uniqueIndex('assessment_version_unique').on(table.assessmentInstanceId, table.version),
])

export const assessmentEdits = pgTable('assessment_edits', {
  id: uuid('id').primaryKey().defaultRandom(),
  assessmentVersionId: uuid('assessment_version_id').notNull().references(() => assessmentVersions.id, { onDelete: 'cascade' }),
  fieldId: text('field_id').notNull(),
  editType: text('edit_type').notNull().default('answer_change'),
  oldValue: jsonb('old_value'),
  newValue: jsonb('new_value'),
  // Null for what the server did of its own accord.
  editedBy: uuid('edited_by').references(() => users.id),
  editedAt: timestamp('edited_at', { withTimezone: true }).notNull().defaultNow(),
  // The last change in a row that a colleague can go on in, see writeEdits.
  // Null on every other row.
  continuedAt: timestamp('continued_at', { withTimezone: true }),
  // The characters that went from the text since someone else joined in the row.
  // Null while one person writes it.
  removedSinceJoined: integer('removed_since_joined'),
}, (table) => [
  // Supports version history lookups and state rebuild. Without this, every history query does a full table scan.
  index('assessment_edits_version_idx').on(table.assessmentVersionId),
])

// Who went on in an edit that someone else began (edited_by), and since when.
export const assessmentEditAuthors = pgTable('assessment_edit_authors', {
  assessmentEditId: uuid('assessment_edit_id').notNull().references(() => assessmentEdits.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id),
  joinedAt: timestamp('joined_at', { withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.assessmentEditId, table.userId] }),
])

export const comments = pgTable('comments', {
  id: uuid('id').primaryKey().defaultRandom(),
  assessmentInstanceId: uuid('assessment_instance_id').notNull()
    .references(() => assessmentInstances.id, { onDelete: 'cascade' }),
  fieldId: text('field_id').notNull(),
  parentId: uuid('parent_id'),
  authorId: uuid('author_id').notNull()
    .references(() => users.id),
  body: text('body').notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedBy: uuid('resolved_by')
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  // Supports the polling query: WHERE assessment_instance_id = ? AND updated_at > ?
  // Without this index, every poll does a full table scan of comments.
  index('comments_assessment_updated_idx').on(table.assessmentInstanceId, table.updatedAt),
  // Supports loading replies for a thread and FK cascade when a parent comment is deleted.
  index('comments_parent_idx').on(table.parentId),
])
