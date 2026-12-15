// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '../apps/api/src/db/schema';
import type { EngineBindings, ProcessingMessage } from '../apps/api/src/env';
import { createApp } from '../apps/api/src/app';
import { EXTRACT_PAGES_PER_JOB, processDocumentMessage } from '../apps/api/src/services/processor';
import { cookieFrom, makeBucket, makeEngineDatabase, makePdf } from './helpers/fixtures';

describe('server-side batched extraction pipeline', () => {
  it('extracts the stored PDF in resumable batches and never redoes completed batches', async () => {
    const { pg, db } = await makeEngineDatabase();
    try {
      const bucket = makeBucket();
      const queued: ProcessingMessage[] = [];
      const env = {
        APP_ENV: 'test', MOCK_PROVIDERS: 'true', MOCK_FIRE_COUNSEL: 'true',
        DATABASE_URL: 'pglite://in-memory-only', DB: db,
        CREDENTIAL_ENCRYPTION_KEY: '', ADMIN_PASSWORD: 'synthetic-admin-password-01', ADMIN_SESSION_SECRET: 'synthetic-session-secret-01',
        FIRE_COUNSEL_API_BASE_URL: 'https://fire-counsel.synthetic.invalid', FIRE_COUNSEL_API_SECRET: 'synthetic-secret', FIRE_COUNSEL_INTAKE_PATH: '/api/admin/document-intelligence/jobs',
        MAX_DOCUMENT_MB: '20', MAX_DOCUMENT_PAGES: '200', ALLOWED_ORIGINS: '',
        DOCUMENTS: bucket as unknown as R2Bucket,
        DOCUMENT_QUEUE: { send: async (message: ProcessingMessage) => { queued.push(message); } } as unknown as Queue<ProcessingMessage>,
      } as unknown as EngineBindings;
      const app = createApp();
      await pg.query(`INSERT INTO engine_users (id, email, display_name, role, password_hash, password_salt) VALUES ('admin-pipeline-1', 'admin@synthetic.test', 'Synthetic Admin', 'engine_admin', 'hash-value', 'salt-value')`);
      const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@synthetic.test', password: 'synthetic-admin-password-01' }) }, env);
      expect(login.status).toBe(200);
      const cookie = cookieFrom(login);

      const pages = Array.from({ length: EXTRACT_PAGES_PER_JOB * 2 + 1 }, (_, index) => [`Page ${index + 1} content. Citation Adebayo v Okonkwo (2024) LPELR-5512(SC).`]);
      const pdf = makePdf(pages);
      const form = new FormData();
      form.set('file', new File([pdf], 'multi-page.pdf', { type: 'application/pdf' }));
      form.set('category', 'Past Questions');
      const upload = await app.request('/api/documents', { method: 'POST', headers: { Cookie: cookie }, body: form }, env);
      expect(upload.status).toBe(201);
      const documentId = (await upload.json() as { data: { id: string } }).data.id;

      // Queueing the stored original works without any browser page text.
      const started = await app.request(`/api/documents/${documentId}/start`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' }, env);
      expect(started.status).toBe(202);
      expect(queued).toHaveLength(1);
      // A repeated start while queued must not enqueue a second job.
      const repeatedStart = await app.request(`/api/documents/${documentId}/start`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' }, env);
      expect(repeatedStart.status).toBe(202);
      expect(queued).toHaveLength(1);
      // The old browser flow queued page text through /pages; that route is gone.
      const removedPagesRoute = await app.request(`/api/documents/${documentId}/pages`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ pages: [{ pageNumber: 1, rawText: 'x' }] }) }, env);
      expect(removedPagesRoute.status).toBe(404);

      // Delivery 1: extraction batch 1 only; then the job re-queues itself.
      const firstReachedReview = await processDocumentMessage(queued[0], env);
      expect(firstReachedReview).toBe(false);
      expect(queued).toHaveLength(2);
      let pageRows = await db.select().from(schema.documentPages).where(eq(schema.documentPages.documentId, documentId));
      expect(pageRows).toHaveLength(EXTRACT_PAGES_PER_JOB);
      expect(pageRows.every((row) => row.extractedAt !== null && row.extractionBatch === 1)).toBe(true);
      const [docAfterFirst] = await db.select().from(schema.documents).where(eq(schema.documents.id, documentId));
      expect(docAfterFirst.pageCount).toBe(pages.length);
      expect(docAfterFirst.status).toBe('queued');

      // Simulate a crash/retry before batch 2: an unexpired lease must block a duplicate delivery.
      const [claimed] = await db.update(schema.documents).set({ status: 'processing', leaseToken: 'live-lease', leaseUntil: new Date(Date.now() + 60_000) }).where(eq(schema.documents.id, documentId)).returning({ id: schema.documents.id });
      expect(claimed.id).toBe(documentId);
      expect(await processDocumentMessage(queued[1], env)).toBe(false);
      pageRows = await db.select().from(schema.documentPages).where(eq(schema.documentPages.documentId, documentId));
      expect(pageRows).toHaveLength(EXTRACT_PAGES_PER_JOB); // nothing re-extracted while the lease is held
      await db.update(schema.documents).set({ status: 'queued', leaseToken: null, leaseUntil: null }).where(eq(schema.documents.id, documentId));

      // Delivery 2: extracts only the second batch (new batch number, earlier pages untouched).
      const secondReachedReview = await processDocumentMessage(queued[1], env);
      expect(secondReachedReview).toBe(false);
      expect(queued).toHaveLength(3);
      pageRows = await db.select().from(schema.documentPages).where(eq(schema.documentPages.documentId, documentId));
      expect(pageRows).toHaveLength(EXTRACT_PAGES_PER_JOB * 2);
      expect(pageRows.filter((row) => row.extractionBatch === 1)).toHaveLength(EXTRACT_PAGES_PER_JOB);
      expect(pageRows.filter((row) => row.extractionBatch === 2)).toHaveLength(EXTRACT_PAGES_PER_JOB);
      // Batch 1 pages still carry the exact text written by batch 1 (not re-extracted).
      expect(pageRows.filter((row) => row.extractionBatch === 1).every((row) => row.rawText.includes('LPELR-5512(SC)'))).toBe(true);

      // Delivery 3: final extraction batch, then the development mock verifies page 1-3.
      const thirdReachedReview = await processDocumentMessage(queued[2], env);
      expect(thirdReachedReview).toBe(false);
      pageRows = await db.select().from(schema.documentPages).where(eq(schema.documentPages.documentId, documentId));
      expect(pageRows).toHaveLength(pages.length);
      expect(pageRows.every((row) => row.extractedAt !== null)).toBe(true);
      expect(pageRows.filter((row) => row.extractionBatch === 3)).toHaveLength(1);
      const rowByNumber = (number: number) => pageRows.find((row) => row.pageNumber === number);
      expect(rowByNumber(1)?.rawText).toContain('Page 1 content');
      expect(rowByNumber(1)?.rawText).toContain('Adebayo v Okonkwo (2024) LPELR-5512(SC)');
      expect(rowByNumber(9)?.rawText).toContain('Page 9 content');

      // Remaining mock verification deliveries (3 pages each) finish the review stage.
      let deliveries = 3;
      let reachedReview = false;
      while (!reachedReview && deliveries < 10) {
        reachedReview = await processDocumentMessage(queued[queued.length - 1], env);
        deliveries += 1;
      }
      expect(reachedReview).toBe(true);
      expect(deliveries).toBe(5); // 3 extraction deliveries + 3 mock-verification batches on delivery 3..5

      const detail = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: cookie } }, env);
      const body = (await detail.json() as { data: { status: string; pageCount: number; pages: Array<{ extractionStatus: string }>; events: Array<{ eventType: string; details: { batch?: number; remainingPages?: number } }> } }).data;
      expect(body.status).toBe('needs_review');
      expect(body.pageCount).toBe(pages.length);
      expect(body.pages.every((page) => page.extractionStatus === 'extracted')).toBe(true);
      const batchEvents = body.events.filter((event) => event.eventType === 'extraction_batch_completed').sort((a, b) => (a.details.batch || 0) - (b.details.batch || 0));
      expect(batchEvents.map((event) => event.details.batch)).toEqual([1, 2, 3]);
      expect(batchEvents.map((event) => event.details.remainingPages)).toEqual([pages.length - EXTRACT_PAGES_PER_JOB, 1, 0]);

      // Reprocessing a finished review keeps every extracted page: each page has
      // already been attempted by the mock provider, so nothing is extracted or
      // verified again.
      await app.request(`/api/documents/${documentId}/reprocess`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' }, env);
      let reprocessed = false;
      for (let attempt = 0; attempt < 4 && !reprocessed; attempt++) {
        const last = queued[queued.length - 1];
        reprocessed = await processDocumentMessage(last, env);
        if (!reprocessed) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      const after = await app.request(`/api/documents/${documentId}`, { headers: { Cookie: cookie } }, env);
      const afterBody = (await after.json() as { data: { status: string; events: Array<{ eventType: string }> } }).data;
      expect(afterBody.status).toBe('needs_review');
      expect(afterBody.events.filter((event) => event.eventType === 'extraction_batch_completed')).toHaveLength(3);
    } finally {
      await pg.close();
    }
  });
});
