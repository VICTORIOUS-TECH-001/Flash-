// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineBindings } from '../apps/api/src/env';
import { createApp } from '../apps/api/src/app';
import { processDocumentMessage } from '../apps/api/src/services/processor';
import type { ProcessingMessage } from '../apps/api/src/env';
import { cookieFrom, makeBucket, makeEngineDatabase, makePdf } from './helpers/fixtures';

async function signCallback(secret: string, timestamp: string, body: string) {
  const encoder = new TextEncoder();
  const secretBytes = encoder.encode(secret);
  const data = encoder.encode(`${timestamp}.${body}`);
  const key = await crypto.subtle.importKey('raw', secretBytes.buffer, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, data.buffer));
  return [...signature].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

describe('synthetic Worker intake-to-review lifecycle', () => {
  let pg: Awaited<ReturnType<typeof makeEngineDatabase>>['pg'];
  let env: EngineBindings;
  let sourceBucket: ReturnType<typeof makeBucket>;
  let queued: ProcessingMessage[];
  let app: ReturnType<typeof createApp>;
  let fireCounselFetch: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const database = await makeEngineDatabase();
    pg = database.pg;
    const db = database.db;
    sourceBucket = makeBucket();
    queued = [];
    fireCounselFetch = vi.fn(async () => Response.json({ success: true, accepted: true, status: 'pending_admin_review', job_id: 'fc-synthetic-receipt-1', message: 'Document received successfully.' }, { status: 201 }));
    env = {
      APP_ENV: 'test', MOCK_PROVIDERS: 'true', MOCK_FIRE_COUNSEL: 'true',
      DATABASE_URL: 'pglite://in-memory-only', DB: db,
      CREDENTIAL_ENCRYPTION_KEY: '', ADMIN_PASSWORD: 'synthetic-admin-password-01', ADMIN_SESSION_SECRET: 'synthetic-session-secret-01',
      FIRE_COUNSEL_API_BASE_URL: 'https://fire-counsel.synthetic.invalid',
      FIRE_COUNSEL_API_SECRET: 'synthetic-fire-counsel-signing-secret',
      FIRE_COUNSEL_INTAKE_PATH: '/api/admin/document-intelligence/jobs',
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
    await pg.query(`INSERT INTO engine_users (id, email, display_name, role, password_hash, password_salt) VALUES ('admin-synthetic-1', 'admin@synthetic.test', 'Synthetic Admin', 'engine_admin', 'hash-value', 'salt-value')`);
    const login = await app.request('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@synthetic.test', password: 'synthetic-admin-password-01' }),
    }, env);
    expect(login.status).toBe(200);
    const adminCookie = cookieFrom(login);
    const admin = (await login.json() as { data: { user: { id: string } } }).data.user;

    const pageText = 'Synthetic source text. Citation FC-TEST-104 must remain exact.';
    const pdf = makePdf([[pageText]]);
    const file = new File([pdf], 'mock-legal-source.pdf', { type: 'application/pdf' });
    const form = new FormData(); form.set('file', file); form.set('category', 'Past Questions');
    const upload = await app.request('/api/documents', { method: 'POST', headers: { Cookie: adminCookie }, body: form }, env);
    expect(upload.status).toBe(201);
    const documentId = (await upload.json() as { data: { id: string } }).data.id;
    expect(sourceBucket.objects.size).toBe(1);

    // The whole PDF is stored by the API; the Worker extracts its text batches itself.
    const complete = await app.request(`/api/documents/${documentId}/complete-upload`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ pageCount: 1 }),
    }, env);
    expect(complete.status).toBe(202);
    expect(queued).toHaveLength(1);

    // A repeated queue request must not enqueue a second job or report success.
    const repeatComplete = await app.request(`/api/documents/${documentId}/complete-upload`, {
      method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pageCount: 1 }),
    }, env);
    expect(repeatComplete.status).toBe(202);
    expect(queued).toHaveLength(1);
    const startWhileQueued = await app.request(`/api/documents/${documentId}/start`, { method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: '{}' }, env);
    expect(startWhileQueued.status).toBe(202);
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
    expect(approvalData.receipt.status).toBe('pending_admin_review');
    expect(fireCounselFetch).toHaveBeenCalledTimes(1);
    const [outgoingUrl, outgoingInit] = fireCounselFetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(outgoingUrl.pathname).toBe('/api/admin/document-intelligence/jobs');
    expect(new Headers(outgoingInit.headers).get('Authorization')).toBe(`Bearer ${env.FIRE_COUNSEL_API_SECRET}`);
    expect(new Headers(outgoingInit.headers).get('Idempotency-Key')).toBeTruthy();
    const outbound = JSON.parse(String(outgoingInit.body)) as Record<string, unknown>;
    expect(outbound.content).toContain('Corrected synthetic text');
    expect(outbound).not.toHaveProperty('source_file');
    expect(sourceBucket.objects.size).toBe(1); // the original stays private in the engine for a safe retry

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

  it('extracts a multi-page stored source across queued batches until review', async () => {
    await pg.query(`INSERT INTO engine_users (id, email, display_name, role, password_hash, password_salt) VALUES ('admin-synthetic-2', 'image@synthetic.test', 'Image Test', 'engine_admin', 'hash-value', 'salt-value')`);
    const login = await app.request('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'image@synthetic.test', password: 'synthetic-admin-password-01' }),
    }, env);
    expect(login.status).toBe(200);
    const cookie = cookieFrom(login);
    // A large stored source (many pages) is read from storage in batches; the client
    // never uploads page text or page images, so there is no argument/limit boundary.
    const largePages = Array.from({ length: 12 }, (_, index) => [`Synthetic scanned page ${index + 1}`]);
    const source = new File([makePdf(largePages)], 'synthetic-scan.pdf', { type: 'application/pdf' });
    const form = new FormData(); form.set('file', source); form.set('category', 'Synthetic');
    const uploaded = await app.request('/api/documents', { method: 'POST', headers: { Cookie: cookie }, body: form }, env);
    expect(uploaded.status).toBe(201);
    const documentId = (await uploaded.json() as { data: { id: string } }).data.id;
    const complete = await app.request(`/api/documents/${documentId}/complete-upload`, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ pageCount: 12 }),
    }, env);
    expect(complete.status).toBe(202);
    // Drive the queued batches until processing reaches review.
    let guard = 0;
    let status = '';
    do {
      await processDocumentMessage(queued[queued.length - 1], env);
      const detail = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: cookie } }, env);
      status = (await detail.json() as { data: { status: string } }).data.status;
      guard += 1;
    } while (status !== 'needs_review' && guard < 12);
    expect(status).toBe('needs_review');
  });

});
