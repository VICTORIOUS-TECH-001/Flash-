import { documentEvents } from '../db/schema';
import type { EngineDatabase } from '../db/client';
import { randomToken } from '../auth/crypto';

export async function recordEvent(db: EngineDatabase, input: {
  documentId?: string | null; actorId?: string | null; eventType: string; message: string; details?: Record<string, unknown>;
}) {
  await db.insert(documentEvents).values({
    id: randomToken(18), documentId: input.documentId ?? null, actorId: input.actorId ?? null,
    eventType: input.eventType, message: input.message.slice(0, 240), details: input.details ?? {},
  });
}
