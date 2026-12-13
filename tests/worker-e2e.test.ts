// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings } from '../apps/api/src/env';
import { createApp } from '../apps/api/src/app';
import { processDocumentMessage } from '../apps/api/src/services/processor';
import type { ProcessingMessage } from '../apps/api/src/env';

function makeBucket() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, value: ArrayBuffer | ArrayBufferView | Blob | string) {
      if (typeof value === 'string') objects.set(key, new TextEncoder().encode(value));
      else if (value instanceof Blob) objects.set(key, new Uint8Array(await value.arrayBuffer()));
      else if (value instanceof ArrayBuffer) objects.set(key, new Uint8Array(value));
      else objects.set(key, new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)));
    },
    async get(key: string) {
      const bytes = objects.get(key);
      if (!bytes) return null;
      const owned = new Uint8Array(bytes);
      return { body: new Response(owned).body, arrayBuffer: async () => owned.buffer, httpMetadata: { contentType: 'application/pdf' } };
    },
    async delete(key: string) { objects.delete(key); },
  };
}

function cookieFrom(response: Response) {
  const value = response.headers.get('set-cookie');
  if (!value) throw new Error('Expected an engine session cookie.');
  return value.split(';')[0];
}

async function signCallback(secret: string, timestamp: string, body: string) {
  const encoder = new TextEncoder();
  const secretBytes = encoder.encode(secret);
  const data = encoder.encode(`${timestamp}.${body}`);
  const key = await crypto.subtle.importKey('raw', secretBytes.buffer, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, data.buffer));
  return [...signature].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

