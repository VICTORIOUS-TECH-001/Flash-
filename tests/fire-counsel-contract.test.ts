// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { submitToFireCounsel, type EngineSubmission } from '../apps/api/src/integrations/fire-counsel';
import type { EngineBindings } from '../apps/api/src/env';

const payload: EngineSubmission = {
  idempotencyKey: 'stable-delivery-id', sourceSha256: 'a'.repeat(64), fileName: 'brief.txt', mimeType: 'text/plain',
  category: 'lecture-note', source: 'google_drive', sourceReference: 'https://drive.google.com/file/d/opaque-id', sourceRevision: 'rev-2',
  originalExtraction: '[Page 1]\nsource', verifiedTranscription: '[Page 1]\nverified text',
  pages: [{ pageNumber: 1, rawText: 'source', verifiedText: 'verified text', confidence: 98, flags: [] }],
  metadata: { subject: 'Contract law', course_code: 'LAW101', topic: 'Offer and acceptance' }, warnings: [], qualityReport: { exactSourceTextMatch: true },
  engineApproval: { userId: 'engine-admin', approvedAt: '2026-12-13T00:00:00.000Z', receiptId: 'stable-delivery-id' },
};
const env: EngineBindings = {
  FIRE_COUNSEL_API_BASE_URL: 'https://counsel.example.test', FIRE_COUNSEL_INTAKE_PATH: '/api/admin/document-intelligence/jobs',
  FIRE_COUNSEL_API_SECRET: 'synthetic-secret', APP_ENV: 'test',
} as EngineBindings;

describe('Fire Counsel proposed pending-review client contract', () => {
  it('uses Bearer auth and stable idempotency, sends verified TXT, and requires explicit pending review receipt', async () => {
    const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(new URL(String(url)).pathname).toBe('/api/admin/document-intelligence/jobs');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer synthetic-secret');
      return Response.json({ success: true, accepted: true, status: 'pending_admin_review', job_id: 'job-123' }, { status: 201 });
    });
    const receipt = await submitToFireCounsel(env, payload, new Uint8Array([1, 2, 3]), fetcher as typeof fetch);
    expect(receipt).toMatchObject({ submissionId: 'job-123', status: 'pending_admin_review' });
    const [, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Bearer synthetic-secret');
    expect(headers.get('Idempotency-Key')).toBe('stable-delivery-id');
    expect(headers.get('Content-Type')).toBe('application/json');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ content: '[Page 1]\nverified text', source: 'google_drive', source_url: payload.sourceReference, course_code: 'LAW101', topic: 'Offer and acceptance' });
    expect(body).not.toHaveProperty('originalExtraction');
    expect(body).not.toHaveProperty('source_file');
  });

  it('does not treat success without pending status as acceptance', async () => {
    const fetcher = async () => Response.json({ success: true, accepted: true, status: 'approved', job_id: 'job-123' });
    await expect(submitToFireCounsel(env, payload, undefined, fetcher as typeof fetch)).rejects.toMatchObject({ code: 'fire_counsel_receipt_invalid' });
  });

  it('rejects invalid authentication/receiver rejection and keeps errors safe', async () => {
    const fetcher = async () => Response.json({ error: 'unauthorized' }, { status: 401 });
    await expect(submitToFireCounsel(env, payload, undefined, fetcher as typeof fetch)).rejects.toMatchObject({ code: 'fire_counsel_rejected' });
  });

  it('does not send empty content or guess a receiving path', async () => {
    await expect(submitToFireCounsel({ ...env, FIRE_COUNSEL_INTAKE_PATH: '' }, payload)).rejects.toMatchObject({ code: 'fire_counsel_not_configured' });
    await expect(submitToFireCounsel(env, { ...payload, verifiedTranscription: '   ' })).rejects.toMatchObject({ code: 'submission_content_empty' });
  });

  it('surfaces temporary receiver failures as retryable availability failures', async () => {
    const fetcher = async () => { throw new Error('network failure with secret-like data'); };
    await expect(submitToFireCounsel(env, payload, undefined, fetcher as typeof fetch)).rejects.toMatchObject({ code: 'fire_counsel_unavailable' });
  });
});
