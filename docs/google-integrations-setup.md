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

Create/authorize a Google OAuth client for Gmail API, obtain offline access for the dedicated sending mailbox, and privately store its refresh token. Restrict access to the Cloudflare environment to trusted maintainers. Test with a non-sensitive synthetic upload first. Health checks only report whether configuration appears present; they do not send a test email. Delivery failure must not block processing or approval; investigate through engine events and provider logs without logging token values.

Notices currently cover website upload, processing ready for review, terminal processing failure, Fire Counsel pending-review receipt/failure, and Fire Counsel decision callback. Drive notices will naturally follow when Drive intake is implemented.

## Google Drive intake — not implemented yet

The current scheduled Drive poller is a no-op. Setting these values does not activate file import:

- `GOOGLE_SERVICE_ACCOUNT_JSON`
- `GOOGLE_DRIVE_FOLDER_IDS`

When intake is implemented, configure a dedicated Shared Drive/folder and share only that folder with the service-account identity. Start with read-only Drive scope; grant write scope only if a separately approved behavior genuinely requires it. The planned safe default is top-level folder reads, no recursion unless enabled, originals never moved/deleted/renamed, document revision + file ID deduplication, bounded file/page/size limits, and audit events on import/skip/failure. Do not grant broad access to an entire personal Drive. The engine must not assume that an arbitrary `source_url` is accessible; retrieve only through the configured authenticated Drive API and allowed folder IDs.

Before enabling Drive polling, implement and test a staged intake path: authenticate service account, list and download/export allowed files, enforce MIME/size/page limits, register the source into the existing private intake queue, allow the existing page preparation/review flow to process it, and persist idempotent Drive cursor/revision state. Never update the Drive source file as a side effect of processing. No Drive files are currently accessed by this repository.
