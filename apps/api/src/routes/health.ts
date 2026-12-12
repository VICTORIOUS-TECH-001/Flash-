import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { getDatabase } from '../db/client';
import { documents, engineUsers } from '../db/schema';
import type { WorkerContext } from '../env';
import { safeErrorDiagnostics } from '../utils/errors';

export const healthRoutes = new Hono<WorkerContext>();
healthRoutes.get('/', async (c) => {
  let databaseReady = false;
  let documentProcessingReady = false;
  try {
    const db = getDatabase(c.env);
    // Check the tables/columns used by setup, login, and scheduled recovery. A
    // configured URL alone is not proof that the Worker can use this schema.
    await db.select({ id: engineUsers.id }).from(engineUsers).limit(1);
    await db.select({ id: documents.id, status: documents.status, leaseUntil: documents.leaseUntil, updatedAt: documents.updatedAt }).from(documents).limit(1);
    databaseReady = true;

    const result = await db.execute(sql`SELECT
      has_table_privilege(current_user, 'public.engine_documents', 'UPDATE') AS can_update_documents
    `);
    documentProcessingReady = Boolean((result.rows[0] as { can_update_documents?: boolean } | undefined)?.can_update_documents);
    if (!documentProcessingReady) console.error('Engine database readiness check failed', { errorType: 'DatabasePermissionError', errorCode: 'engine_documents_update_denied' });
  } catch (error) {
    console.error('Engine database readiness check failed', safeErrorDiagnostics(error));
  }

  const ready = databaseReady && documentProcessingReady;
  return c.json({
    status: ready ? 'ok' : 'degraded',
    service: 'fire-counsel-document-engine',
    timestamp: new Date().toISOString(),
    configured: {
      database: databaseReady,
      documentProcessing: documentProcessingReady,
      documentStorage: Boolean(c.env.DOCUMENTS),
      processingQueue: Boolean(c.env.DOCUMENT_QUEUE),
      fireCounselIntake: Boolean(c.env.FIRE_COUNSEL_API_BASE_URL && c.env.FIRE_COUNSEL_API_SECRET),
      driveIngestion: Boolean(c.env.GOOGLE_SERVICE_ACCOUNT_JSON && c.env.GOOGLE_DRIVE_FOLDER_IDS),
      gmailNotifications: Boolean(c.env.GMAIL_OAUTH_CLIENT_ID && c.env.GMAIL_OAUTH_CLIENT_SECRET && c.env.GMAIL_OAUTH_REFRESH_TOKEN),
    },
  }, ready ? 200 : 503);
});
