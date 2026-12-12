import { Hono } from 'hono';
import type { WorkerContext } from '../env';

export const healthRoutes = new Hono<WorkerContext>();
healthRoutes.get('/', (c) => c.json({
  status: 'ok',
  service: 'fire-counsel-document-engine',
  timestamp: new Date().toISOString(),
  configured: {
    database: Boolean(c.env.DATABASE_URL),
    documentStorage: Boolean(c.env.DOCUMENTS),
    processingQueue: Boolean(c.env.DOCUMENT_QUEUE),
    fireCounselIntake: Boolean(c.env.FIRE_COUNSEL_API_BASE_URL && c.env.FIRE_COUNSEL_API_SECRET),
    driveIngestion: Boolean(c.env.GOOGLE_SERVICE_ACCOUNT_JSON && c.env.GOOGLE_DRIVE_FOLDER_IDS),
    gmailNotifications: Boolean(c.env.GMAIL_OAUTH_CLIENT_ID && c.env.GMAIL_OAUTH_CLIENT_SECRET && c.env.GMAIL_OAUTH_REFRESH_TOKEN),
  },
}));
