import { and, asc, eq, isNull, lt, or } from 'drizzle-orm';
import type { EngineBindings, ProcessingMessage } from '../env';
import { getDatabase } from '../db/client';
import { documents, documentPages, providerSettings } from '../db/schema';
import { randomToken } from '../auth/crypto';
import { bytesToBase64 } from '../utils/base64';
import { recordEvent } from './events';
import { comparePage, makeQualityReport } from '../documents/quality';
import { verifyPage } from '../providers/router';
import { openSourceExtractor, type SourceExtractor } from '../documents/extract';
import { MAX_PAGES, MAX_TEXT_CHARS } from '../documents/file-validation';
import { ApiError } from '../utils/errors';

/** Pages extracted from the stored source per queue delivery. Extraction is
 * checkpointed per page (`extracted_at`), so a later delivery never re-extracts a
 * page that already belongs to a completed batch. */
export const EXTRACT_PAGES_PER_JOB = 4;
/** Pages sent to an AI/OCR provider per queue delivery. */
const PAGES_PER_JOB = 3;
const LEASE_MS = 240_000;

/**
 * A job does a bounded amount of work per queue delivery: it extracts from the stored
 * original in batches (skipping every page whose `extracted_at` is set) and then
 * verifies a few pages through the configured provider. Every write is a durable
 * checkpoint, so a provider failure or Worker restart never repeats completed
 * extraction batches or completed provider calls.
 */
