import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export type EngineRole = 'engine_admin' | 'editor';
export type EngineDocumentStatus = 'uploaded' | 'queued' | 'processing' | 'needs_review' | 'engine_approved' | 'handoff_pending' | 'sent_to_counsel' | 'counsel_approved' | 'rejected' | 'failed';
export type DocumentSource = 'website' | 'google_drive';
export type ProviderName = 'anthropic' | 'gemini' | 'openai_compatible';

export const engineUsers = pgTable('engine_users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').$type<EngineRole>().notNull(),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  active: boolean('active').notNull().default(true),
  createdBy: text('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('engine_users_active_idx').on(table.active), uniqueIndex('engine_users_email_unique').on(table.email)]);

export const engineSessions = pgTable('engine_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => engineUsers.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('engine_sessions_user_expiry_idx').on(table.userId, table.expiresAt)]);

export const engineInvitations = pgTable('engine_invitations', {
  tokenHash: text('token_hash').primaryKey(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  role: text('role').$type<EngineRole>().notNull(),
  invitedBy: text('invited_by').notNull().references(() => engineUsers.id),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('engine_invitations_email_idx').on(table.email)]);

export const documents = pgTable('engine_documents', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull(),
  category: text('category').notNull(),
  source: text('source').$type<DocumentSource>().notNull().default('website'),
  sourceReference: text('source_reference'),
  sourceRevision: text('source_revision'),
  status: text('status').$type<EngineDocumentStatus>().notNull().default('uploaded'),
  progress: integer('progress').notNull().default(0),
  pageCount: integer('page_count'),
  subject: text('subject'),
  level: text('level'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  warnings: jsonb('warnings').$type<string[]>().notNull().default([]),
  qualityReport: jsonb('quality_report').$type<Record<string, unknown>>().notNull().default({}),
  createdBy: text('created_by').references(() => engineUsers.id),
  engineApprovedBy: text('engine_approved_by').references(() => engineUsers.id),
  engineApprovedAt: timestamp('engine_approved_at', { withTimezone: true }),
  deliveryId: text('delivery_id'),
  fireCounselSubmissionId: text('fire_counsel_submission_id'),
  lastErrorCode: text('last_error_code'),
  leaseToken: text('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
}, (table) => [
  index('engine_documents_status_created_idx').on(table.status, table.createdAt),
  index('engine_documents_source_idx').on(table.source, table.sourceReference),
  index('engine_documents_sha_idx').on(table.sha256),
]);

export const documentPages = pgTable('engine_document_pages', {
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  pageNumber: integer('page_number').notNull(),
  rawText: text('raw_text').notNull().default(''),
  verifiedText: text('verified_text').notNull().default(''),
  imageStorageKey: text('image_storage_key'),
  confidence: integer('confidence'),
  flags: jsonb('flags').$type<string[]>().notNull().default([]),
  verificationStatus: text('verification_status').notNull().default('pending'),
  extractedAt: timestamp('extracted_at', { withTimezone: true }),
  extractionBatch: integer('extraction_batch'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.documentId, table.pageNumber] }), index('engine_pages_flags_idx').on(table.documentId, table.verificationStatus)]);

export const transcriptionRevisions = pgTable('engine_transcription_revisions', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  pageNumber: integer('page_number').notNull(),
  oldText: text('old_text').notNull(),
  newText: text('new_text').notNull(),
  actorId: text('actor_id').notNull().references(() => engineUsers.id),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('engine_transcription_revisions_doc_idx').on(table.documentId, table.createdAt)]);

export const documentEvents = pgTable('engine_document_events', {
  id: text('id').primaryKey(),
  documentId: text('document_id').references(() => documents.id, { onDelete: 'cascade' }),
  actorId: text('actor_id').references(() => engineUsers.id),
  eventType: text('event_type').notNull(),
  message: text('message').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('engine_events_doc_time_idx').on(table.documentId, table.createdAt)]);

export const providerSettings = pgTable('engine_provider_settings', {
  id: text('id').primaryKey(),
  provider: text('provider').$type<ProviderName>().notNull(),
  displayName: text('display_name').notNull(),
  model: text('model').notNull(),
  baseUrl: text('base_url'),
  encryptedApiKey: text('encrypted_api_key').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  priority: integer('priority').notNull().default(100),
  allowPaid: boolean('allow_paid').notNull().default(false),
  createdBy: text('created_by').references(() => engineUsers.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('engine_provider_settings_enabled_idx').on(table.enabled, table.priority)]);

export const driveCursors = pgTable('engine_drive_cursors', {
  folderId: text('folder_id').primaryKey(),
  pageToken: text('page_token'),
  lastScanAt: timestamp('last_scan_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const deliveryReceipts = pgTable('engine_delivery_receipts', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => documents.id, { onDelete: 'cascade' }),
  status: text('status').notNull(),
  requestHash: text('request_hash').notNull(),
  fireCounselId: text('fire_counsel_id'),
  responseCode: text('response_code'),
  safeMessage: text('safe_message'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  acknowledgedAt: timestamp('acknowledged_at', { withTimezone: true }),
}, (table) => [index('engine_delivery_receipts_doc_idx').on(table.documentId, table.submittedAt)]);

export type DriveFileStatus = 'imported' | 'skipped_unsupported' | 'skipped_too_large' | 'skipped_duplicate' | 'error';

export const driveFiles = pgTable('engine_drive_files', {
  driveFileId: text('drive_file_id').primaryKey(),
  folderId: text('folder_id').notNull(),
  name: text('name').notNull(),
  mimeType: text('mime_type').notNull(),
  revision: text('revision').notNull(),
  sizeBytes: integer('size_bytes'),
  documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
  status: text('status').$type<DriveFileStatus>().notNull().default('imported'),
  pendingRevision: text('pending_revision'),
  lastErrorCode: text('last_error_code'),
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  lastImportedAt: timestamp('last_imported_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('engine_drive_files_folder_idx').on(table.folderId), index('engine_drive_files_document_idx').on(table.documentId)]);

export const schema = {
  engineUsers, engineSessions, engineInvitations, documents, documentPages,
  transcriptionRevisions, documentEvents, providerSettings, driveCursors, driveFiles, deliveryReceipts,
};
