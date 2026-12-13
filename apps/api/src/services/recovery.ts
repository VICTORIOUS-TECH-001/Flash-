import { and, eq, isNull, lt, or } from 'drizzle-orm';
import type { EngineBindings } from '../env';
import { getDatabase } from '../db/client';
import { documents, engineSessions } from '../db/schema';

/** Removes expired session rows. Nothing else ever deletes them, so without this the
 * `engine_sessions` table grows forever even though login checks ignore dead rows. */
export async function purgeExpiredSessions(env: EngineBindings): Promise<number> {
  const db = getDatabase(env);
  const removed = await db.delete(engineSessions).where(lt(engineSessions.expiresAt, new Date())).returning({ tokenHash: engineSessions.tokenHash });
  return removed.length;
}

/** Re-queues jobs left behind by a worker exit. The document lease prevents two
 * deliveries from doing the same provider work concurrently. */
export async function recoverStaleJobs(env: EngineBindings): Promise<number> {
  const db = getDatabase(env);
  const now = new Date();
  const grace = new Date(now.getTime() - 5 * 60_000);
  const stale = await db.select({ id: documents.id, status: documents.status }).from(documents)
    .where(or(
      and(eq(documents.status, 'processing'), or(isNull(documents.leaseUntil), lt(documents.leaseUntil, now))),
      and(eq(documents.status, 'queued'), lt(documents.updatedAt, grace)),
    )).limit(20);
  let queued = 0;
  for (const row of stale) {
    const result = await db.update(documents).set({ status: 'queued', leaseToken: null, leaseUntil: null, updatedAt: now }).where(and(eq(documents.id, row.id), eq(documents.status, row.status))).returning({ id: documents.id });
    if (!result.length) continue;
    await env.DOCUMENT_QUEUE.send({ documentId: row.id, attempt: 0, requestedAt: now.toISOString() });
    queued++;
  }
  return queued;
}