export async function processDocumentMessage(message: ProcessingMessage, env: EngineBindings): Promise<boolean> {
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
  if (!claimed) return false;
  const [document] = await db.select().from(documents).where(eq(documents.id, message.documentId)).limit(1);
  if (!document) return false;

  const warnings = [...document.warnings];
  const maxPages = Math.min(Math.max(Number(env.MAX_DOCUMENT_PAGES) || MAX_PAGES, 1), MAX_PAGES);
  let source: SourceExtractor | null = null;

  try {
    // ---- Stage 1: extract the stored source in resumable batches -------------------
    let pageCount = document.pageCount ?? 0;
    let pages = await db.select().from(documentPages).where(eq(documentPages.documentId, document.id)).orderBy(asc(documentPages.pageNumber));

    // Extraction is pending when the page count is still unknown, when any stored
    // page row has not been checkpointed yet, or when rows for later pages do not
    // exist yet (a resumed job after an earlier batch).
    const extractionPending = !pageCount || pages.length < pageCount || pages.some((page) => !page.extractedAt);
    if (extractionPending) {
      const object = await env.DOCUMENTS.get(document.storageKey);
      if (!object) throw new ApiError(503, 'source_unavailable', 'The stored source file is unavailable, so extraction cannot continue. The review record is preserved.');
      const originalBytes = new Uint8Array(await object.arrayBuffer());
      source = await openSourceExtractor({ bytes: originalBytes, mimeType: document.mimeType, fileName: document.fileName, maxPages });
      if (source.totalPages !== pageCount) {
        pageCount = source.totalPages;
        await db.update(documents).set({ pageCount, updatedAt: new Date() }).where(eq(documents.id, document.id));
      }

      const extractedNumbers = new Set(pages.filter((page) => page.extractedAt).map((page) => page.pageNumber));
      const missing: number[] = [];
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
        if (!extractedNumbers.has(pageNumber)) missing.push(pageNumber);
      }

      if (missing.length) {
        const batch = missing.slice(0, EXTRACT_PAGES_PER_JOB);
        const nextBatch = pages.reduce((maximum, page) => Math.max(maximum, page.extractionBatch ?? 0), 0) + 1;
        const extracted = await source.extractPages(batch);
        const existingChars = pages.reduce((sum, page) => sum + page.rawText.length, 0);
        const batchChars = extracted.reduce((sum, page) => sum + page.rawText.length, 0);
        if (existingChars + batchChars > MAX_TEXT_CHARS) {
          throw new ApiError(413, 'document_text_too_large', 'The extracted document exceeds the two million character limit.');
        }
        const writtenAt = new Date();
        for (const page of extracted) {
          const values = {
            documentId: document.id, pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: page.rawText,
            imageStorageKey: pages.find((item) => item.pageNumber === page.pageNumber)?.imageStorageKey ?? null,
            confidence: null, flags: [] as string[], verificationStatus: 'pending', extractedAt: writtenAt, extractionBatch: nextBatch, updatedAt: writtenAt,
          };
          await db.insert(documentPages).values(values).onConflictDoUpdate({
            target: [documentPages.documentId, documentPages.pageNumber],
            set: { rawText: values.rawText, verifiedText: values.verifiedText, extractedAt: writtenAt, extractionBatch: nextBatch, updatedAt: writtenAt },
          });
        }
        await recordEvent(db, {
          documentId: document.id, eventType: 'extraction_batch_completed',
          message: `Source text extracted for page batch ${nextBatch} (pages ${batch[0]}–${batch[batch.length - 1]}).`,
          details: { batch: nextBatch, pageNumbers: batch, totalPages: pageCount, remainingPages: missing.length - batch.length },
        });
        pages = await db.select().from(documentPages).where(eq(documentPages.documentId, document.id)).orderBy(asc(documentPages.pageNumber));
        const extractedCount = pages.filter((page) => page.extractedAt).length;
        const extractPercent = Math.min(60, 10 + Math.floor(extractedCount / Math.max(pageCount, 1) * 50));
        if (missing.length > batch.length) {
          await db.update(documents).set({ status: 'queued', progress: extractPercent, leaseToken: null, leaseUntil: null, updatedAt: new Date() }).where(and(eq(documents.id, document.id), eq(documents.leaseToken, leaseToken)));
          await env.DOCUMENT_QUEUE.send({ documentId: document.id, attempt: 0, requestedAt: new Date().toISOString() });
          return false;
        }
        await db.update(documents).set({ progress: extractPercent, updatedAt: new Date() }).where(and(eq(documents.id, document.id), eq(documents.leaseToken, leaseToken)));
      }
    }

    // Stage 2 must only run over a complete, fully extracted document: verifying a
    // partial row set would mark pages for review before their text exists.
    if (pageCount && pages.length < pageCount) throw new ApiError(503, 'extraction_incomplete', 'The stored source was only partly extracted; the job will resume from the last completed batch.');

    // ---- Stage 2: AI verification (only pages not already attempted) ----------------
    const expectedPageCount = pageCount || pages.length;
    const configuredProviders = await db.select({ id: providerSettings.id, allowPaid: providerSettings.allowPaid }).from(providerSettings).where(eq(providerSettings.enabled, true)).orderBy(asc(providerSettings.priority));
    const provider = configuredProviders.find((item) => item.allowPaid);
    const mockEnabled = (env.APP_ENV === 'development' || env.APP_ENV === 'test') && env.MOCK_PROVIDERS === 'true';

    // `needs_human` marks a page the AI already attempted (or could not read), so it is
    // never selected again automatically; only an administrator's transcription or a
    // configured provider run can move it forward.
    const pending = pages.filter((page) => !['ai_checked', 'human_reviewed', 'needs_human'].includes(page.verificationStatus));

    if ((!provider || !env.CREDENTIAL_ENCRYPTION_KEY) && !mockEnabled) {
      const unavailableReason = !env.CREDENTIAL_ENCRYPTION_KEY
        ? 'Credential encryption is unavailable; provider calls are paused.'
        : configuredProviders.length
          ? 'Provider cost guard is closed because no verified zero-cost quota is configured. Source pages are ready for manual transcription review.'
          : 'No engine-owned AI provider is configured. Source pages are ready for manual transcription review.';
      warnings.push(unavailableReason);
      for (const page of pending) {
        const pageFlags = [...new Set([...page.flags, ...(!page.rawText.trim() ? ['No text layer; manual transcription or a configured vision provider is required.'] : ['AI comparison not run; compare this page with the source before approval.'])])];
        await db.update(documentPages).set({ flags: pageFlags, verificationStatus: 'needs_human', updatedAt: new Date() }).where(and(eq(documentPages.documentId, document.id), eq(documentPages.pageNumber, page.pageNumber)));
      }
      const finalPages = await db.select().from(documentPages).where(eq(documentPages.documentId, document.id)).orderBy(asc(documentPages.pageNumber));
      return finishForReview(db, document.id, finalPages, expectedPageCount, warnings, leaseToken);
    }

    if (mockEnabled) warnings.push('Development mock provider used; no paid model or OCR request was made. Human source comparison is still required.');
    const currentBatch = pending.slice(0, PAGES_PER_JOB);
    for (const page of currentBatch) {
      let imageBase64: string | undefined;
      if (page.imageStorageKey) {
        const image = await env.DOCUMENTS.get(page.imageStorageKey);
        if (image) imageBase64 = bytesToBase64(new Uint8Array(await image.arrayBuffer()));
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
    const percent = Math.min(95, 60 + Math.floor(processedCount / Math.max(expectedPageCount, 1) * 35));
    const more = pending.length > currentBatch.length;
    if (more) {
      await db.update(documents).set({ status: 'queued', progress: percent, leaseToken: null, leaseUntil: null, updatedAt: new Date() }).where(and(eq(documents.id, document.id), eq(documents.leaseToken, leaseToken)));
      await env.DOCUMENT_QUEUE.send({ documentId: document.id, attempt: 0, requestedAt: new Date().toISOString() });
      return false;
    }
    const finalPages = await db.select().from(documentPages).where(eq(documentPages.documentId, document.id)).orderBy(asc(documentPages.pageNumber));
    return finishForReview(db, document.id, finalPages, expectedPageCount, warnings, leaseToken);
  } finally {
    await source?.close().catch(() => undefined);
  }
}

async function finishForReview(
  db: ReturnType<typeof getDatabase>, documentId: string,
  pages: Array<typeof documentPages.$inferSelect>, expectedPageCount: number,
  warnings: string[], leaseToken: string,
): Promise<boolean> {
  const qualityReport = makeQualityReport(pages.map((page) => ({ pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: page.verifiedText, confidence: page.confidence, flags: page.flags })), expectedPageCount);
  const allFlags = [...new Set([...warnings, ...pages.flatMap((page) => page.flags)])];
  const updated = await db.update(documents).set({ status: 'needs_review', progress: 100, pageCount: expectedPageCount, warnings: allFlags, qualityReport, lastErrorCode: null, leaseToken: null, leaseUntil: null, updatedAt: new Date() }).where(and(eq(documents.id, documentId), eq(documents.leaseToken, leaseToken))).returning({ id: documents.id });
  if (updated.length) await recordEvent(db, { documentId, eventType: 'processing_completed_review_required', message: 'Processing completed; the complete source is waiting for engine administrator review.', details: { pageCount: pages.length, flaggedPages: pages.filter((page) => page.flags.length).map((page) => page.pageNumber), autoApprovalAllowed: false } });
  return updated.length > 0;
}