describe('synthetic Worker intake-to-review lifecycle', () => {
  let pg: PGlite;
  let env: EngineBindings;
  let sourceBucket: ReturnType<typeof makeBucket>;
  let queued: ProcessingMessage[];
  let app: ReturnType<typeof createApp>;
  let fireCounselFetch: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    pg = new PGlite();
    let migration = await readFile(new URL('../apps/api/migrations/0001_engine.sql', import.meta.url), 'utf8');
    migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
    await pg.exec(migration);
    sourceBucket = makeBucket();
    queued = [];
    fireCounselFetch = vi.fn(async () => Response.json({ submissionId: 'fc-synthetic-receipt-1', status: 'received', receivedAt: new Date().toISOString() }, { status: 201 }));
    const db = drizzle(pg, { schema });
    env = {
      APP_ENV: 'test', MOCK_PROVIDERS: 'true', MOCK_FIRE_COUNSEL: 'true',
      DATABASE_URL: 'pglite://in-memory-only', DB: db,
      CREDENTIAL_ENCRYPTION_KEY: '', BOOTSTRAP_TOKEN: 'synthetic-bootstrap-token-very-long',
      FIRE_COUNSEL_API_BASE_URL: 'https://fire-counsel.synthetic.invalid',
      FIRE_COUNSEL_API_SECRET: 'synthetic-fire-counsel-signing-secret',
      FIRE_COUNSEL_INTAKE_PATH: '/api/v1/admin/engine-submissions',
      MAX_DOCUMENT_MB: '20', MAX_DOCUMENT_PAGES: '200',
      ALLOWED_ORIGINS: 'http://localhost:5173',
      DOCUMENTS: sourceBucket as unknown as R2Bucket,
      DOCUMENT_QUEUE: { send: async (message: ProcessingMessage) => { queued.push(message); } } as unknown as Queue<ProcessingMessage>,
      TEST_FETCH: fireCounselFetch as unknown as typeof fetch,
    } as EngineBindings;
    app = createApp();
  });

  afterEach(async () => { await pg.close(); });

  it('keeps source private through mock processing, editor correction, admin handoff, and separate counsel approval', async () => {
    const bootstrap = await app.request('/api/auth/bootstrap', {
      method: 'POST', headers: { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@synthetic.test', displayName: 'Synthetic Admin', password: 'synthetic-admin-password-01' }),
    }, env);
    expect(bootstrap.status).toBe(201);
    const adminCookie = cookieFrom(bootstrap);
    const admin = (await bootstrap.json() as { data: { user: { id: string } } }).data.user;

    const file = new File(['%PDF-1.4 synthetic source'], 'mock-legal-source.pdf', { type: 'application/pdf' });
    const form = new FormData(); form.set('file', file); form.set('category', 'Past Questions');
    const upload = await app.request('/api/documents', { method: 'POST', headers: { Cookie: adminCookie }, body: form }, env);
    expect(upload.status).toBe(201);
    const documentId = (await upload.json() as { data: { id: string } }).data.id;
    expect(sourceBucket.objects.size).toBe(1);

    const pageText = 'Synthetic source text. Citation FC-TEST-104 must remain exact.';
    const pages = await app.request(`/api/documents/${documentId}/pages`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages: [{ pageNumber: 1, rawText: pageText }] }),
    }, env);
    expect(pages.status).toBe(202);
    const complete = await app.request(`/api/documents/${documentId}/complete-upload`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ pageCount: 1 }),
    }, env);
    expect(complete.status).toBe(202);
    expect(queued).toHaveLength(1);

    // A second complete-upload must not enqueue a second job or report success.
    const repeatComplete = await app.request(`/api/documents/${documentId}/complete-upload`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageCount: 1 }),
    }, env);
    expect(repeatComplete.status).toBe(409);
    expect(queued).toHaveLength(1);

    await processDocumentMessage(queued[0], env);
    const review = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: adminCookie } }, env);
    expect(review.status).toBe(200);
    const reviewData = (await review.json() as { data: { status: string; rawText: string; verifiedText: string; flags: string[]; events: Array<{ eventType: string }> } }).data;
    expect(reviewData.status).toBe('needs_review');
    expect(reviewData.rawText).toContain(pageText);
    expect(reviewData.verifiedText).toContain(pageText);
    expect(reviewData.flags.some((flag) => flag.includes('Development mock'))).toBe(true);
    expect(reviewData.events.some((event) => event.eventType === 'page_mock_prepared')).toBe(true);

    const invitation = await app.request('/api/auth/invitations', {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'editor@synthetic.test', displayName: 'Synthetic Editor', role: 'editor' }),
    }, env);
    expect(invitation.status).toBe(201);
    const inviteUrl = new URL((await invitation.json() as { data: { inviteUrl: string } }).data.inviteUrl);
    const accepted = await app.request('/api/auth/accept-invitation', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inviteUrl.searchParams.get('token'), password: 'synthetic-editor-password-01' }),
    }, env);
    expect(accepted.status).toBe(201);
    const editorCookie = cookieFrom(accepted);

    // A saved transcription may not silently drop or invent a page marker: that would
    // leave the review screen showing text the database does not have.
    const mismatched = await app.request(`/api/documents/${documentId}/transcription`, {
      method: 'PUT', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '[Page 2]\nWrong page marker set for a one-page document.' }),
    }, env);
    expect(mismatched.status).toBe(422);
    expect(await mismatched.json()).toMatchObject({ error: { code: 'page_markers_mismatch' } });

    const correction = await app.request(`/api/documents/${documentId}/transcription`, {
      method: 'PUT', headers: { Cookie: editorCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '[Page 1]\nCorrected synthetic text. Citation FC-TEST-104 must remain exact.', reason: 'Synthetic visual verification' }),
    }, env);
    expect(correction.status).toBe(200);

    const forbiddenApproval = await app.request(`/api/documents/${documentId}/approve`, {
      method: 'POST', headers: { Cookie: editorCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewConfirmed: true }),
    }, env);
    expect(forbiddenApproval.status).toBe(403);

    const approved = await app.request(`/api/documents/${documentId}/approve`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ reviewConfirmed: true }),
    }, env);
    expect(approved.status).toBe(202);
    const approvalData = (await approved.json() as { data: { status: string; receipt: { status: string; submissionId: string } } }).data;
    expect(approvalData.status).toBe('sent_to_counsel');
    expect(approvalData.receipt.status).toBe('received');
    expect(fireCounselFetch).toHaveBeenCalledTimes(1);
    expect(sourceBucket.objects.size).toBe(0); // only removed after the mock durable receipt

    const beforeCounsel = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: adminCookie } }, env);
    expect((await beforeCounsel.json() as { data: { status: string } }).data.status).toBe('sent_to_counsel');

    const callbackBody = JSON.stringify({ documentId, submissionId: 'fc-synthetic-receipt-1', status: 'published', occurredAt: new Date().toISOString() });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = await signCallback(env.FIRE_COUNSEL_API_SECRET!, timestamp, callbackBody);
    const callback = await app.request('/api/integrations/fire-counsel/callback', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Fire-Counsel-Timestamp': timestamp, 'X-Fire-Counsel-Signature': signature }, body: callbackBody,
    }, env);
    expect(callback.status).toBe(200);
    const finalDocument = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: adminCookie } }, env);
    const finalData = (await finalDocument.json() as { data: { status: string; qualityReport: { exactSourceTextMatch: boolean }; revisions: Array<{ oldText: string; newText: string; actorId: string }> } }).data;
    expect(finalData.status).toBe('counsel_approved');
    expect(finalData.revisions).toHaveLength(1);
    expect(finalData.revisions[0].oldText).toContain(pageText);
    expect(finalData.revisions[0].newText).toContain('Corrected synthetic text');
    expect(finalData.revisions[0].actorId).not.toBe(admin.id);
    // The quality report is recomputed on save, so approval sends the corrected text,
    // not the pre-edit "exact match" report produced during processing.
    expect(finalData.qualityReport.exactSourceTextMatch).toBe(false);

    // A signed callback may be replayed or arrive out of order: it must be
    // acknowledged without regressing the published decision or re-running a retry.
    const deliveryFailedBody = JSON.stringify({ documentId, submissionId: 'fc-synthetic-receipt-1', status: 'delivery_failed', occurredAt: new Date().toISOString() });
    const deliveryFailedTimestamp = Math.floor(Date.now() / 1000).toString();
    const deliveryFailed = await app.request('/api/integrations/fire-counsel/callback', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Fire-Counsel-Timestamp': deliveryFailedTimestamp, 'X-Fire-Counsel-Signature': await signCallback(env.FIRE_COUNSEL_API_SECRET!, deliveryFailedTimestamp, deliveryFailedBody) }, body: deliveryFailedBody,
    }, env);
    expect(deliveryFailed.status).toBe(200);
    expect((await deliveryFailed.json() as { data: Record<string, unknown> }).data).toMatchObject({ acknowledged: true, ignored: true, status: 'counsel_approved' });

    const duplicatePublishedBody = JSON.stringify({ documentId, submissionId: 'fc-synthetic-receipt-1', status: 'published', occurredAt: new Date().toISOString() });
    const duplicateTimestamp = Math.floor(Date.now() / 1000).toString();
    const duplicate = await app.request('/api/integrations/fire-counsel/callback', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Fire-Counsel-Timestamp': duplicateTimestamp, 'X-Fire-Counsel-Signature': await signCallback(env.FIRE_COUNSEL_API_SECRET!, duplicateTimestamp, duplicatePublishedBody) }, body: duplicatePublishedBody,
    }, env);
    expect(duplicate.status).toBe(200);
    expect((await duplicate.json() as { data: Record<string, unknown> }).data).toMatchObject({ acknowledged: true, duplicate: true, status: 'counsel_approved' });

    const unchanged = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: adminCookie } }, env);
    expect((await unchanged.json() as { data: { status: string } }).data.status).toBe('counsel_approved');
  });

  it('processes a large scanned-page preview without argument-limit failures', async () => {
    const bootstrap = await app.request('/api/auth/bootstrap', {
      method: 'POST', headers: { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'image@synthetic.test', displayName: 'Image Test', password: 'synthetic-admin-password-03' }),
    }, env);
    expect(bootstrap.status).toBe(201);
    const cookie = cookieFrom(bootstrap);
    const source = new File(['%PDF-1.4 synthetic scan'], 'synthetic-scan.pdf', { type: 'application/pdf' });
    const form = new FormData(); form.set('file', source); form.set('category', 'Synthetic');
    const uploaded = await app.request('/api/documents', { method: 'POST', headers: { Cookie: cookie }, body: form }, env);
    expect(uploaded.status).toBe(201);
    const documentId = (await uploaded.json() as { data: { id: string } }).data.id;

    const preview = new Uint8Array(256_000);
    preview.set([0xff, 0xd8, 0xff]);
    const pages = await app.request(`/api/documents/${documentId}/pages`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages: [{ pageNumber: 1, rawText: 'Synthetic scanned page', imageBase64: Buffer.from(preview).toString('base64'), imageMimeType: 'image/jpeg' }] }),
    }, env);
    expect(pages.status).toBe(202);
    const complete = await app.request(`/api/documents/${documentId}/complete-upload`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ pageCount: 1 }),
    }, env);
    expect(complete.status).toBe(202);
    await processDocumentMessage(queued[0], env);
    const detail = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: cookie } }, env);
    expect((await detail.json() as { data: { status: string } }).data.status).toBe('needs_review');
  });

  it('rolls back account, audit event, and session together if any bootstrap write fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await pg.exec(`
      CREATE FUNCTION fail_engine_session_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic session insert failure'; END;
      $$;
      CREATE TRIGGER fail_engine_session_insert
      BEFORE INSERT ON engine_sessions
      FOR EACH ROW EXECUTE FUNCTION fail_engine_session_insert();
    `);

    const response = await app.request('/api/auth/bootstrap', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.BOOTSTRAP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'atomic@synthetic.test', displayName: 'Atomic Admin', password: 'synthetic-admin-password-02' }),
    }, env);
    expect(response.status).toBe(500);
    expect(response.headers.get('set-cookie')).toBeNull();
    const users = await pg.query('SELECT id FROM engine_users');
    const events = await pg.query("SELECT id FROM engine_document_events WHERE event_type = 'engine_bootstrapped'");
    const sessions = await pg.query('SELECT token_hash FROM engine_sessions');
    expect(users.rows).toHaveLength(0);
    expect(events.rows).toHaveLength(0);
    expect(sessions.rows).toHaveLength(0);
  });
});
