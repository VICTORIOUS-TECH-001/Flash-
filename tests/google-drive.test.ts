// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { EngineBindings, ProcessingMessage } from '../apps/api/src/env';
import { pollDriveSources } from '../apps/api/src/integrations/google-drive';
import { getServiceAccountAccessToken, parseServiceAccount, resetServiceAccountTokenCacheForTests, signServiceAccountJwt } from '../apps/api/src/integrations/google-auth';
import * as schema from '../apps/api/src/db/schema';
import { documents, driveFiles } from '../apps/api/src/db/schema';
import { createApp } from '../apps/api/src/app';
import { cookieFrom, makeBucket, makeEngineDatabase, makePdf } from './helpers/fixtures';
import { TEST_SERVICE_ACCOUNT_JSON } from './helpers/test-service-account';

const account = parseServiceAccount(TEST_SERVICE_ACCOUNT_JSON)!;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

describe('Google service-account authentication', () => {
  beforeEach(() => resetServiceAccountTokenCacheForTests());

  it('parses JSON and base64-encoded service-account keys and rejects malformed input', () => {
    expect(account?.clientEmail).toBe('engine@test-project.iam.gserviceaccount.com');
    const base64 = Buffer.from(TEST_SERVICE_ACCOUNT_JSON, 'utf8').toString('base64');
    expect(parseServiceAccount(base64)?.clientEmail).toBe(account.clientEmail);
    expect(parseServiceAccount('')).toBeNull();
    expect(parseServiceAccount('not-json')).toBeNull();
    expect(parseServiceAccount(JSON.stringify({ client_email: 'x@y.z' }))).toBeNull();
  });

  it('signs a verifiable RS256 JWT assertion with the read-only Drive scope', async () => {
    const jwt = await signServiceAccountJwt(account, 'https://www.googleapis.com/auth/drive.readonly', 1_700_000_000);
    const [header, claims, signature] = jwt.split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))).toMatchObject({ alg: 'RS256', typ: 'JWT' });
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'))).toMatchObject({
      iss: account.clientEmail, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: account.tokenUri, iat: 1_700_000_000, exp: 1_700_003_600,
    });
    expect(Buffer.from(signature, 'base64url')).toHaveLength(256);
  });

  it('exchanges the assertion for an access token and caches it', async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const params = new URLSearchParams(String(init?.body));
      expect(params.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
      expect(params.get('assertion')?.split('.')).toHaveLength(3);
      return jsonResponse({ access_token: 'synthetic-drive-token', expires_in: 3600 });
    });
    const first = await getServiceAccountAccessToken(account, 'https://www.googleapis.com/auth/drive.readonly', fetcher as unknown as typeof fetch);
    const second = await getServiceAccountAccessToken(account, 'https://www.googleapis.com/auth/drive.readonly', fetcher as unknown as typeof fetch);
    expect(first).toBe('synthetic-drive-token');
    expect(second).toBe('synthetic-drive-token');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('Google Drive polling intake', () => {
  beforeEach(() => resetServiceAccountTokenCacheForTests());

  it('imports supported files once, skips unchanged revisions and never re-imports duplicates', async () => {
    const { pg, db } = await makeEngineDatabase();
    try {
      const bucket = makeBucket();
      const queued: ProcessingMessage[] = [];
      const env = {
        APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only', DB: db,
        GOOGLE_SERVICE_ACCOUNT_JSON: TEST_SERVICE_ACCOUNT_JSON, GOOGLE_DRIVE_FOLDER_IDS: 'folder-abc, folder-def',
        DOCUMENTS: bucket as unknown as R2Bucket,
        DOCUMENT_QUEUE: { send: async (message: ProcessingMessage) => { queued.push(message); } } as unknown as Queue<ProcessingMessage>,
      } as unknown as EngineBindings;
      const pdfBytes = makePdf([['Drive page one'], ['Drive page two']]);
      const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
      const fetcher = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'synthetic-drive-token', expires_in: 3600 });
        if (url.includes('export')) return new Response(docxBytes, { status: 200, headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } });
        if (url.includes('alt=media')) return new Response(pdfBytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
        const parsed = new URL(url);
        const q = parsed.searchParams.get('q') || '';
        if (q.includes('mimeType') && q.includes('folder')) return jsonResponse({ files: [] });
        if (q.includes("'folder-abc'")) return jsonResponse({ files: [
          { id: 'file-pdf-1', name: 'Evidence Textbook.pdf', mimeType: 'application/pdf', size: String(pdfBytes.length), version: 'v1' },
          { id: 'file-gdoc-1', name: 'Criminal Law Notes', mimeType: 'application/vnd.google-apps.document', version: 'v1' },
          { id: 'file-sheet-1', name: 'Scores.xlsx', mimeType: 'application/vnd.google-apps.spreadsheet', version: 'v1' },
          { id: 'file-big-pdf', name: 'Huge Textbook.pdf', mimeType: 'application/pdf', size: '99999999', version: 'v1' },
        ] });
        return jsonResponse({ files: [
          // Same source bytes as file-pdf-1 under another id: SHA-256 duplicate.
          { id: 'file-pdf-copy', name: 'Evidence Textbook copy.pdf', mimeType: 'application/pdf', size: String(pdfBytes.length), version: 'v1' },
        ] });
      });

      const first = await pollDriveSources(env, fetcher as unknown as typeof fetch);
      expect(first).toMatchObject({ configured: true, foldersScanned: 2, imported: 2, skipped: 3, errors: 0 });
      expect(queued).toHaveLength(2);
      expect(first.documentsQueued).toHaveLength(2);

      const importedDocs = await db.select().from(documents);
      expect(importedDocs).toHaveLength(2);
      expect(importedDocs.every((row) => row.source === 'google_drive' && row.status === 'queued' && row.createdBy === null)).toBe(true);
      const driveDoc = importedDocs.find((row) => row.fileName === 'Evidence Textbook.pdf')!;
      expect(driveDoc.sourceReference).toBe('https://drive.google.com/file/d/file-pdf-1/view');
      expect(driveDoc.sourceRevision).toBe('v1');
      expect(driveDoc.pageCount).toBeNull();
      const docxDoc = importedDocs.find((row) => row.fileName.endsWith('.docx'))!;
      expect(docxDoc.mimeType).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');

      const registry = await db.select().from(driveFiles);
      expect(registry.map((row) => row.status).sort()).toEqual(['imported', 'imported', 'skipped_duplicate', 'skipped_too_large', 'skipped_unsupported']);

      // Second scan with identical Drive revisions must not queue anything new.
      const second = await pollDriveSources(env, fetcher as unknown as typeof fetch);
      expect(second).toMatchObject({ imported: 0 });
      expect(queued).toHaveLength(2);
      expect(await db.select().from(documents)).toHaveLength(2);
    } finally {
      await pg.close();
    }
  });

  it('returns a no-op summary when Drive is not configured and reports auth failure safely', async () => {
    const { pg, db } = await makeEngineDatabase();
    try {
      const env = { APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only', DB: db } as unknown as EngineBindings;
      expect(await pollDriveSources(env)).toMatchObject({ configured: false, imported: 0, errors: 0 });

      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const failed = await pollDriveSources({ ...env, GOOGLE_SERVICE_ACCOUNT_JSON: TEST_SERVICE_ACCOUNT_JSON, GOOGLE_DRIVE_FOLDER_IDS: 'folder-abc' } as EngineBindings,
        (async () => jsonResponse({ error: 'invalid_grant' }, 400)) as unknown as typeof fetch);
      expect(failed).toMatchObject({ configured: true, imported: 0, errors: 1 });
      expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE KEY');
      log.mockRestore();
    } finally {
      await pg.close();
    }
  });
});

