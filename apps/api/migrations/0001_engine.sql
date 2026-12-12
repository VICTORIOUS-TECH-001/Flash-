BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS engine_users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 2 AND 100),
  role text NOT NULL CHECK (role IN ('engine_admin', 'editor')),
  password_hash text NOT NULL,
  password_salt text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_users_active_idx ON engine_users(active);

CREATE TABLE IF NOT EXISTS engine_sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES engine_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_sessions_user_expiry_idx ON engine_sessions(user_id, expires_at);

CREATE TABLE IF NOT EXISTS engine_invitations (
  token_hash text PRIMARY KEY,
  email text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('engine_admin', 'editor')),
  invited_by text NOT NULL REFERENCES engine_users(id),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_invitations_email_idx ON engine_invitations(email);

CREATE TABLE IF NOT EXISTS engine_documents (
  id text PRIMARY KEY,
  title text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL,
  storage_key text NOT NULL,
  category text NOT NULL,
  source text NOT NULL DEFAULT 'website' CHECK (source IN ('website', 'google_drive')),
  source_reference text,
  source_revision text,
  status text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded','queued','processing','needs_review','engine_approved','handoff_pending','sent_to_counsel','counsel_approved','rejected','failed')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  page_count integer CHECK (page_count IS NULL OR page_count BETWEEN 1 AND 200),
  subject text,
  level text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  quality_report jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by text NOT NULL REFERENCES engine_users(id),
  engine_approved_by text REFERENCES engine_users(id),
  engine_approved_at timestamptz,
  delivery_id text,
  fire_counsel_submission_id text,
  last_error_code text,
  lease_token text,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS engine_documents_status_created_idx ON engine_documents(status, created_at DESC);
CREATE INDEX IF NOT EXISTS engine_documents_source_idx ON engine_documents(source, source_reference);
CREATE UNIQUE INDEX IF NOT EXISTS engine_documents_sha_idx ON engine_documents(sha256);

CREATE TABLE IF NOT EXISTS engine_document_pages (
  document_id text NOT NULL REFERENCES engine_documents(id) ON DELETE CASCADE,
  page_number integer NOT NULL CHECK (page_number BETWEEN 1 AND 200),
  raw_text text NOT NULL DEFAULT '',
  verified_text text NOT NULL DEFAULT '',
  image_storage_key text,
  confidence integer CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 100),
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  verification_status text NOT NULL DEFAULT 'pending',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(document_id, page_number)
);
CREATE INDEX IF NOT EXISTS engine_pages_flags_idx ON engine_document_pages(document_id, verification_status);

CREATE TABLE IF NOT EXISTS engine_transcription_revisions (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES engine_documents(id) ON DELETE CASCADE,
  page_number integer NOT NULL,
  old_text text NOT NULL,
  new_text text NOT NULL,
  actor_id text NOT NULL REFERENCES engine_users(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_transcription_revisions_doc_idx ON engine_transcription_revisions(document_id, created_at DESC);

CREATE TABLE IF NOT EXISTS engine_document_events (
  id text PRIMARY KEY,
  document_id text REFERENCES engine_documents(id) ON DELETE CASCADE,
  actor_id text REFERENCES engine_users(id),
  event_type text NOT NULL,
  message text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_events_doc_time_idx ON engine_document_events(document_id, created_at DESC);

CREATE TABLE IF NOT EXISTS engine_provider_settings (
  id text PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('anthropic', 'gemini', 'openai_compatible')),
  display_name text NOT NULL,
  model text NOT NULL,
  base_url text,
  encrypted_api_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  priority integer NOT NULL DEFAULT 100,
  allow_paid boolean NOT NULL DEFAULT false,
  created_by text NOT NULL REFERENCES engine_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_provider_settings_enabled_idx ON engine_provider_settings(enabled, priority);

CREATE TABLE IF NOT EXISTS engine_drive_cursors (
  folder_id text PRIMARY KEY,
  page_token text,
  last_scan_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS engine_delivery_receipts (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES engine_documents(id) ON DELETE CASCADE,
  status text NOT NULL,
  request_hash text NOT NULL,
  fire_counsel_id text,
  response_code text,
  safe_message text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz
);
CREATE INDEX IF NOT EXISTS engine_delivery_receipts_doc_idx ON engine_delivery_receipts(document_id, submitted_at DESC);

COMMIT;
