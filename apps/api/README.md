# Engine Worker operations (pre-deployment checklist)

This is an isolated engine service. Do not configure Fire Counsel's production database or AI credentials here. No production resources or live provider calls are configured by this repository.

## Local development

- `npm run dev` serves the UI. Set `VITE_DEMO_MODE=true` only when intentionally using the local synthetic-data demo.
- `npm run dev:worker` serves the Worker on port 8787 with `APP_ENV=development`; its Vite proxy uses relative `/api` and `/health` paths.
- A website upload sends the whole file once (`POST /api/documents`), then queues it (`POST /api/documents/:id/start`). The Worker reads the stored source itself and extracts text in resume-safe batches (default 4 pages per queue delivery). A page whose `extracted_at` is set is never extracted again; reprocessing/retries only fill pages that are still missing.
- For API-backed local testing, configure disposable engine-only bindings in Wrangler local secrets and a disposable Neon database. Never copy real student documents, Fire Counsel keys, or production credentials into the local environment.
- `npm test` exercises the Worker lifecycle with in-memory PGlite and synthetic R2, queue, provider, and Fire Counsel adapters; it does not call external services or require credentials.

## Administrator sign-in (replaces first-admin bootstrap)

The old one-time bootstrap form (which wrote the first account to Neon) is retired; `POST /api/auth/bootstrap` now answers `410 bootstrap_retired`. Sign-in follows the same model as the New-engine- repository: secrets live in the hosting environment and authentication performs no database writes.

1. Set two Worker secrets (Cloudflare dashboard → Workers & Pages → flash → Settings → Variables and Secrets, or `npx wrangler secret put`): `ADMIN_PASSWORD` (a long unique password) and `ADMIN_SESSION_SECRET` (a random 32+ byte value that signs the session cookie).
2. Seed the administrator row once in the Neon SQL editor (edit the email to taste):

   ```sql
   INSERT INTO engine_users (id, email, display_name, role, password_hash, password_salt, active)
   VALUES ('engine-admin-0001', 'admin@firecounsel.engine', 'Engine Administrator', 'engine_admin', 'managed-by-admin-password', 'not-used', true)
   ON CONFLICT (id) DO NOTHING;
   ```

3. Sign in with the seeded email and `ADMIN_PASSWORD`. The session is an HMAC-signed, HTTP-only cookie (12 hours) that is never stored in the database. Invited editors still sign in with their own invitation password.
4. If `GET /api/auth/setup-status` reports `admin_password_missing`, one of the two secrets is not set for that Worker/environment: confirm `wrangler whoami`, the Worker name (`flash` in `wrangler.toml`), and which environment you targeted.
5. On the sign-in screen, use **Run system check** or open `/health` to inspect Neon connectivity/schema, database write privilege, admin secrets, password/session crypto, R2, and queue status. Configured external integrations are marked **not probed**: the health check does not send requests to provider, Gmail, Drive, or Fire Counsel APIs. Login errors for known crypto and Postgres SQLSTATE failures return safe, actionable messages with a reference ID.

## Cloudflare Workers Builds settings

This repository is a Vite/React UI served as Worker static assets plus a Hono Worker API. Hono is intentional for the API/runtime; this is not a Next.js Node server. In Cloudflare Workers Builds, use repository root `/`, build command `npm run build`, and deploy command `npm run deploy` (or `npx wrangler deploy`). A root `wrangler.toml` is included so Wrangler reads the entrypoint, assets, and bindings directly instead of invoking framework auto-detection. The worker name is `flash` to match the Cloudflare project shown in the deploy log. The `[assets]` binding serves `dist`; do not deploy the UI as a separate Pages site for this configuration.

## Before any deployment (requires separate explicit authorization)

1. Create a separate Neon project and review/apply `migrations/0001_engine.sql` and `migrations/0002_document_intelligence.sql` there, in that order. The app does not migrate on startup; `/health` reports `database_schema_mismatch`/degraded until both are present.
2. Provision private R2 storage, the queue and its dead-letter queue; update bucket/queue names in `wrangler.toml` to the project resources.
3. Set the engine-only `DATABASE_URL`, `ADMIN_PASSWORD`, and a high-entropy `ADMIN_SESSION_SECRET` as Worker secrets, then seed the administrator row (see "Administrator sign-in" above). `CREDENTIAL_ENCRYPTION_KEY` is needed only before storing provider credentials; keep it backed up outside the database. Session cookies are HMAC-signed with `ADMIN_SESSION_SECRET` and are not stored in the database.
4. Set `ALLOWED_ORIGINS` to the exact deployed UI origin(s), with no wildcards. The checked-in localhost value is for local development only. Keep `APP_ENV=production`; this controls HTTPS-only handoff behavior. The `dev:worker` npm script explicitly overrides it only for local HTTP.
5. Configure provider keys owned by this engine only after reviewing the provider's current free-quota/billing terms. Provider requests stay disabled unless an engine administrator explicitly opens the cost guard (`allowPaid`). No free-quota enforcement or spend cap is implemented yet; do not enable provider processing while the $0/month constraint applies.
6. Configure `FIRE_COUNSEL_API_BASE_URL`, `FIRE_COUNSEL_INTAKE_PATH` (`/api/admin/document-intelligence/jobs` is the proposed default in `wrangler.toml`), and `FIRE_COUNSEL_API_SECRET` only after confirming the receiver contract documented in `docs/fire-counsel-intake-contract.md`. The engine client sends verified TXT and metadata with a Bearer credential and idempotency key; it requires an explicit `pending_admin_review` receipt. The receiver route is proposed and not verified here. Do not treat engine approval or a receipt as Fire Counsel publication approval.
7. Gmail HTTPS OAuth is available for notification email (`GMAIL_OAUTH_*`, with `GOOGLE_OAUTH_*` accepted as an alias). Google Drive intake is implemented: a read-only service account (`GOOGLE_SERVICE_ACCOUNT_JSON`, JSON or base64) scans `GOOGLE_DRIVE_FOLDER_IDS` on the 15-minute cron and on demand via `POST /api/integrations/google-drive/sync` (engine administrator only). Supported types: PDF, DOCX, TXT, JPG/PNG/WEBP, and Google Docs exported to DOCX. Unchanged revisions and SHA-256 duplicates are never re-imported; Drive files are never moved, renamed, edited or deleted. A changed revision of an in-review file is imported after the current document finishes; set `GOOGLE_DRIVE_INCLUDE_SUBFOLDERS=true` only if the owner confirmed subfolder scanning.

Never use a live document or run a production migration/deployment without explicit approval. The current Fire Counsel route is a contract scaffold and is not a working deployed integration.
