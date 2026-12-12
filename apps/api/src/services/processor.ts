import { and, asc, eq, isNull, lt, or } from 'drizzle-orm';
import type { EngineBindings, ProcessingMessage } from '../env';
import { getDatabase } from '../db/client';
import { documents, documentPages, providerSettings } from '../db/schema';
import { randomToken } from '../auth/crypto';
import { recordEvent } from './events';
import { comparePage, makeQualityReport } from '../documents/quality';
import { verifyPage } from '../providers/router';

const PAGES_PER_JOB = 3;
const LEASE_MS = 240_000;

/** Encode large private page previews without exceeding V8's function argument cap. */
function base64(bytes: Uint8Array) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

/** A job handles only a few pages per queue delivery. Each page write is a durable
 * checkpoint, so a later provider failure does not repeat completed OCR/model calls. */
export async function processDocumentMessage(message: ProcessingMessage, env: EngineBindings): Promise<void> {
  const db = getDatabase(env);
  const now = new Date();
  const leaseToken = randomToken(18);
  const [claimed] = await db.update(documents).set({
    status: 'processing', leaseToken, leaseUntil: new Date(now.getTime() + LEASE_MS),
    progress: 10, updatedAt: now,
  }).where(and(
    eq(documents.id, message.documentId),
    or(eq(documents.status, 'queued'), and(eq(documents.status, 'processing'), or(isNull(documents.leaseUntil), lt(documents.leaseUntil, now)))),
  )).returning({ id: documents.id });
  if (!claimed) return;
  const [document] = await db.select().from(documents).where(eq(documents.id, message.documentId)).limit(1);
  if (!document) return;
  const pages = await db.select().from(documentPages).where(eq(documentPages.documentId, document.id)).orderBy(asc(documentPages.pageNumber));
  const expectedPageCount = document.pageCount || pages.length;
  const warnings = [...document.warnings];
  const configuredProviders = await db.select({ id: providerSettings.id, allowPaid: providerSettings.allowPaid }).from(providerSettings).where(eq(providerSettings.enabled, true));
  const provider = configuredProviders.find((item) => item.allowPaid);
  const mockEnabled = (env.APP_ENV === 'development' || env.APP_ENV === 'test') && env.MOCK_PROVIDERS === 'true';

  if ((!provider || !env.CREDENTIAL_ENCRYPTION_KEY) && !mockEnabled) {
    const unavailableReason = !env.CREDENTIAL_ENCRYPTION_KEY
      ? 'Credential encryption is unavailable; provider calls are paused.'
      : configuredProviders.length
        ? 'Provider cost guard is closed because no verified zero-cost quota is configured. Source pages are ready for manual transcription review.'
        : 'No engine-owned AI provider is configured. Source pages are ready for manual transcription review.';
    warnings.push(unavailableReason);
    for (const page of pages) {
      const pageFlags = [...new Set([...page.flags, ...(!page.rawText.trim() ? ['No text layer; manual transcription or a configured vision provider is required.'] : ['AI comparison not run; compare this page with the source before approval.'])])];
      await db.update(documentPages).set({ flags: pageFlags, verificationStatus: page.verifiedText.trim() ? 'human_reviewed' : 'pending', updatedAt: new Date() }).where(and(eq(documentPages.documentId, document.id), eq(documentPages.pageNumber, page.pageNumber)));
    }
    const finalPages = await db.select().from(documentPages).where(eq(documentPages.documentId, document.id)).orderBy(asc(documentPages.pageNumber));
    await finishForReview(db, document.id, finalPages, expectedPageCount, warnings, leaseToken);
    return;
  }

  if (mockEnabled) warnings.push('Development mock provider used; no paid model or OCR request was made. Human source comparison is still required.');
  const pending = pages.filter((page) => !['ai_checked', 'human_reviewed'].includes(page.verificationStatus));
  const currentBatch = pending.slice(0, PAGES_PER_JOB);
  for (const page of currentBatch) {
    let imageBase64: string | undefined;
    if (page.imageStorageKey) {
      const image = await env.DOCUMENTS.get(page.imageStorageKey);
      if (image) imageBase64 = base64(new Uint8Array(await image.arrayBuffer()));
    }
    if (!page.rawText.trim() && !imageBase64) {
      const pageFlags = [...new Set([...page.flags, 'Page has no readable text or preview image. Check the source file.'])];
      await db.update(documentPages).set({ flags: pageFlags, verificationStatus: 'needs_human', updatedAt: new Date() }).where(and(eq(documentPages.documentId, document.id), eq(documentPages.pageNumber, page.pageNumber)));
      continue;
    }
    const result = await verifyPage(env, { pageNumber: page.pageNumber, rawText: page.rawText, imageBase64, imageMimeType: 'image/jpeg' });
    const checked = comparePage(page.rawText, result.transcription, result.flags, result.confidence);
    await db.update(documentPages).set({ verifiedText: result.transcription, confidence: result.confidence, flags: checked.flags, verificationStatus: result.provider === 'mock' ? 'needs_human' : 'ai_checked', updatedAt: new Date() }).where(and(eq(documentPages.documentId, document.id), eq(documentPages.pageNumber, page.pageNumber)));
    await recordEvent(db, { documentId: document.id, eventType: result.provider === 'mock' ? 'page_mock_prepared' : 'page_ai_verification_completed', message: result.provider === 'mock' ? `Development mock prepared page ${page.pageNumber}; it did not call an AI provider.` : `Page ${page.pageNumber} was checked by a configured engine provider; human verification is still required.`, details: { pageNumber: page.pageNumber, provider: result.provider, model: result.model, confidence: result.confidence, flagCount: checked.flags.length, autoApprovalAllowed: false } });
  }

  const processedCount = pages.length - (pending.length - currentBatch.length);
  const percent = Math.min(95, 10 + Math.floor(processedCount / Math.max(expectedPageCount, 1) * 80));
  const more = pending.length > currentBatch.length;
  if (more) {
    await db.update(documents).set({ status: 'queued', progress: percent, leaseToken: null, leaseUntil: null, updatedAt: new Date() }).where(and(eq(documents.id, document.id), eq(documents.leaseToken, leaseToken)));
    await env.DOCUMENT_QUEUE.send({ documentId: document.id, attempt: 0, requestedAt: new Date().toISOString() });
    return;
  }
  const finalPages = await db.select().from(documentPages).where(eq(documentPages.documentId, document.id)).orderBy(asc(documentPages.pageNumber));
  await finishForReview(db, document.id, finalPages, expectedPageCount, warnings, leaseToken);
}


async function finishForReview(
  db: ReturnType<typeof getDatabase>, documentId: string,
  pages: Array<typeof documentPages.$inferSelect>, expectedPageCount: number,
  warnings: string[], leaseToken: string,
) {
  const qualityReport = makeQualityReport(pages.map((page) => ({ pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: page.verifiedText, confidence: page.confidence, flags: page.flags })), expectedPageCount);
  const allFlags = [...new Set([...warnings, ...pages.flatMap((page) => page.flags)])];
  const updated = await db.update(documents).set({ status: 'needs_review', progress: 100, warnings: allFlags, qualityReport, lastErrorCode: null, leaseToken: null, leaseUntil: null, updatedAt: new Date() }).where(and(eq(documents.id, documentId), eq(documents.leaseToken, leaseToken))).returning({ id: documents.id });
  if (updated.length) await recordEvent(db, { documentId, eventType: 'processing_completed_review_required', message: 'Processing completed; the complete source is waiting for engine administrator review.', details: { pageCount: pages.length, flaggedPages: pages.filter((page) => page.flags.length).map((page) => page.pageNumber), autoApprovalAllowed: false } });
}
