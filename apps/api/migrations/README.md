# Engine database migrations

The engine uses its own Neon project, separate from Fire Counsel production Neon. Create
the project privately, then apply the migrations in order through the Neon SQL Editor or
a trusted migration runner:

1. `0001_engine.sql` — core engine tables (users, sessions, invitations, documents, pages, revisions, events, provider settings, Drive cursors, delivery receipts).
2. `0002_document_intelligence.sql` — additive: Drive document uploader may be the system (`created_by` nullable), per-page extraction checkpoints (`extracted_at`, `extraction_batch`) so completed batches are never re-extracted, and the Drive file registry (`engine_drive_files`) that prevents re-importing unchanged revisions or SHA-256 duplicates.

Both migrations are additive/idempotent and must be applied to a disposable engine
database before deploying the Worker. No migration runs automatically during application
startup or Cloudflare deploy. Back up the credential-encryption key separately; losing
it makes provider credentials unrecoverable.
