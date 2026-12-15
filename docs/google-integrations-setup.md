# Private Google integration setup

This is a setup guide for the standalone engine. Do not paste OAuth values, service-account JSON, or refresh tokens into chat, commits, browser settings, or issue descriptions. Add secrets only in the private Worker environment (Cloudflare dashboard → Workers & Pages → `flash` → Settings → Variables and Secrets). Preview and production environments must use separate credentials.

## Gmail status notifications

The sender uses the Gmail HTTPS API (`users.messages.send`), not SMTP. Notices are status-only (document title/id, status, and optional workspace URL); never include the extracted document body or source attachment.

Required private Worker settings:

- `GMAIL_OAUTH_CLIENT_ID`
- `GMAIL_OAUTH_CLIENT_SECRET`
- `GMAIL_OAUTH_REFRESH_TOKEN` minted with the Gmail API `gmail.send` scope
- `GMAIL_SENDER` — address authorized for that OAuth mailbox
- `GMAIL_NOTIFY_TO` — comma-separated administrative recipients
- `ENGINE_PUBLIC_URL` — optional HTTPS URL for the private engine UI

`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and `GOOGLE_OAUTH_REFRESH_TOKEN` are accepted as aliases for the same OAuth client, so a deployment that used the older names keeps working. Set one set, not both.

Create/authorize a Google OAuth client for Gmail API, obtain offline access for the dedicated sending mailbox, and privately store its refresh token. Restrict access to the Cloudflare environment to trusted maintainers. Test with a non-sensitive synthetic upload first. Health checks only report whether configuration appears present; they do not send a test email. Delivery failure must not block processing or approval; investigate through engine events and provider logs without logging token values.

Notices cover website upload, Drive import, processing ready for review, terminal processing failure, Fire Counsel pending-review receipt/failure, and Fire Counsel decision callbacks.

## Google Drive intake

Drive intake uses a **read-only service account**. Configure these private Worker settings:

- `GOOGLE_SERVICE_ACCOUNT_JSON` — the service-account key JSON, or the base64 encoding of that JSON (convenient for secret stores that mangle multi-line values).
- `GOOGLE_DRIVE_FOLDER_IDS` — comma-separated folder ids to scan.
- `GOOGLE_DRIVE_DEFAULT_CATEGORY` — category for imported files (default `Other`).
- `GOOGLE_DRIVE_INCLUDE_SUBFOLDERS` — `true` to also scan subfolders (default `false`); enable only if the owner confirmed subfolder scanning.

Setup steps (no credential values ever go into chat, commits or issue descriptions):

1. Create a Google Cloud project, enable the Google Drive API.
2. Create a service account and download its JSON key. Store the key only in the Worker secrets.
3. In Google Drive, share each input folder (or the Shared Drive) with the service-account email as a **Viewer**. Do not grant access to a whole personal drive.
4. Copy the folder ids from each folder URL and set `GOOGLE_DRIVE_FOLDER_IDS`.
5. Run a scan: the 15-minute cron runs it automatically, or an engine administrator can press **Sync Drive now** in Settings (`POST /api/integrations/google-drive/sync`).

What the poller does:

- Lists only the configured folder ids (and their subfolders only when enabled). Supported types: PDF, DOCX, TXT, JPG/PNG/WEBP, and Google Docs exported to DOCX. Everything else is recorded as `skipped_unsupported`, with a bounded scan size (50 files / 50 folders per run).
- Records each Drive file id + revision in `engine_drive_files`, so an unchanged revision is never imported twice and a SHA-256 duplicate of an existing engine document is recorded as `skipped_duplicate` instead of re-imported.
- If a Drive file is edited after it was imported, the new revision is imported only after the previous document has finished (published/rejected). While the older revision is still in review the newer revision is recorded as pending.
- Never moves, renames, edits or deletes Drive files, and never writes back to Drive. Originals are downloaded privately and are **not** deleted after handoff: the intake contract sends only verified text, so the stored source remains available for a safe delivery retry.
- Deleted or permission-revoked files surface as an error status (`drive_file_unavailable` / `drive_permission_denied`) and never crash the scan.
- Drive push notifications are not used: Cloudflare Workers cannot receive Google's webhook verification in this setup, so polling with a 15-minute cron is the reliable, zero-cost option.

The engine never assumes an arbitrary `source_url` grants access; files are retrieved only through the authenticated Drive API for allowed folder ids.
