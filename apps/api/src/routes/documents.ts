import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import type { WorkerContext } from '../env';
import { getDatabase } from '../db/client';
import { documents, documentPages, documentEvents, deliveryReceipts, transcriptionRevisions } from '../db/schema';
import { requireEngineAdmin, requireUser } from '../auth/session';
import { randomToken } from '../auth/crypto';
import { recordEvent } from '../services/events';
import { validateDocumentFile, validatePageUpload, MAX_TEXT_CHARS } from '../documents/file-validation';
import { makeQualityReport } from '../documents/quality';
import { submitToFireCounsel, type EngineSubmission } from '../integrations/fire-counsel';
import { notifyEngineAdmins } from '../integrations/notifications';
import { ApiError } from '../utils/errors';

export const documentRoutes = new Hono<WorkerContext>();
const categorySchema = z.string().trim().min(2).max(60);
const metadataSchema = z.object({ subject: z.string().max(160).optional(), level: z.string().max(100).optional(), metadata: z.record(z.string(), z.unknown()).optional() });

function safeDocument(row: typeof documents.$inferSelect, pages: Array<typeof documentPages.$inferSelect> = []) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    source: row.source === 'google_drive' ? 'Google Drive' : 'Website',
    status: row.status,
    progress: row.progress,
    submittedAt: row.createdAt.toISOString(),
    pageCount: row.pageCount || pages.length,
    subject: row.subject || 'Not yet classified',
    level: row.level || 'Not yet classified',
    quality: row.warnings.length ? 'Review' : row.status === 'needs_review' ? 'Good' : 'Unknown',
    qualityReport: row.qualityReport,
    rawText: pages.map((page) => `[Page ${page.pageNumber}]\n${page.rawText}`).join('\n\n'),
    verifiedText: pages.map((page) => `[Page ${page.pageNumber}]\n${page.verifiedText}`).join('\n\n'),
    flags: [...new Set([...row.warnings, ...pages.flatMap((page) => page.flags)])],
    pages: pages.map((page) => ({ pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: page.verifiedText, confidence: page.confidence, flags: page.flags, imageUrl: page.imageStorageKey && !['sent_to_counsel', 'counsel_approved'].includes(row.status) ? `/api/documents/${encodeURIComponent(row.id)}/pages/${page.pageNumber}/image` : null })),
    sourceReference: row.sourceReference,
    deliveryId: row.deliveryId,
    fireCounselSubmissionId: row.fireCounselSubmissionId,
  };
}

async function loadDocument(env: WorkerContext['Bindings'], id: string) {
  const db = getDatabase(env);
  const [row] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!row) throw new ApiError(404, 'document_not_found', 'Document was not found.');
  const pages = await db.select().from(documentPages).where(eq(documentPages.documentId, id)).orderBy(asc(documentPages.pageNumber));
  return { db, row, pages };
}

function parsePageMarker(text: string): Array<{ pageNumber: number; text: string }> {
  const marker = /^\s*\[Page (\d{1,3})\]\s*$/gm;
  const matches = [...text.matchAll(marker)];
  if (!matches.length) return [{ pageNumber: 1, text }];
  return matches.map((match, index) => ({
    pageNumber: Number(match[1]),
    text: text.slice(match.index! + match[0].length, index + 1 < matches.length ? matches[index + 1].index! : text.length).trim(),
  }));
}

function decodePageImage(base64: string, mime: string): Uint8Array {
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)); } catch { throw new ApiError(400, 'page_image_invalid', 'The page preview is not valid base64.'); }
  const starts = (...signature: number[]) => signature.every((part, index) => bytes[index] === part);
  const valid = mime === 'image/jpeg' ? starts(0xff, 0xd8, 0xff)
    : mime === 'image/png' ? starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
      : mime === 'image/webp' ? String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP' : false;
  if (!valid) throw new ApiError(415, 'page_image_signature_mismatch', 'Page preview bytes do not match the image type.');
  return bytes;
}

function toTimeSafeFileName(name: string) { return name.replace(/[^\w .-]/g, '_').replace(/\s+/g, ' ').slice(0, 180) || 'source-document'; }

