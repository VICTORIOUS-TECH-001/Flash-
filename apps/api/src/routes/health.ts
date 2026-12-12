import { Hono } from 'hono';
import { getDatabase } from '../db/client';
import { engineUsers } from '../db/schema';
import type { WorkerContext } from '../env';
import { safeErrorDiagnostics } from '../utils/errors';

export const healthRoutes = new Hono<WorkerContext>();
healthRoutes.get('/', async (c) => {
  let databaseReady = false;
  try {
    // Exercise the same database/table required by setup and sign-in. A configured
    // URL alone is not proof that the Neon endpoint, credentials, and migration work.
    await getDatabase(c.env).select({ id: engineUsers.id }).from(engineUsers).limit(1);
    databaseReady = true;
  } catch (error) {
    console.error('Engine database readiness check failed', safeErrorDiagnostics(error));
  }

  const status = databaseReady ? 'ok' : 'degraded';
  return c.json({
    status,
    service: 'fire-counsel-document-engine',
    timestamp: new Date().toISOString(),
    configured: {
      database: databaseReady,
      documentStorage: Boolean(c.env.DOCUMENTS),
      processingQueue: Boolean(c.env.DOCUMENT_QUEUE),
      fireCounselIntake: Boolean(c.env.FIRE_COUNSEL_API_BASE_URL && c.env.FIRE_COUNSEL_API_SECRET),
      driveIngestion: Boolean(c.env.GOOGLE_SERVICE_ACCOUNT_JSON && c.env.GOOGLE_DRIVE_FOLDER_IDS),
      gmailNotifications: Boolean(c.env.GMAIL_OAUTH_CLIENT_ID && c.env.GMAIL_OAUTH_CLIENT_SECRET && c.env.GMAIL_OAUTH_REFRESH_TOKEN),
    },
  }, databaseReady ? 200 : 503);
});
