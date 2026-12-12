# Engine database migrations

The engine uses its own Neon project, separate from Fire Counsel production Neon. Create the project privately, then apply `0001_engine.sql` through the Neon SQL Editor or a trusted migration runner. Do not point this engine at Fire Counsel's production database. Back up the credential-encryption key separately; losing it makes provider credentials unrecoverable.

The current migration is additive/idempotent. It must be applied to a disposable engine database before deploying the Worker. No migration runs automatically during application startup or Cloudflare deploy.
