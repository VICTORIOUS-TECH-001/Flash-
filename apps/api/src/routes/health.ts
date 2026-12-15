import { sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { getDatabase } from '../db/client';
import { documents, documentPages, driveFiles, engineUsers } from '../db/schema';
import type { WorkerContext } from '../env';
import { checkPasswordCryptoSupport, checkSessionCryptoSupport } from '../auth/crypto';
import { safeErrorDiagnostics } from '../utils/errors';
import { gmailConfigured } from '../integrations/gmail';
import { parseServiceAccount } from '../integrations/google-auth';

export const healthRoutes = new Hono<WorkerContext>();
type Check = { status: 'ok' | 'failed' | 'missing' | 'not_configured' | 'not_probed'; code?: string; errorType?: string; missing?: string[] };

healthRoutes.get('/', async (c) => {
  const checks: Record<string, Check> = {
    database: { status: 'failed' },
    schema: { status: 'failed' },
    documentProcessing: { status: 'failed' },
    adminAuth: { status: 'missing' },
    passwordCrypto: { status: 'failed' },
    sessionCrypto: { status: 'failed' },
    documentStorage: { status: c.env.DOCUMENTS ? 'ok' : 'missing' },
    processingQueue: { status: c.env.DOCUMENT_QUEUE ? 'ok' : 'missing' },
    fireCounselIntake: { status: c.env.FIRE_COUNSEL_API_BASE_URL && c.env.FIRE_COUNSEL_API_SECRET && c.env.FIRE_COUNSEL_INTAKE_PATH ? 'not_probed' : 'not_configured' },
    driveIngestion: { status: parseServiceAccount(c.env.GOOGLE_SERVICE_ACCOUNT_JSON) && c.env.GOOGLE_DRIVE_FOLDER_IDS?.trim() ? 'not_probed' : 'not_configured' },
    gmailNotifications: { status: gmailConfigured(c.env) ? 'not_probed' : 'not_configured' },
  };

  const missingAdminSecrets = [
    !c.env.ADMIN_PASSWORD?.trim() ? 'ADMIN_PASSWORD' : null,
    !c.env.ADMIN_SESSION_SECRET?.trim() ? 'ADMIN_SESSION_SECRET' : null,
  ].filter((item): item is string => Boolean(item));
  checks.adminAuth = missingAdminSecrets.length
    ? { status: 'missing', code: 'admin_auth_secrets_missing', missing: missingAdminSecrets }
    : { status: 'ok' };

  await Promise.all([
    checkPasswordCryptoSupport().then(() => { checks.passwordCrypto = { status: 'ok' }; }).catch((error) => {
      const safe = safeErrorDiagnostics(error);
      checks.passwordCrypto = { status: 'failed', ...safe };
    }),
    checkSessionCryptoSupport().then(() => { checks.sessionCrypto = { status: 'ok' }; }).catch((error) => {
      const safe = safeErrorDiagnostics(error);
      checks.sessionCrypto = { status: 'failed', ...safe };
    }),
  ]);

  try {
    const db = getDatabase(c.env);
    await db.execute(sql`SELECT 1 AS connected`);
    checks.database = { status: 'ok' };
    // Read the tables and columns used for authentication and document work,
    // including the checkpoints and Drive registry added by 0002_document_intelligence.sql.
    await db.select({ id: engineUsers.id, active: engineUsers.active }).from(engineUsers).limit(1);
    await db.select({ id: documents.id, status: documents.status, leaseUntil: documents.leaseUntil, updatedAt: documents.updatedAt }).from(documents).limit(1);
    await db.select({ documentId: documentPages.documentId, extractedAt: documentPages.extractedAt, extractionBatch: documentPages.extractionBatch }).from(documentPages).limit(1);
    await db.select({ driveFileId: driveFiles.driveFileId }).from(driveFiles).limit(1);
    checks.schema = { status: 'ok' };

    const result = await db.execute(sql`SELECT
      has_table_privilege(current_user, 'public.engine_documents', 'UPDATE') AS can_update_documents
    `);
    const canUpdateDocuments = Boolean((result.rows[0] as { can_update_documents?: boolean } | undefined)?.can_update_documents);
    checks.documentProcessing = canUpdateDocuments
      ? { status: 'ok' }
      : { status: 'failed', code: 'engine_documents_update_denied' };
    if (!canUpdateDocuments) console.error('Engine database readiness check failed', { errorType: 'DatabasePermissionError', errorCode: 'engine_documents_update_denied' });
  } catch (error) {
    const safe = safeErrorDiagnostics(error);
    if (checks.database.status !== 'ok') checks.database = { status: 'failed', ...safe };
    else checks.schema = { status: 'failed', ...safe };
    checks.documentProcessing = { status: 'failed', ...safe };
    console.error('Engine database readiness check failed', safe);
  }

  const criticalChecks = ['database', 'schema', 'documentProcessing', 'adminAuth', 'passwordCrypto', 'sessionCrypto', 'documentStorage', 'processingQueue'];
  const ready = criticalChecks.every((name) => checks[name]?.status === 'ok');
  return c.json({
    status: ready ? 'ok' : 'degraded',
    service: 'fire-counsel-document-engine',
    timestamp: new Date().toISOString(),
    checks,
    // Keep the original summary fields for existing clients; these are
    // configuration/availability indicators, not live probes of external APIs.
    configured: {
      database: checks.database.status === 'ok' && checks.schema.status === 'ok',
      documentProcessing: checks.documentProcessing.status === 'ok',
      documentStorage: Boolean(c.env.DOCUMENTS),
      processingQueue: Boolean(c.env.DOCUMENT_QUEUE),
      fireCounselIntake: checks.fireCounselIntake.status === 'not_probed',
      driveIngestion: checks.driveIngestion.status === 'not_probed',
      gmailNotifications: checks.gmailNotifications.status === 'not_probed',
      adminAuth: checks.adminAuth.status === 'ok',
      passwordCrypto: checks.passwordCrypto.status === 'ok',
      sessionCrypto: checks.sessionCrypto.status === 'ok',
    },
  }, ready ? 200 : 503);
});
