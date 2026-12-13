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

export type FireCounselReceipt = {
  submissionId: string;
  status: 'pending_admin_review';
  receivedAt: string;
};

type FireCounselJobResponse = {
  success?: boolean;
  accepted?: boolean;
  status?: string;
  job_id?: string;
  message?: string;
};

/**
 * Submit only the reviewed TXT transcription and provenance metadata. This is an
 * engine-side adapter for the proposed Fire Counsel contract; the destination route
 * must be confirmed and implemented by the separate Fire Counsel backend before a
 * production connection is configured. A response is treated as accepted only when
 * it explicitly confirms pending_admin_review and provides its durable job id.
 */
export async function submitToFireCounsel(env: EngineBindings, payload: EngineSubmission, _originalBytes?: Uint8Array, fetchImpl: typeof fetch = fetch): Promise<FireCounselReceipt> {
  const base = env.FIRE_COUNSEL_API_BASE_URL?.trim();
  const secret = env.FIRE_COUNSEL_API_SECRET?.trim();
  const intakePath = env.FIRE_COUNSEL_INTAKE_PATH?.trim();
  if (!base || !secret || !intakePath) throw new ApiError(503, 'fire_counsel_not_configured', 'Fire Counsel intake URL, route, and server credential must be configured. The approved document remains private in the engine.');

  let url: URL;
  let baseUrl: URL;
  try { baseUrl = new URL(base); url = new URL(intakePath, baseUrl); } catch { throw new ApiError(503, 'fire_counsel_not_configured', 'The configured Fire Counsel intake URL is invalid.'); }
  if (url.origin !== baseUrl.origin || (url.protocol !== 'https:' && env.APP_ENV !== 'development')) {
    throw new ApiError(503, 'integration_requires_https', 'Fire Counsel intake must use the configured origin and HTTPS.');
  }

  // The generated delivery id is stable across retry attempts and doubles as the
  // downstream idempotency key. Never include originals, raw provider credentials,
  // or private storage URLs in this request.
  const metadata = payload.metadata || {};
  const content = payload.verifiedTranscription;
  if (!content.trim()) throw new ApiError(422, 'submission_content_empty', 'The verified document text is empty; nothing was sent to Fire Counsel.');
  const requestBody = {
    title: String(metadata.title || payload.fileName.replace(/\.[^.]+$/, '')).slice(0, 250),
    content,
    course_name: typeof metadata.course_name === 'string' ? metadata.course_name : (typeof metadata.subject === 'string' ? metadata.subject : undefined),
    course_code: typeof metadata.course_code === 'string' ? metadata.course_code : undefined,
    topic: typeof metadata.topic === 'string' ? metadata.topic : undefined,
    document_type: payload.category,
    source: payload.source,
    ...(payload.sourceReference ? { source_url: payload.sourceReference } : {}),
    uploader_id: payload.engineApproval.userId,
    uploader_name: typeof metadata.uploader_name === 'string' ? metadata.uploader_name : 'Fire Counsel Visual Engine administrator',
    processing_metadata: {
      source_sha256: payload.sourceSha256,
      source_file_name: payload.fileName,
      source_mime_type: payload.mimeType,
      source_revision: payload.sourceRevision || null,
      page_count: payload.pages.length,
      pages: payload.pages.map(({ pageNumber, confidence, flags }) => ({ page_number: pageNumber, confidence, flags })),
      warnings: payload.warnings,
      quality_report: payload.qualityReport,
      engine_approval: payload.engineApproval,
    },
  };

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': payload.idempotencyKey,
    },
    body: JSON.stringify(requestBody),
    redirect: 'error',
    signal: AbortSignal.timeout(25_000),
  }).catch(() => { throw new ApiError(503, 'fire_counsel_unavailable', 'Fire Counsel could not be reached. The source remains stored for a safe retry.'); });

  if (response.status === 409) throw new ApiError(409, 'fire_counsel_conflict', 'Fire Counsel reported an idempotency conflict. Review the existing submission before retrying.');
  if (!response.ok) throw new ApiError(response.status === 429 ? 429 : 502, 'fire_counsel_rejected', `Fire Counsel intake returned ${response.status}. The engine will retain the original for retry.`);
  const result = await response.json().catch(() => null) as FireCounselJobResponse | null;
  if (!result || result.success !== true || result.accepted !== true || result.status !== 'pending_admin_review' || typeof result.job_id !== 'string' || !result.job_id.trim()) {
    throw new ApiError(502, 'fire_counsel_receipt_invalid', 'Fire Counsel did not confirm durable acceptance into pending admin review. The engine retained the source.');
  }
  return { submissionId: result.job_id, status: 'pending_admin_review', receivedAt: new Date().toISOString() };
}
