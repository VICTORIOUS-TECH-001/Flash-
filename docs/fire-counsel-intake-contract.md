# Fire Counsel pending-review intake contract (proposed; receiver not verified)

This document describes the engine-side client contract requested for integration. It does **not** assert that Fire Counsel currently implements the endpoint. Confirm the route, auth, limits, idempotency behavior, storage transaction, and response with the Fire Counsel backend owner before production configuration.

## Engine request

`POST {FIRE_COUNSEL_API_BASE_URL}{FIRE_COUNSEL_INTAKE_PATH}` over HTTPS, server-to-server. `FIRE_COUNSEL_INTAKE_PATH` must be set explicitly; there is no implicit default endpoint.

Headers:

- `Authorization: Bearer <FIRE_COUNSEL_API_SECRET>`
- `Content-Type: application/json`
- `Idempotency-Key: <stable engine delivery UUID>`

JSON fields: `title`, `content` (admin-verified TXT, page markers retained), `course_name`, `course_code`, `topic`, `document_type`, `source`, optional `source_url`, `uploader_id`, `uploader_name`, and `processing_metadata` (source SHA-256, original filename/type, revision, page-level quality flags, warnings, quality report, and engine approval provenance). Original binary source files are not sent by this contract.

The engine rejects cross-origin configured paths and requires HTTPS outside development. It times out after 25 seconds. The stable idempotency key is reused for retry. Secrets and document content are not written to logs.

## Required receiver behavior

The receiver must validate Bearer auth and request fields, apply rate limits, enforce idempotency, and persist the submission and its pending-review job atomically. It must not publish or place the content in production RAG on receipt. Only the Fire Counsel administrator's later approval may make it eligible for publication/RAG ingestion.

On durable commit only, return 2xx JSON matching:

```json
{
  "success": true,
  "accepted": true,
  "status": "pending_admin_review",
  "job_id": "generated-job-id",
  "message": "Document received successfully."
}
```

A duplicate idempotent request may return the same durable job id and the same pending status. The engine treats any response missing explicit success, accepted, the exact pending status, or a non-empty job id as failure; it retains the source for retry. A 2xx response is not approval.

## Still required from Fire Counsel

1. Confirm actual endpoint URL/path and allowed request size/content limits.
2. Confirm Bearer token issuance/rotation, key identification, rate limiting, and whether `Idempotency-Key` is honored.
3. Confirm the exact payload field schema and how `source_url` is authorized/resolved (engine does not assume a Drive link grants access).
4. Confirm atomic persistence and that the receiving item always appears in the admin review queue, never production RAG before admin approval.
5. Confirm actual response shape and status codes, plus callback/status API for later approved/rejected decisions.
6. Provide non-production endpoint and test credentials through a private deployment channel, never chat or source control.

## Current behavior boundary

The engine's own administrator must approve the complete transcription before initiating handoff. Fire Counsel remains authoritative for its separate decision. The existing engine callback route still uses the separately configured shared secret with timestamped HMAC signatures; callback compatibility must be confirmed with the receiver. This adapter contract has only been exercised against synthetic mocks, not Fire Counsel.

## Engine behaviour after approval

- The stored original PDF/DOCX/TXT is **kept** in the engine after a successful handoff (it is not deleted), because this contract sends only verified text; keeping it lets a downstream Fire Counsel delivery failure be retried through `POST /api/documents/:id/retry-handoff` without a duplicate upload.
- A `delivery_failed` callback for the current submission moves the document back to `handoff_pending` (the retryable state) instead of being ignored, so a Fire Counsel-side indexing/publish failure can be re-delivered with the same idempotency key. `published` and `rejected` remain final.
- `wrangler.toml` sets the proposed default `FIRE_COUNSEL_INTAKE_PATH = "/api/admin/document-intelligence/jobs"`. Confirm the real receiver path before enabling production handoff.
