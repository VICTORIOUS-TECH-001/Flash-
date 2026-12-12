import { createApp } from './app';
import type { EngineBindings, ProcessingMessage } from './env';
import { processDocumentMessage } from './services/processor';
import { pollDriveSources } from './integrations/google-drive';
import { getDatabase } from './db/client';
import { documents } from './db/schema';
import { eq } from 'drizzle-orm';
import { recordEvent } from './services/events';
import { recoverStaleJobs } from './services/recovery';

const app = createApp();

export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<ProcessingMessage>, env: EngineBindings, _ctx: ExecutionContext) {
    for (const message of batch.messages) {
      try {
        await processDocumentMessage(message.body, env);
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
          message.ack();
        } else {
          message.retry({ delaySeconds: Math.min(30 * 2 ** Math.min(message.attempts, 5), 900) });
        }
      }
    }
  },
  async scheduled(_event: ScheduledController, env: EngineBindings, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.all([pollDriveSources(env), recoverStaleJobs(env)]));
  },
};