// Intake stores the original privately and waits for page preparation before queueing.
documentRoutes.post('/', async (c) => {
  const actor = await requireUser(c);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) throw new ApiError(400, 'file_missing', 'Choose a document to upload.');
  const maxBytes = Math.min(Math.max(Number(c.env.MAX_DOCUMENT_MB) || 20, 1), 24) * 1024 * 1024;
  const checked = await validateDocumentFile(file, maxBytes);
  const category = categorySchema.safeParse(form?.get('category'));
  if (!category.success) throw new ApiError(400, 'category_invalid', 'Choose a document category.');
  const id = crypto.randomUUID();
  const key = `sources/${id}/original`;
  const now = new Date();
  const title = checked.fileName.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').slice(0, 250) || 'Document';
  const db = getDatabase(c.env);
  const duplicates = await db.select({ id: documents.id, status: documents.status }).from(documents).where(eq(documents.sha256, checked.sha256)).limit(1);
  if (duplicates.length) throw new ApiError(409, 'duplicate_document', 'This exact source file is already in the engine. Check the existing review item.');
  await c.env.DOCUMENTS.put(key, checked.bytes, { httpMetadata: { contentType: checked.mimeType, cacheControl: 'private, no-store' }, customMetadata: { documentId: id, sha256: checked.sha256 } });
  try {
    await db.insert(documents).values({
      id, title, fileName: checked.fileName, mimeType: checked.mimeType, sizeBytes: checked.size,
      sha256: checked.sha256, storageKey: key, category: category.data, source: 'website',
      status: 'uploaded', progress: 0, createdBy: actor.id, createdAt: now, updatedAt: now,
    });
    await recordEvent(db, { documentId: id, actorId: actor.id, eventType: 'document_uploaded', message: 'Source document received through the engine website.', details: { category: category.data, sha256: checked.sha256, sizeBytes: checked.size } });
  } catch (error) {
    await c.env.DOCUMENTS.delete(key).catch(() => {});
    // The sha256 column is UNIQUE, so a concurrent upload of the same file surfaces
    // here as a unique-violation. Surface it as the same 409 the pre-check returns.
    const isDuplicate = error instanceof Error && (
      (error as { code?: unknown }).code === '23505'
      || /unique|duplicate/i.test(error.message)
    );
    if (isDuplicate) throw new ApiError(409, 'duplicate_document', 'This exact source file is already in the engine. Check the existing review item.');
    throw error;
  }
  void notifyEngineAdmins(c.env, 'upload_received', { title, documentId: id, status: 'uploaded', source: 'Website upload', detail: `Category: ${category.data}` });
  return c.json({ data: safeDocument({
    id, title, fileName: checked.fileName, mimeType: checked.mimeType, sizeBytes: checked.size,
    sha256: checked.sha256, storageKey: key, category: category.data, source: 'website',
    sourceReference: null, sourceRevision: null, status: 'uploaded', progress: 0, pageCount: null,
    subject: null, level: null, metadata: {}, warnings: [], qualityReport: {}, createdBy: actor.id,
    engineApprovedBy: null, engineApprovedAt: null, deliveryId: null, fireCounselSubmissionId: null,
    lastErrorCode: null, leaseToken: null, leaseUntil: null, createdAt: now, updatedAt: now, completedAt: null,
  } as typeof documents.$inferSelect) }, 201);
});

documentRoutes.get('/', async (c) => {
  await requireUser(c);
  const limit = Math.min(Math.max(Number.parseInt(c.req.query('limit') || '50', 10) || 50, 1), 100);
  const rows = await getDatabase(c.env).select().from(documents).orderBy(desc(documents.createdAt)).limit(limit);
  const pages = rows.length ? await getDatabase(c.env).select().from(documentPages).where(inArray(documentPages.documentId, rows.map((row) => row.id))).orderBy(asc(documentPages.pageNumber)) : [];
  const pageMap = new Map<string, typeof pages>();
  for (const page of pages) pageMap.set(page.documentId, [...(pageMap.get(page.documentId) || []), page]);
  return c.json({ data: rows.map((row) => safeDocument(row, pageMap.get(row.id) || [])) });
});

