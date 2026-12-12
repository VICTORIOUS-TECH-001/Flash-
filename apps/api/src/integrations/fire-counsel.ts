import type { EngineBindings } from '../env';
import { ApiError } from '../utils/errors';

export type EngineSubmission = {
  idempotencyKey: string;
  sourceSha256: string;
  fileName: string;
  mimeType: string;
  category: string;
  source: 'website' | 'google_drive';
  sourceReference?: string | null;
  sourceRevision?: string | null;
  originalExtraction: string;
  verifiedTranscription: string;
  pages: Array<{ pageNumber: number; rawText: string; verifiedText: string; confidence: number | null; flags: string[] }>;
  metadata: Record<string, unknown>;
  warnings: string[];
  qualityReport: Record<string, unknown>;
  engineApproval: { userId: string; approvedAt: string; receiptId: string };
};

export type FireCounselReceipt = { submissionId: string; status: 'received' | 'already_received'; receivedAt: string };

/** This contract targets a new Fire Counsel intake route in the separate Fire Counsel
 * repository. The source is multipart (not base64) to avoid expanding private PDFs. */
export async function submitToFireCounsel(env: EngineBindings, payload: EngineSubmission, originalBytes: Uint8Array, fetchImpl: typeof fetch = fetch): Promise<FireCounselReceipt> {
  const base = env.FIRE_COUNSEL_API_BASE_URL?.trim();
  const secret = env.FIRE_COUNSEL_API_SECRET?.trim();
  if (!base || !secret) throw new ApiError(503, 'fire_counsel_not_configured', 'Fire Counsel intake is not configured. The approved document remains private in the engine.');
  const url = new URL(env.FIRE_COUNSEL_INTAKE_PATH || '/api/v1/admin/engine-submissions', base);
  if (url.protocol !== 'https:' && env.APP_ENV !== 'development') throw new ApiError(503, 'integration_requires_https', 'Fire Counsel intake must use HTTPS.');
  const metadataBody = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const canonical = `${timestamp}.${payload.idempotencyKey}.${payload.sourceSha256}.${metadataBody}`;
  const encoder = new TextEncoder();
  const secretBytes = new Uint8Array(encoder.encode(secret));
  const canonicalBytes = new Uint8Array(encoder.encode(canonical));
  const key = await crypto.subtle.importKey('raw', secretBytes.buffer, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signatureBytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, canonicalBytes.buffer));
  const signature = [...signatureBytes].map((part) => part.toString(16).padStart(2, '0')).join('');
  const form = new FormData();
  form.set('metadata', metadataBody);
  const sourceBytes = new Uint8Array(originalBytes.length);
  sourceBytes.set(originalBytes);
  form.set('source', new Blob([sourceBytes.buffer], { type: payload.mimeType }), payload.fileName);
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Idempotency-Key': payload.idempotencyKey,
      'X-Fire-Counsel-Timestamp': timestamp,
      'X-Fire-Counsel-Signature': signature,
      'X-Fire-Counsel-Source-SHA256': payload.sourceSha256,
    },
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(25_000),
  }).catch(() => { throw new ApiError(503, 'fire_counsel_unavailable', 'Fire Counsel could not be reached. The source remains stored for a safe retry.'); });
  if (response.status === 409) throw new ApiError(409, 'fire_counsel_conflict', 'Fire Counsel reported an idempotency conflict. Review the existing submission before retrying.');
  if (!response.ok) throw new ApiError(response.status === 429 ? 429 : 502, 'fire_counsel_rejected', `Fire Counsel intake returned ${response.status}. The engine will retain the original for retry.`);
  const result = await response.json().catch(() => null) as FireCounselReceipt | null;
  if (!result || typeof result.submissionId !== 'string' || !['received', 'already_received'].includes(result.status)) {
    throw new ApiError(502, 'fire_counsel_receipt_invalid', 'Fire Counsel did not return a valid durable intake receipt. The engine retained the source.');
  }
  return result;
}
