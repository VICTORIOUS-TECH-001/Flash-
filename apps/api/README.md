# Engine Worker operations (pre-deployment checklist)

This is an isolated engine service. Do not configure Fire Counsel's production database or AI credentials here. No production resources or live provider calls are configured by this repository.

## Local development

- `npm run dev` serves the UI. Set `VITE_DEMO_MODE=true` only when intentionally using the local synthetic-data demo.
- `npm run dev:worker` serves the Worker on port 8787 with `APP_ENV=development`; its Vite proxy uses relative `/api` and `/health` paths.
- For API-backed local testing, configure disposable engine-only bindings in Wrangler local secrets and a disposable Neon database. Never copy real student documents, Fire Counsel keys, or production credentials into the local environment.
- `npm test` exercises the Worker lifecycle with in-memory PGlite and synthetic R2, queue, provider, and Fire Counsel adapters; it does not call external services or require credentials.

## First-admin (bootstrap) troubleshooting

- The "Create the first administrator" form only appears when a `BOOTSTRAP_TOKEN` Worker secret is configured **and** `engine_users` is empty. Set or rotate it with `npx wrangler secret put BOOTSTRAP_TOKEN` (20+ high-entropy characters); secrets apply to the deployed Worker immediately, no rebuild required.
- A wrong or rotated secret now fails with `403 bootstrap_secret_invalid` ("The one-time bootstrap secret is incorrect…") instead of a generic `404 Route not found.`, and the Worker logs `bootstrap_secret_mismatch` with the configured and supplied lengths — never the values — so a wrong secret is distinguishable from a missing one.
- If `GET /api/auth/setup-status` reports `bootstrap_token_missing`, no secret exists for that Worker/environment: confirm `wrangler whoami`, the Worker name (`flash` in `wrangler.toml`), and which environment you targeted with `wrangler secret put`.
- Browser-free alternative: `BOOTSTRAP_URL=https://<your-worker>/api/auth/bootstrap npm run bootstrap:admin` prompts for name, email, password and secret without echoing them.

## Cloudflare Workers Builds settings

This repository is a Vite/React UI served as Worker static assets plus a Hono Worker API. Hono is intentional for the API/runtime; this is not a Next.js Node server. In Cloudflare Workers Builds, use repository root `/`, build command `npm run build`, and deploy command `npm run deploy` (or `npx wrangler deploy`). A root `wrangler.toml` is included so Wrangler reads the entrypoint, assets, and bindings directly instead of invoking framework auto-detection. The worker name is `flash` to match the Cloudflare project shown in the deploy log. The `[assets]` binding serves `dist`; do not deploy the UI as a separate Pages site for this configuration.

## Before any deployment (requires separate explicit authorization)

1. Create a separate Neon project and review/apply `migrations/0001_engine.sql` there. The app does not migrate on startup.
2. Provision private R2 storage, the queue and its dead-letter queue; update bucket/queue names in `wrangler.toml` to the project resources.
3. Set the engine-only `DATABASE_URL` and a high-entropy, one-time `BOOTSTRAP_TOKEN` as Worker secrets for initial setup. `CREDENTIAL_ENCRYPTION_KEY` is needed only before storing provider credentials; keep it backed up outside the database. Session cookies use random opaque tokens hashed in the database; this code does not read a `SESSION_SECRET`.
4. Set `ALLOWED_ORIGINS` to the exact deployed UI origin(s), with no wildcards. The checked-in localhost value is for local development only. Keep `APP_ENV=production`; this controls HTTPS-only handoff behavior. The `dev:worker` npm script explicitly overrides it only for local HTTP.
5. Configure provider keys owned by this engine only after reviewing the provider's current free-quota/billing terms. Provider requests stay disabled unless an engine administrator explicitly opens the cost guard (`allowPaid`). No free-quota enforcement or spend cap is implemented yet; do not enable provider processing while the $0/month constraint applies.
6. Configure a Fire Counsel base URL/secret only after the separate Fire Counsel repository implements and verifies the signed, idempotent pending-review intake and callback contract. Do not treat engine approval or a receipt as Fire Counsel publication approval.
7. Configure Gmail HTTPS OAuth and Drive folder scope only after reviewing scopes and test data. Drive intake currently remains disabled pending folder verification.

Never use a live document or run a production migration/deployment without explicit approval. The current Fire Counsel route is a contract scaffold and is not a working deployed integration.
