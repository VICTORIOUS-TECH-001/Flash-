# Fire Counsel Document Intelligence Engine

Standalone, private review workspace for receiving, extracting and correcting legal or academic documents. Engine approval and Fire Counsel's independent approval are separate gates; the engine only submits administrator-approved material to the future Fire Counsel intake contract. A durable receipt is not publication approval.

## Local commands

- `npm install`
- `npm run dev` — Vite UI; it uses the API unless `VITE_DEMO_MODE=true` is explicitly set.
- `npm run dev:worker` — local Worker with the development-only copy-text mock provider. Configure disposable engine resources before API-backed use.
- `npm run typecheck`, `npm test`, `npm run build` — tests include an in-memory PGlite Worker lifecycle using synthetic documents and mocked R2, queue, provider, and Fire Counsel services.
- `npm run bootstrap:admin` — create the first administrator against a running engine without the browser form; set `BOOTSTRAP_URL` to target a non-default Worker (see [`apps/api/README.md`](apps/api/README.md) for bootstrap troubleshooting).

See [`apps/api/README.md`](apps/api/README.md) for environment, free-tier cost guard, and pre-deployment requirements. The separate Neon migration is [`apps/api/migrations/0001_engine.sql`](apps/api/migrations/0001_engine.sql).

## Current limitations

Google Drive recursive intake is not implemented; the scheduled poller is intentionally a no-op. Provider usage is disabled unless an engine administrator explicitly opens the cost guard; free quotas and monthly spend are not enforced or guaranteed. The Fire Counsel HMAC/idempotency endpoint is a future integration contract, not a deployed destination. No production database, credentials, or services are configured by this repository.