documentRoutes.get('/:id', async (c) => {
  await requireUser(c);
  const { row, pages } = await loadDocument(c.env, c.req.param('id'));
  const events = await getDatabase(c.env).select({ eventType: documentEvents.eventType, message: documentEvents.message, actorId: documentEvents.actorId, details: documentEvents.details, createdAt: documentEvents.createdAt }).from(documentEvents).where(eq(documentEvents.documentId, row.id)).orderBy(desc(documentEvents.createdAt)).limit(100);
  const revisions = await getDatabase(c.env).select({ pageNumber: transcriptionRevisions.pageNumber, oldText: transcriptionRevisions.oldText, newText: transcriptionRevisions.newText, actorId: transcriptionRevisions.actorId, reason: transcriptionRevisions.reason, createdAt: transcriptionRevisions.createdAt }).from(transcriptionRevisions).where(eq(transcriptionRevisions.documentId, row.id)).orderBy(desc(transcriptionRevisions.createdAt)).limit(100);
  return c.json({ data: { ...safeDocument(row, pages), metadata: row.metadata, qualityReport: row.qualityReport, events, revisions } });
});

documentRoutes.get('/:id/pages/:pageNumber/image', async (c) => {
  await requireUser(c);
  const { pages } = await loadDocument(c.env, c.req.param('id'));
  const pageNumber = Number(c.req.param('pageNumber'));
  const page = pages.find((item) => item.pageNumber === pageNumber);
  if (!page?.imageStorageKey) throw new ApiError(404, 'page_image_unavailable', 'No private page preview is available.');
  const object = await c.env.DOCUMENTS.get(page.imageStorageKey);
  if (!object) throw new ApiError(404, 'page_image_unavailable', 'The private page preview is no longer available.');
  c.header('Content-Type', object.httpMetadata?.contentType || 'image/jpeg');
  c.header('Cache-Control', 'private, no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Content-Security-Policy', "default-src 'none'; sandbox");
  return c.body(object.body);
});

