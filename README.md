# Fire Counsel Document Intelligence Engine

Standalone, private review workspace for receiving, extracting and correcting legal or academic documents. Engine approval and Fire Counsel's independent approval are separate gates; the engine only submits administrator-approved material to the future Fire Counsel intake contract. A durable receipt is not publication approval.

## Local commands

- `npm install`
- `npm run dev` — Vite UI; it uses the API unless `VITE_DEMO_MODE=true` is explicitly set.
- `npm run dev:worker` — local Worker with the development-only copy-text mock provider. Configure disposable engine resources before API-backed use.
- `npm run typecheck`, `npm test`, `npm run build` — tests include an in-memory PGlite Worker lifecycle using synthetic documents and mocked R2, queue, provider, and Fire Counsel services.
- First-run access: set the `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` Worker secrets, seed the administrator row once (SQL in [`apps/api/README.md`](apps/api/README.md)), then sign in with the seeded email and the administrator password.

See [`apps/api/README.md`](apps/api/README.md) for environment, free-tier cost guard, and pre-deployment requirements. The separate Neon migration is [`apps/api/migrations/0001_engine.sql`](apps/api/migrations/0001_engine.sql).

## Current limitations

Google Drive intake is not implemented; the scheduled poller is intentionally a no-op. Provider usage is disabled unless an engine administrator explicitly opens the cost guard; free quotas and monthly spend are not enforced or guaranteed. The Fire Counsel Bearer/idempotency pending-review request is a proposed engine-side contract only; the receiver has not been verified or deployed. The separate status callback still uses timestamped HMAC. No production database, credentials, or services are configured by this repository.
