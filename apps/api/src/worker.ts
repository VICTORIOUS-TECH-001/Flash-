import { createApp } from './app';
import type { EngineBindings, ProcessingMessage } from './env';
import { processDocumentMessage } from './services/processor';
import { pollDriveSources } from './integrations/google-drive';
import { getDatabase } from './db/client';
import { documents } from './db/schema';
import { eq } from 'drizzle-orm';
import { recordEvent } from './services/events';
import { purgeExpiredSessions, recoverStaleJobs } from './services/recovery';
import { safeErrorDiagnostics } from './utils/errors';
import { notifyEngineAdmins } from './integrations/notifications';

const app = createApp();

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<ProcessingMessage>, env: EngineBindings, _ctx: ExecutionContext) {
    for (const message of batch.messages) {
      try {
        const reachedReview = await processDocumentMessage(message.body, env);
        if (reachedReview) {
          const db = getDatabase(env);
          const [completed] = await db.select({ title: documents.title, status: documents.status, source: documents.source }).from(documents).where(eq(documents.id, message.body.documentId)).limit(1);
          if (completed?.status === 'needs_review') {
            await notifyEngineAdmins(env, 'review_ready', { title: completed.title, documentId: message.body.documentId, status: completed.status, source: completed.source === 'google_drive' ? 'Google Drive' : 'Website' });
          }
        }
        message.ack();
      } catch (error) {
        // Release the processing lease so the queue's own retry (or the scheduled
        // recovery job) can reclaim this job. Without this, the re-delivered message
        // fails its claim because the lease is still held, wasting retries and leaving
        // the document stuck in `processing` until the lease expires.
        try {
          const db = getDatabase(env);
          await db.update(documents).set({ leaseToken: null, leaseUntil: null, status: 'queued' }).where(eq(documents.id, message.body.documentId));
        } catch { /* best-effort; the scheduled recovery job will reclaim the lease */ }
        const code = error instanceof Error && 'code' in error ? String((error as Error & { code?: string }).code).slice(0, 80) : 'PROCESSING_FAILED';
        console.error('Document job failed safely', { documentId: message.body.documentId, code });
        if (message.attempts >= 4) {
          const db = getDatabase(env);
          await db.update(documents).set({ status: 'failed', lastErrorCode: code, leaseToken: null, leaseUntil: null, updatedAt: new Date() }).where(eq(documents.id, message.body.documentId));
          await recordEvent(db, { documentId: message.body.documentId, eventType: 'processing_failed', message: 'Bounded processing retries were exhausted; a human can inspect and retry this job.', details: { code, attempts: message.attempts } });
          const [failed] = await db.select({ title: documents.title, source: documents.source }).from(documents).where(eq(documents.id, message.body.documentId)).limit(1);
          if (failed) await notifyEngineAdmins(env, 'processing_failed', { title: failed.title, documentId: message.body.documentId, status: 'failed', source: failed.source === 'google_drive' ? 'Google Drive' : 'Website', detail: code });
          message.ack();
        } else {
          message.retry({ delaySeconds: Math.min(30 * 2 ** Math.min(message.attempts, 5), 900) });
        }
      }
    }
  },
  async scheduled(_event: ScheduledController, env: EngineBindings, ctx: ExecutionContext) {
    const tasks = [
      { name: 'drive_poll', run: () => pollDriveSources(env) },
      { name: 'stale_job_recovery', run: () => recoverStaleJobs(env) },
      { name: 'session_cleanup', run: () => purgeExpiredSessions(env) },
    ];
    ctx.waitUntil(Promise.all(tasks.map(async ({ name, run }) => {
      try {
        await run();
      } catch (error) {
        // Catch scheduled failures to prevent an unhandled cron exception. Log only
        // the task and safe error identifiers; never log SQL, parameters, or secrets.
        console.error('Scheduled engine task failed', { task: name, ...safeErrorDiagnostics(error) });
      }
    })));
  },
};