documentRoutes.get('/:id/source', async (c) => {
  await requireUser(c);
  const { row } = await loadDocument(c.env, c.req.param('id'));
  const object = await c.env.DOCUMENTS.get(row.storageKey);
  if (!object) throw new ApiError(404, 'source_unavailable', 'The private source copy is no longer available in the engine.');
  c.header('Content-Type', row.mimeType);
  c.header('Content-Disposition', `inline; filename="${toTimeSafeFileName(row.fileName)}"`);
  c.header('Cache-Control', 'private, no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  return c.body(object.body);
});

documentRoutes.post('/:id/pages', async (c) => {
  const actor = await requireUser(c);
  const { db, row } = await loadDocument(c.env, c.req.param('id'));
  if (row.status !== 'uploaded') throw new ApiError(409, 'document_locked', 'Page data can only be added before processing starts.');
  const parsed = await c.req.json().catch(() => null) as { pages?: unknown } | null;
  const maxPages = Math.min(Math.max(Number(c.env.MAX_DOCUMENT_PAGES) || 200, 1), 200);
  const pages = validatePageUpload(parsed?.pages, maxPages);
  const stored = [] as Array<{ pageNumber: number; rawText: string; verifiedText: string; imageStorageKey: string | null; confidence: null; flags: string[]; verificationStatus: string; updatedAt: Date }>;
  for (const page of pages) {
    let imageStorageKey: string | null = null;
    if (page.imageBase64 && page.imageMimeType) {
      const bytes = decodePageImage(page.imageBase64, page.imageMimeType);
      imageStorageKey = `pages/${row.id}/${page.pageNumber}.${page.imageMimeType === 'image/png' ? 'png' : page.imageMimeType === 'image/webp' ? 'webp' : 'jpg'}`;
      await c.env.DOCUMENTS.put(imageStorageKey, bytes, { httpMetadata: { contentType: page.imageMimeType, cacheControl: 'private, no-store' }, customMetadata: { documentId: row.id, pageNumber: String(page.pageNumber) } });
    }
    const values = { documentId: row.id, pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: page.rawText, imageStorageKey, confidence: null, flags: [] as string[], verificationStatus: 'pending', updatedAt: new Date() };
    await db.insert(documentPages).values(values).onConflictDoUpdate({ target: [documentPages.documentId, documentPages.pageNumber], set: { rawText: values.rawText, verifiedText: values.verifiedText, imageStorageKey: values.imageStorageKey, updatedAt: values.updatedAt } });
    stored.push(values);
  }
  const current = await db.select({ pageCount: documents.pageCount }).from(documents).where(eq(documents.id, row.id)).limit(1);
  await db.update(documents).set({ pageCount: Math.max(current[0]?.pageCount || 0, ...pages.map((item) => item.pageNumber)), progress: Math.min(85, Math.max(row.progress, 5)), updatedAt: new Date() }).where(eq(documents.id, row.id));
  await recordEvent(db, { documentId: row.id, actorId: actor.id, eventType: 'page_data_received', message: 'Source pages and text-layer extraction received.', details: { pageNumbers: pages.map((item) => item.pageNumber) } });
  return c.json({ data: { documentId: row.id, receivedPageNumbers: pages.map((item) => item.pageNumber), complete: false } }, 202);
});

documentRoutes.post('/:id/complete-upload', async (c) => {
  const actor = await requireUser(c);
  const maxPages = Math.min(Math.max(Number(c.env.MAX_DOCUMENT_PAGES) || 200, 1), 200);
  const expectedSchema = z.object({ pageCount: z.number().int().min(1).max(maxPages) });
  const input = expectedSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new ApiError(400, 'page_count_invalid', `Page count must be between 1 and ${maxPages}.`);
  const { db, row } = await loadDocument(c.env, c.req.param('id'));
  if (row.status !== 'uploaded') throw new ApiError(409, 'document_not_uploading', 'This document is no longer accepting page data.');
  const pages = await db.select({ pageNumber: documentPages.pageNumber, rawText: documentPages.rawText }).from(documentPages).where(eq(documentPages.documentId, row.id)).orderBy(asc(documentPages.pageNumber));
  if (pages.reduce((sum, item) => sum + item.rawText.length, 0) > MAX_TEXT_CHARS) throw new ApiError(413, 'document_text_too_large', 'The complete extracted document exceeds the two million character limit.');
  const present = new Set(pages.map((item) => item.pageNumber));
  const missing = Array.from({ length: input.data.pageCount }, (_, index) => index + 1).filter((pageNo) => !present.has(pageNo));
  const outside = pages.some((item) => item.pageNumber > input.data.pageCount);
  if (missing.length || outside) throw new ApiError(422, 'page_sequence_incomplete', `All ${input.data.pageCount} source pages must be uploaded in order before processing. Missing page(s): ${missing.slice(0, 12).join(', ') || 'none'}.`);
  const updated = await db.update(documents).set({ status: 'queued', progress: 8, pageCount: input.data.pageCount, updatedAt: new Date() }).where(and(eq(documents.id, row.id), eq(documents.status, 'uploaded'))).returning({ id: documents.id });
  // A concurrent complete-upload (or a status change) can win the race; without this
  // check the request would still enqueue a second job and report success.
  if (!updated.length) throw new ApiError(409, 'document_not_uploading', 'This document is no longer accepting page data.');
  await c.env.DOCUMENT_QUEUE.send({ documentId: row.id, attempt: 0, requestedAt: new Date().toISOString() });
  await recordEvent(db, { documentId: row.id, actorId: actor.id, eventType: 'processing_queued', message: 'All pages are registered and document processing was queued.', details: { pageCount: input.data.pageCount } });
  return c.json({ data: { documentId: row.id, status: 'queued', pageCount: input.data.pageCount } }, 202);
});

documentRoutes.put('/:id/transcription', async (c) => {
  const actor = await requireUser(c);
  const parsed = z.object({ text: z.string().min(1).max(MAX_TEXT_CHARS), reason: z.string().max(300).optional() }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || !parsed.data.text.trim()) throw new ApiError(400, 'transcription_invalid', 'Enter a non-empty transcription within the two million character limit.');
  const { db, row, pages: existingPages } = await loadDocument(c.env, c.req.param('id'));
  if (!['needs_review', 'failed'].includes(row.status)) throw new ApiError(409, 'document_not_editable', 'Only documents waiting for review can be edited.');
  const maxPages = Math.min(Math.max(Number(c.env.MAX_DOCUMENT_PAGES) || 200, 1), 200);
  const updatedPages = parsePageMarker(parsed.data.text);
  if (updatedPages.length > maxPages || new Set(updatedPages.map((page) => page.pageNumber)).size !== updatedPages.length) throw new ApiError(400, 'page_markers_invalid', `Page markers must be unique and within the ${maxPages}-page limit.`);
  // Every stored page must come back exactly once: silently dropping or inventing a
  // page marker would leave the review screen showing text the database does not have,
  // and approval would then submit the stale server-side pages to Fire Counsel.
  const storedNumbers = existingPages.map((page) => page.pageNumber);
  const submittedNumbers = new Set(updatedPages.map((page) => page.pageNumber));
  const missingMarkers = storedNumbers.filter((pageNumber) => !submittedNumbers.has(pageNumber));
  const unknownMarkers = updatedPages.map((page) => page.pageNumber).filter((pageNumber) => !storedNumbers.includes(pageNumber)).sort((a, b) => a - b);
  if (missingMarkers.length || unknownMarkers.length) throw new ApiError(422, 'page_markers_mismatch', `Saved text must keep every existing page marker exactly once. Missing page marker(s): ${missingMarkers.join(', ') || 'none'}. Unknown page marker(s): ${unknownMarkers.join(', ') || 'none'}.`);
  const current = new Map(existingPages.map((page) => [page.pageNumber, page]));
  for (const page of updatedPages) {
    const previous = current.get(page.pageNumber);
    if (previous && previous.verifiedText !== page.text) {
      await db.insert(transcriptionRevisions).values({ id: randomToken(18), documentId: row.id, pageNumber: page.pageNumber, oldText: previous.verifiedText, newText: page.text, actorId: actor.id, reason: parsed.data.reason || 'Manual transcription correction' });
    }
    await db.insert(documentPages).values({ documentId: row.id, pageNumber: page.pageNumber, rawText: previous?.rawText || '', verifiedText: page.text, imageStorageKey: previous?.imageStorageKey || null, confidence: previous?.confidence ?? null, flags: previous?.flags || [], verificationStatus: 'human_reviewed', updatedAt: new Date() }).onConflictDoUpdate({ target: [documentPages.documentId, documentPages.pageNumber], set: { verifiedText: page.text, verificationStatus: 'human_reviewed', updatedAt: new Date() } });
  }
  // The quality report is part of the Fire Counsel payload; recompute it from the
  // corrected pages so approval never sends a stale report produced before the edit.
  const mergedPages = existingPages.map((page) => {
    const replacement = updatedPages.find((item) => item.pageNumber === page.pageNumber);
    return { pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: replacement ? replacement.text : page.verifiedText, confidence: page.confidence, flags: page.flags };
  });
  const qualityReport = makeQualityReport(mergedPages, row.pageCount || existingPages.length);
  await db.update(documents).set({ qualityReport, updatedAt: new Date() }).where(eq(documents.id, row.id));
  await recordEvent(db, { documentId: row.id, actorId: actor.id, eventType: 'transcription_edited', message: 'Verified transcription was edited and saved.', details: { changedPageCount: updatedPages.filter((page) => current.get(page.pageNumber)?.verifiedText !== page.text).length } });
  return c.json({ data: { documentId: row.id, saved: true } });
});

documentRoutes.patch('/:id/metadata', async (c) => {
  const actor = await requireUser(c);
  const input = metadataSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new ApiError(400, 'metadata_invalid', 'Document metadata is invalid.');
  const { db, row } = await loadDocument(c.env, c.req.param('id'));
  if (!['uploaded', 'needs_review', 'failed'].includes(row.status)) throw new ApiError(409, 'document_not_editable', 'Metadata cannot be changed after engine approval.');
  const metadata = { ...row.metadata, ...(input.data.metadata || {}) };
  await db.update(documents).set({ subject: input.data.subject ?? row.subject, level: input.data.level ?? row.level, metadata, updatedAt: new Date() }).where(eq(documents.id, row.id));
  await recordEvent(db, { documentId: row.id, actorId: actor.id, eventType: 'metadata_updated', message: 'Document metadata was updated by an engine reviewer.' });
  return c.json({ data: { documentId: row.id, subject: input.data.subject ?? row.subject, level: input.data.level ?? row.level, metadata } });
});

documentRoutes.post('/:id/reprocess', async (c) => {
  const actor = await requireUser(c);
  const { db, row } = await loadDocument(c.env, c.req.param('id'));
  if (!['failed', 'needs_review'].includes(row.status)) throw new ApiError(409, 'document_not_reprocessable', 'Only failed or review-stage documents can be reprocessed.');
  await db.update(documents).set({ status: 'queued', progress: 5, lastErrorCode: null, updatedAt: new Date() }).where(eq(documents.id, row.id));
  await c.env.DOCUMENT_QUEUE.send({ documentId: row.id, attempt: 0, requestedAt: new Date().toISOString() });
  await recordEvent(db, { documentId: row.id, actorId: actor.id, eventType: 'reprocessing_requested', message: 'An engine reviewer requested bounded reprocessing.' });
  return c.json({ data: { documentId: row.id, status: 'queued' } }, 202);
});

documentRoutes.post('/:id/reject', async (c) => {
  const admin = await requireEngineAdmin(c);
  const input = z.object({ reason: z.string().trim().min(5).max(800) }).safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new ApiError(400, 'rejection_reason_required', 'Provide a clear rejection reason.');
  const { db, row } = await loadDocument(c.env, c.req.param('id'));
  if (!['needs_review', 'failed'].includes(row.status)) throw new ApiError(409, 'document_not_rejectable', 'This document is no longer awaiting engine review.');
  await db.update(documents).set({ status: 'rejected', updatedAt: new Date(), warnings: [...row.warnings, `Rejected: ${input.data.reason}`] }).where(eq(documents.id, row.id));
  await recordEvent(db, { documentId: row.id, actorId: admin.id, eventType: 'document_rejected', message: 'Engine administrator rejected the full document.', details: { reason: input.data.reason } });
  return c.json({ data: { documentId: row.id, status: 'rejected' } });
});

documentRoutes.post('/:id/approve', async (c) => {
  const admin = await requireEngineAdmin(c);
  const input = z.object({ reviewConfirmed: z.literal(true) }).safeParse(await c.req.json().catch(() => null));
  if (!input.success) throw new ApiError(400, 'full_document_confirmation_required', 'Confirm that you reviewed the complete source document and all flagged items.');
  const { db, row, pages } = await loadDocument(c.env, c.req.param('id'));
  if (row.status !== 'needs_review') throw new ApiError(409, 'document_not_awaiting_review', 'Only a complete document waiting for review can be approved.');
  const expectedPageCount = row.pageCount || 0;
  if (!expectedPageCount || pages.length !== expectedPageCount || pages.some((page, index) => page.pageNumber !== index + 1)) throw new ApiError(422, 'pages_incomplete', 'Every source page must be present in order before approval.');
  if (pages.some((page) => !page.verifiedText.trim())) throw new ApiError(422, 'transcription_incomplete', 'Every page needs a readable transcription or a documented illegible-page marker before approval.');
  const deliveryId = row.deliveryId || crypto.randomUUID();
  const now = new Date();
  const updated = await db.update(documents).set({ status: 'handoff_pending', engineApprovedBy: admin.id, engineApprovedAt: now, deliveryId, updatedAt: now }).where(and(eq(documents.id, row.id), eq(documents.status, 'needs_review'))).returning({ id: documents.id });
  if (!updated.length) throw new ApiError(409, 'approval_conflict', 'This document was updated by another reviewer. Refresh before approving.');
  await db.insert(deliveryReceipts).values({ id: deliveryId, documentId: row.id, status: 'pending', requestHash: row.sha256, submittedAt: now });
  await recordEvent(db, { documentId: row.id, actorId: admin.id, eventType: 'engine_approved', message: 'Engine administrator approved the full document for Fire Counsel submission.', details: { deliveryId, pageCount: expectedPageCount } });

  try {
    const object = await c.env.DOCUMENTS.get(row.storageKey);
    if (!object) throw new ApiError(503, 'source_unavailable', 'The original source file is unavailable. The approval is recorded but handoff is blocked.');
    const originalBytes = new Uint8Array(await object.arrayBuffer());
    const rawText = pages.map((page) => `[Page ${page.pageNumber}]\n${page.rawText}`).join('\n\n');
    const verifiedText = pages.map((page) => `[Page ${page.pageNumber}]\n${page.verifiedText}`).join('\n\n');
    const payload: EngineSubmission = {
      idempotencyKey: deliveryId,
      sourceSha256: row.sha256,
      fileName: row.fileName,
      mimeType: row.mimeType,
      category: row.category,
      source: row.source,
      sourceReference: row.sourceReference,
      sourceRevision: row.sourceRevision,
      originalExtraction: rawText,
      verifiedTranscription: verifiedText,
      pages: pages.map((page) => ({ pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: page.verifiedText, confidence: page.confidence, flags: page.flags })),
      metadata: { ...row.metadata, subject: row.subject, level: row.level },
      warnings: [...new Set([...row.warnings, ...pages.flatMap((page) => page.flags)])],
      qualityReport: row.qualityReport,
      engineApproval: { userId: admin.id, approvedAt: now.toISOString(), receiptId: deliveryId },
    };
    const fetchImpl = c.env.APP_ENV === 'test' && c.env.MOCK_FIRE_COUNSEL === 'true' && c.env.TEST_FETCH ? c.env.TEST_FETCH : fetch;
    const receipt = await submitToFireCounsel(c.env, payload, originalBytes, fetchImpl);
    await db.update(documents).set({ status: 'sent_to_counsel', fireCounselSubmissionId: receipt.submissionId, updatedAt: new Date() }).where(eq(documents.id, row.id));
    await db.update(deliveryReceipts).set({ status: 'received', fireCounselId: receipt.submissionId, safeMessage: 'Fire Counsel returned a durable pending-review receipt.', acknowledgedAt: new Date() }).where(eq(deliveryReceipts.id, deliveryId));
    await recordEvent(db, { documentId: row.id, actorId: admin.id, eventType: 'fire_counsel_received', message: 'Fire Counsel durably received the submission for its separate administrator review.', details: { submissionId: receipt.submissionId } });
    void notifyEngineAdmins(c.env, 'fire_counsel_received', { title: row.title, documentId: row.id, status: 'pending_admin_review', source: 'Fire Counsel', detail: `Job ID: ${receipt.submissionId}` });
    // Delete only after the receiving API confirms that original bytes and review data
    // have been durably staged. Keep the audit/transcription data in the engine DB.
    const cleanup = await Promise.allSettled([
      c.env.DOCUMENTS.delete(row.storageKey),
      ...pages.map((page) => page.imageStorageKey ? c.env.DOCUMENTS.delete(page.imageStorageKey) : Promise.resolve()),
    ]);
    if (cleanup.some((result) => result.status === 'rejected')) await recordEvent(db, { documentId: row.id, actorId: admin.id, eventType: 'source_cleanup_pending', message: 'Fire Counsel receipt is durable; one or more temporary source objects remain for later cleanup.', details: { submissionId: receipt.submissionId } });
    return c.json({ data: { documentId: row.id, status: 'sent_to_counsel', receipt } }, 202);
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'fire_counsel_unavailable';
    await db.update(deliveryReceipts).set({ status: 'retryable', responseCode: code, safeMessage: error instanceof ApiError ? error.message : 'Fire Counsel handoff failed; the source remains stored.' }).where(eq(deliveryReceipts.id, deliveryId));
    await recordEvent(db, { documentId: row.id, actorId: admin.id, eventType: 'fire_counsel_handoff_failed', message: 'Engine approval is recorded; delivery requires a safe retry.', details: { code } });
    void notifyEngineAdmins(c.env, 'fire_counsel_failed', { title: row.title, documentId: row.id, status: 'handoff_pending', source: 'Fire Counsel', detail: code });
    return c.json({ data: { documentId: row.id, status: 'handoff_pending', retryable: true }, warning: error instanceof ApiError ? error.message : 'Fire Counsel handoff failed; the original is retained.' }, 202);
  }
});

documentRoutes.post('/:id/retry-handoff', async (c) => {
  const admin = await requireEngineAdmin(c);
  const { db, row, pages } = await loadDocument(c.env, c.req.param('id'));
  if (row.status !== 'handoff_pending' || !row.deliveryId || !row.engineApprovedAt || !row.engineApprovedBy) throw new ApiError(409, 'handoff_not_retryable', 'This document is not waiting for a Fire Counsel delivery retry.');
  const object = await c.env.DOCUMENTS.get(row.storageKey);
  if (!object) throw new ApiError(410, 'source_copy_missing', 'The engine source copy is unavailable. Do not upload a duplicate; reconcile the delivery receipt first.');
  const originalBytes = new Uint8Array(await object.arrayBuffer());
  const payload: EngineSubmission = {
    idempotencyKey: row.deliveryId, sourceSha256: row.sha256, fileName: row.fileName, mimeType: row.mimeType,
    category: row.category, source: row.source, sourceReference: row.sourceReference, sourceRevision: row.sourceRevision,
    originalExtraction: pages.map((page) => `[Page ${page.pageNumber}]\n${page.rawText}`).join('\n\n'),
    verifiedTranscription: pages.map((page) => `[Page ${page.pageNumber}]\n${page.verifiedText}`).join('\n\n'),
    pages: pages.map((page) => ({ pageNumber: page.pageNumber, rawText: page.rawText, verifiedText: page.verifiedText, confidence: page.confidence, flags: page.flags })),
    metadata: { ...row.metadata, subject: row.subject, level: row.level }, warnings: [...new Set([...row.warnings, ...pages.flatMap((page) => page.flags)])],
    qualityReport: row.qualityReport, engineApproval: { userId: row.engineApprovedBy, approvedAt: row.engineApprovedAt.toISOString(), receiptId: row.deliveryId },
  };
  const fetchImpl = c.env.APP_ENV === 'test' && c.env.MOCK_FIRE_COUNSEL === 'true' && c.env.TEST_FETCH ? c.env.TEST_FETCH : fetch;
  const receipt = await submitToFireCounsel(c.env, payload, originalBytes, fetchImpl);
  await db.update(documents).set({ status: 'sent_to_counsel', fireCounselSubmissionId: receipt.submissionId, updatedAt: new Date() }).where(eq(documents.id, row.id));
  await db.update(deliveryReceipts).set({ status: 'received', fireCounselId: receipt.submissionId, safeMessage: 'Fire Counsel returned a durable pending-review receipt.', acknowledgedAt: new Date() }).where(eq(deliveryReceipts.id, row.deliveryId));
  await recordEvent(db, { documentId: row.id, actorId: admin.id, eventType: 'fire_counsel_handoff_retried', message: 'Fire Counsel delivery retry received a durable receipt.' });
  void notifyEngineAdmins(c.env, 'fire_counsel_received', { title: row.title, documentId: row.id, status: 'pending_admin_review', source: 'Fire Counsel', detail: `Job ID: ${receipt.submissionId}` });
  const cleanup = await Promise.allSettled([c.env.DOCUMENTS.delete(row.storageKey), ...pages.map((page) => page.imageStorageKey ? c.env.DOCUMENTS.delete(page.imageStorageKey) : Promise.resolve())]);
  if (cleanup.some((result) => result.status === 'rejected')) await recordEvent(db, { documentId: row.id, actorId: admin.id, eventType: 'source_cleanup_pending', message: 'Fire Counsel receipt is durable; one or more temporary source objects remain for later cleanup.' });
  return c.json({ data: { documentId: row.id, status: 'sent_to_counsel', receipt } }, 202);
});