describe('Drive revision and duplicate policy', () => {
  beforeEach(() => resetServiceAccountTokenCacheForTests());

  it('defers a changed Drive revision until the current document finishes review, then imports it', async () => {
    const { pg, db } = await makeEngineDatabase();
    try {
      const bucket = makeBucket();
      const queued: ProcessingMessage[] = [];
      const env = {
        APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only', DB: db,
        GOOGLE_SERVICE_ACCOUNT_JSON: TEST_SERVICE_ACCOUNT_JSON, GOOGLE_DRIVE_FOLDER_IDS: 'folder-abc',
        DOCUMENTS: bucket as unknown as R2Bucket,
        DOCUMENT_QUEUE: { send: async (message: ProcessingMessage) => { queued.push(message); } } as unknown as Queue<ProcessingMessage>,
      } as unknown as EngineBindings;
      const v1 = makePdf([['Revision one page']]);
      const v2 = makePdf([['Revision two page']]);
      let revision = 'v1';
      const fetcher = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'synthetic-drive-token', expires_in: 3600 });
        if (url.includes('alt=media')) return new Response(revision === 'v1' ? v1 : v2, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
        const parsed = new URL(url);
        if ((parsed.searchParams.get('q') || '').includes('mimeType') && (parsed.searchParams.get('q') || '').includes('folder')) return jsonResponse({ files: [] });
        return jsonResponse({ files: [{ id: 'file-rev', name: 'Revised Notes.pdf', mimeType: 'application/pdf', size: String((revision === 'v1' ? v1 : v2).length), version: revision }] });
      });

      const first = await pollDriveSources(env, fetcher as unknown as typeof fetch);
      expect(first.imported).toBe(1);
      expect(queued).toHaveLength(1);
      const [firstDoc] = await db.select().from(schema.documents);

      // Revision changes while the first document is still queued for review.
      revision = 'v2';
      const second = await pollDriveSources(env, fetcher as unknown as typeof fetch);
      expect(second.imported).toBe(0);
      expect(second.skipped).toBe(1);
      expect(queued).toHaveLength(1);
      const [registryPending] = await db.select().from(driveFiles);
      expect(registryPending.pendingRevision).toBe('v2');

      // Once the first document finishes (published), the next scan imports the new revision.
      await db.update(schema.documents).set({ status: 'sent_to_counsel' }).where(eq(schema.documents.id, firstDoc.id));
      const third = await pollDriveSources(env, fetcher as unknown as typeof fetch);
      expect(third.imported).toBe(1);
      expect(queued).toHaveLength(2);
      const docs = await db.select().from(schema.documents);
      expect(docs).toHaveLength(2);
      expect(docs.map((doc) => doc.sourceRevision).sort()).toEqual(['v1', 'v2']);
      const [registry] = await db.select().from(driveFiles);
      expect(registry.revision).toBe('v2');
      expect(registry.pendingRevision).toBeNull();
    } finally {
      await pg.close();
    }
  });

  it('exposes admin-only Drive sync and configuration status endpoints', async () => {
    const { pg, db } = await makeEngineDatabase();
    try {
      const bucket = makeBucket();
      const queued: ProcessingMessage[] = [];
      const env = {
        APP_ENV: 'test', DATABASE_URL: 'pglite://in-memory-only', DB: db,
        ADMIN_PASSWORD: 'synthetic-admin-password-01', ADMIN_SESSION_SECRET: 'synthetic-session-secret-01',
        GOOGLE_SERVICE_ACCOUNT_JSON: TEST_SERVICE_ACCOUNT_JSON, GOOGLE_DRIVE_FOLDER_IDS: 'folder-abc',
        GMAIL_OAUTH_CLIENT_ID: 'client', GMAIL_OAUTH_CLIENT_SECRET: 'secret', GMAIL_OAUTH_REFRESH_TOKEN: 'refresh',
        GMAIL_SENDER: 'engine@example.test', GMAIL_NOTIFY_TO: 'admin@example.test',
        DOCUMENTS: bucket as unknown as R2Bucket,
        DOCUMENT_QUEUE: { send: async (message: ProcessingMessage) => { queued.push(message); } } as unknown as Queue<ProcessingMessage>,
      } as unknown as EngineBindings;
      const app = createApp();
      await pg.query(`INSERT INTO engine_users (id, email, display_name, role, password_hash, password_salt) VALUES ('admin-drive-1', 'admin@synthetic.test', 'Synthetic Admin', 'engine_admin', 'hash-value', 'salt-value')`);
      const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@synthetic.test', password: 'synthetic-admin-password-01' }) }, env);
      const cookie = cookieFrom(login);

      const status = await app.request('/api/integrations/status', { headers: { Cookie: cookie } }, env);
      expect(status.status).toBe(200);
      expect((await status.json() as { data: Record<string, unknown> }).data).toMatchObject({ drive: true, gmail: true, fireCounsel: false, driveIncludeSubfolders: false });
      expect((await app.request('/api/integrations/status', {}, env)).status).toBe(401);

      // Sync returns the summary from the Drive poller (injected fetch keeps this offline).
      env.TEST_FETCH = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'synthetic-drive-token', expires_in: 3600 });
        if (url.includes('alt=media')) return new Response(makePdf([['Sync page']]), { status: 200, headers: { 'Content-Type': 'application/pdf' } });
        const parsed = new URL(url);
        if ((parsed.searchParams.get('q') || '').includes('mimeType') && (parsed.searchParams.get('q') || '').includes('folder')) return jsonResponse({ files: [] });
        return jsonResponse({ files: [{ id: 'file-sync', name: 'Sync Notes.pdf', mimeType: 'application/pdf', size: '100', version: 'v1' }] });
      }) as unknown as typeof fetch;
      const sync = await app.request('/api/integrations/google-drive/sync', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' }, env);
      expect(sync.status).toBe(200);
      expect((await sync.json() as { data: { imported: number; documentsQueued: string[] } }).data).toMatchObject({ configured: true, imported: 1 });
      expect(queued).toHaveLength(1);
      expect((await app.request('/api/integrations/google-drive/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, env)).status).toBe(401);
    } finally {
      await pg.close();
    }
  });
});
