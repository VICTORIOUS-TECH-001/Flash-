BEGIN;

-- Additive migration for the standalone Document Intelligence engine.
-- 1) Drive documents have no engine user as uploader; allow a system (NULL) creator.
ALTER TABLE engine_documents ALTER COLUMN created_by DROP NOT NULL;

-- 2) Batched, resumable server-side extraction checkpoints. A page row with
--    extracted_at set belongs to a completed extraction batch and is never
--    extracted again; batch index records which batch produced the page.
ALTER TABLE engine_document_pages ADD COLUMN IF NOT EXISTS extracted_at timestamptz;
ALTER TABLE engine_document_pages ADD COLUMN IF NOT EXISTS extraction_batch integer;

-- 3) Google Drive file registry: one row per Drive file id so unchanged Drive
--    files and already-processed revisions are never imported twice.
CREATE TABLE IF NOT EXISTS engine_drive_files (
  drive_file_id text PRIMARY KEY,
  folder_id text NOT NULL,
  name text NOT NULL,
  mime_type text NOT NULL,
  revision text NOT NULL,
  size_bytes integer,
  document_id text REFERENCES engine_documents(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'imported' CHECK (status IN ('imported', 'skipped_unsupported', 'skipped_too_large', 'skipped_duplicate', 'error')),
  pending_revision text,
  last_error_code text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_imported_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS engine_drive_files_folder_idx ON engine_drive_files(folder_id);
CREATE INDEX IF NOT EXISTS engine_drive_files_document_idx ON engine_drive_files(document_id);

COMMIT;
