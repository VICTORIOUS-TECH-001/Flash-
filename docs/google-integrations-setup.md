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

### Getting the Gmail refresh token (Google Cloud console walkthrough)

The email variables are **not** filled in on the Google Cloud "Create credentials" screen — that screen only gives you the client id and client secret. The refresh token is minted once, by signing in as the sending mailbox outside the engine.

1. In Google Cloud, enable **Gmail API** (APIs & Services → Library → Gmail API → Enable).
2. Go to **Google Auth Platform → Audience** (or OAuth consent screen). If the app is in *Testing*, add the sending mailbox as a **Test user**, otherwise the consent screen will refuse that account.
3. Go to **Google Auth Platform → Data Access** (or OAuth consent screen → Scopes) and add the scope `https://www.googleapis.com/auth/gmail.send` (the narrower send-only scope; the engine never reads mail).
4. Go to **Google Auth Platform → Clients → Create client** → Application type **Web application** (or Desktop app if you run the token script locally). Add an **Authorized redirect URI**: `https://developers.google.com/oauthplayground` if you use the OAuth Playground, or `http://localhost` for a local script.
5. Copy the **Client ID** and **Client secret** into the Worker secrets:
   - `GMAIL_OAUTH_CLIENT_ID` = client id
   - `GMAIL_OAUTH_CLIENT_SECRET` = client secret
6. Mint the refresh token, signed in as the **sending mailbox** (the account in `GMAIL_SENDER`):
   - Easiest: open <https://developers.google.com/oauthplayground>, click the gear → tick *Use your own OAuth credentials*, paste the client id and secret, enter scope `https://www.googleapis.com/auth/gmail.send` in "Input your own scopes", click **Authorize APIs**, sign in with the sending mailbox, then **Exchange authorization code for tokens**, and copy the **Refresh token**.
   - Or run a one-off local OAuth flow with the same client id/secret and scope.
   - The refresh token must come from a consent screen with `access_type=offline` (the Playground does this automatically).
7. Store the refresh token as the Worker secret `GMAIL_OAUTH_REFRESH_TOKEN`, and set:
   - `GMAIL_SENDER` — the sending mailbox address (must be the same account that authorized the token, or a "Send mail as" alias of it)
   - `GMAIL_NOTIFY_TO` — comma-separated addresses that receive the notices (engine admins / Fire Counsel admin)
   - `ENGINE_PUBLIC_URL` — optional HTTPS URL for the private engine UI

Notes:

- Google Cloud's **"Create credentials"** wizard is the wrong screen for this: for Gmail it only creates client ids/secrets. The service-account JSON used for Drive is a different credential — see the Google Drive section below.
- If the consent screen is in *Testing* and the app is a *Web application* client, Google may expire refresh tokens after 7 days. To keep notices working, publish the app (OAuth consent screen → Publishing status → **In production**) or use a Desktop-app client. For a single internal mailbox, "Internal" user type (Workspace only) avoids verification entirely.
- Google returns `invalid_grant` when the refresh token was revoked, expired, or minted for a different client. Re-run step 6 to mint a new token.
- Restrict access to the Cloudflare environment to trusted maintainers. Test with a non-sensitive synthetic upload first. Health checks only report whether configuration appears present; they do not send a test email. Delivery failure must not block processing or approval; investigate through engine events and provider logs without logging token values.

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
