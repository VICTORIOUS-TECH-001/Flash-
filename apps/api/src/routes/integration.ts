import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerContext } from '../env';
import { getDatabase } from '../db/client';
import { deliveryReceipts, documents, type EngineDocumentStatus } from '../db/schema';
import { recordEvent } from '../services/events';
import { notifyEngineAdmins } from '../integrations/notifications';
import { ApiError } from '../utils/errors';
import { runInBackground } from '../utils/background';
import { requireEngineAdmin } from '../auth/session';
import { pollDriveSources } from '../integrations/google-drive';
import { parseServiceAccount } from '../integrations/google-auth';
import { gmailConfigured } from '../integrations/gmail';

export const integrationRoutes = new Hono<WorkerContext>();
const callbackSchema = z.object({ documentId: z.string().uuid(), submissionId: z.string().min(8).max(200), status: z.enum(['published', 'rejected', 'delivery_failed']), reason: z.string().max(500).optional(), occurredAt: z.string().datetime() });

function hexBytes(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  return new Uint8Array(value.match(/.{2}/g)!.map((part) => Number.parseInt(part, 16)));
}

integrationRoutes.post('/fire-counsel/callback', async (c) => {
  const secret = c.env.FIRE_COUNSEL_API_SECRET?.trim();
  if (!secret) throw new ApiError(503, 'fire_counsel_not_configured', 'The Fire Counsel callback secret is not configured.');
  const timestamp = c.req.header('X-Fire-Counsel-Timestamp') || '';
  const signatureText = c.req.header('X-Fire-Counsel-Signature') || '';
  const seconds = Number(timestamp);
  if (!Number.isInteger(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) throw new ApiError(401, 'callback_timestamp_invalid', 'The callback timestamp is outside the allowed window.');
  const bodyText = await c.req.text();
  if (bodyText.length > 40_000) throw new ApiError(413, 'callback_too_large', 'The callback is too large.');
  const signature = hexBytes(signatureText);
  if (!signature) throw new ApiError(401, 'callback_signature_invalid', 'The callback signature is invalid.');
  const encoder = new TextEncoder();
  const secretBytes = new Uint8Array(encoder.encode(secret));
  const signedBytes = new Uint8Array(encoder.encode(`${timestamp}.${bodyText}`));
  const key = await crypto.subtle.importKey('raw', secretBytes.buffer, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const signatureBuffer = new ArrayBuffer(signature.byteLength);
  new Uint8Array(signatureBuffer).set(signature);
  const valid = await crypto.subtle.verify('HMAC', key, signatureBuffer, signedBytes.buffer);
  if (!valid) throw new ApiError(401, 'callback_signature_invalid', 'The callback signature is invalid.');
  let body: unknown;
  try { body = JSON.parse(bodyText); } catch { throw new ApiError(400, 'callback_json_invalid', 'The callback body must be valid JSON.'); }
  const parsed = callbackSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, 'callback_invalid', 'The Fire Counsel callback fields are invalid.');
  const input = parsed.data;
  const db = getDatabase(c.env);
  const [row] = await db.select().from(documents).where(and(eq(documents.id, input.documentId), eq(documents.fireCounselSubmissionId, input.submissionId))).limit(1);
  if (!row) throw new ApiError(404, 'submission_not_found', 'The Fire Counsel submission was not found.');
  const nextStatus: EngineDocumentStatus = input.status === 'published' ? 'counsel_approved' : input.status === 'rejected' ? 'rejected' : 'handoff_pending';
  // A correctly signed callback can still be replayed or arrive out of order inside
  // the timestamp window. Acknowledge duplicates without rewriting history, and never
  // let a late callback regress a final decision (for example a published document
  // back to `handoff_pending`, which offers a retry the engine can no longer perform).
  if (row.status === nextStatus) {
    return c.json({ data: { documentId: row.id, status: row.status, acknowledged: true, duplicate: true } });
  }
  // Fire Counsel can report a downstream delivery failure while the version it
  // already accepted (the current submission) is being published — for example its
  // own indexing step failed after publication. That does not create a second review
  // of the same version, so the engine records the failed delivery and returns the
  // document to the retryable handoff state.
  const allowedTransitions: Record<EngineDocumentStatus, EngineDocumentStatus[]> = {
    sent_to_counsel: ['counsel_approved', 'rejected', 'handoff_pending'],
    handoff_pending: ['counsel_approved', 'rejected', 'handoff_pending'],
    rejected: ['counsel_approved'],
    counsel_approved: [],
    uploaded: [], queued: [], processing: [], needs_review: [], engine_approved: [], failed: [],
  };
  if (!allowedTransitions[row.status].includes(nextStatus)) {
    await recordEvent(db, { documentId: row.id, eventType: 'fire_counsel_callback_ignored', message: `Ignored a Fire Counsel callback that would move the document from ${row.status} to ${nextStatus}.`, details: { reportedStatus: input.status, submissionId: input.submissionId } });
    return c.json({ data: { documentId: row.id, status: row.status, acknowledged: true, ignored: true } });
  }
  await db.update(documents).set({ status: nextStatus, completedAt: input.status === 'published' ? new Date(input.occurredAt) : null, updatedAt: new Date() }).where(eq(documents.id, row.id));
  await db.update(deliveryReceipts).set({ status: input.status, safeMessage: input.reason?.slice(0, 500) || `Fire Counsel reported ${input.status}.`, acknowledgedAt: new Date() }).where(eq(deliveryReceipts.id, row.deliveryId || ''));
  await recordEvent(db, { documentId: row.id, eventType: `fire_counsel_${input.status}`, message: input.status === 'published' ? 'Fire Counsel administrator approved and published the document.' : input.status === 'rejected' ? 'Fire Counsel administrator rejected the submission.' : 'Fire Counsel reported a downstream delivery issue.', details: { submissionId: input.submissionId, reason: input.reason || null, occurredAt: input.occurredAt } });
  runInBackground(c, notifyEngineAdmins(c.env, input.status === 'delivery_failed' ? 'fire_counsel_failed' : 'fire_counsel_decision', { title: row.title, documentId: row.id, status: nextStatus, source: 'Fire Counsel', detail: input.reason }));
  return c.json({ data: { documentId: row.id, status: nextStatus, acknowledged: true } });
});

// Manual Drive sync for engine administrators. The same job also runs on the Worker
// cron; this endpoint lets an administrator pick up a new folder file immediately and
// see a safe summary (counts and document ids only — never file contents).
integrationRoutes.post('/google-drive/sync', async (c) => {
  await requireEngineAdmin(c);
  if (!parseServiceAccount(c.env.GOOGLE_SERVICE_ACCOUNT_JSON) || !c.env.GOOGLE_DRIVE_FOLDER_IDS?.trim()) {
    throw new ApiError(503, 'drive_not_configured', 'Google Drive intake is not configured. Set the service-account key and folder ids in the Worker secrets.');
  }
  const summary = await pollDriveSources(c.env);
  return c.json({ data: summary });
});

// Configuration-only status for the signed-in engine administrator. Never contacts
// Google or Fire Counsel and never returns secret values.
integrationRoutes.get('/status', async (c) => {
  await requireEngineAdmin(c);
  return c.json({
    data: {
      fireCounsel: Boolean(c.env.FIRE_COUNSEL_API_BASE_URL?.trim() && c.env.FIRE_COUNSEL_API_SECRET?.trim() && c.env.FIRE_COUNSEL_INTAKE_PATH?.trim()),
      drive: Boolean(parseServiceAccount(c.env.GOOGLE_SERVICE_ACCOUNT_JSON) && c.env.GOOGLE_DRIVE_FOLDER_IDS?.trim()),
      gmail: gmailConfigured(c.env) && Boolean(c.env.GMAIL_SENDER?.trim() && c.env.GMAIL_NOTIFY_TO?.trim()),
      driveIncludeSubfolders: c.env.GOOGLE_DRIVE_INCLUDE_SUBFOLDERS === 'true',
    },
  });
});
