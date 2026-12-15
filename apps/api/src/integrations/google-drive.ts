import { eq } from 'drizzle-orm';
import type { EngineBindings, ProcessingMessage } from '../env';
import { getDatabase } from '../db/client';
import { documents, driveCursors, driveFiles, type DriveFileStatus } from '../db/schema';
import { recordEvent } from '../services/events';
import { inspectFileBytes } from '../documents/file-validation';
import { notifyEngineAdmins } from './notifications';
import { getServiceAccountAccessToken, parseServiceAccount, type ServiceAccount } from './google-auth';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const MAX_FOLDERS_PER_SCAN = 50;
const MAX_FILES_PER_SCAN = 50;
const ERROR_RETRY_MS = 60 * 60_000;
const MAX_EXPORT_BYTES = 10 * 1024 * 1024;

export type DriveSyncSummary = {
  configured: boolean;
  foldersScanned: number;
  filesSeen: number;
  imported: number;
  skipped: number;
  errors: number;
  documentsQueued: string[];
};

type DriveListedFile = { id?: string; name?: string; mimeType?: string; size?: string; version?: string; modifiedTime?: string; md5Checksum?: string };
type DriveListResponse = { files?: DriveListedFile[]; nextPageToken?: string; error?: { message?: string } };

type DriveTarget = { mimeType: string; extension: string; export?: string; googleDoc?: boolean };

const supportedTypes: Record<string, DriveTarget> = {
  'application/pdf': { mimeType: 'application/pdf', extension: 'pdf' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx' },
  'text/plain': { mimeType: 'text/plain', extension: 'txt' },
  'image/jpeg': { mimeType: 'image/jpeg', extension: 'jpg' },
  'image/png': { mimeType: 'image/png', extension: 'png' },
  'image/webp': { mimeType: 'image/webp', extension: 'webp' },
  // Google Docs have no downloadable binary; export them to DOCX through the Drive API.
  'application/vnd.google-apps.document': { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', extension: 'docx', export: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', googleDoc: true },
};

function configuredFolders(env: EngineBindings): string[] {
  return (env.GOOGLE_DRIVE_FOLDER_IDS || '').split(',').map((id) => id.trim()).filter((id) => /^[A-Za-z0-9_-]+$/.test(id));
}

function folderQuery(folderId: string): string {
  return `'${folderId}' in parents and trashed = false`;
}

function safeName(value: string | undefined, extension: string): string {
  const base = (value || `drive-document.${extension}`).replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim().slice(0, 180) || 'drive-document';
  return base.toLowerCase().endsWith(`.${extension}`) ? base : `${base}.${extension}`;
}

function titleFromName(name: string): string {
  return name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/[_]+/g, ' ').slice(0, 250) || 'Drive document';
}

function utcNow(): Date { return new Date(); }

async function driveFetch(url: string, token: string, fetchImpl: typeof fetch): Promise<Response | null> {
  return fetchImpl(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
}

async function listFolderFiles(folderId: string, token: string, fetchImpl: typeof fetch): Promise<{ files: DriveListedFile[]; error?: string }> {
  const files: DriveListedFile[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({
      q: folderQuery(folderId),
      fields: 'nextPageToken, files(id,name,mimeType,size,version,modifiedTime,md5Checksum)',
      pageSize: '100',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const response = await driveFetch(`${DRIVE_API}?${params.toString()}`, token, fetchImpl);
    if (!response) return { files, error: 'drive_unavailable' };
    if (!response.ok) return { files, error: response.status === 401 || response.status === 403 ? 'drive_permission_denied' : response.status === 429 ? 'drive_rate_limited' : 'drive_list_failed' };
    const body = await response.json().catch(() => null) as DriveListResponse | null;
    if (!body) return { files, error: 'drive_response_invalid' };
    files.push(...(body.files || []));
    if (!body.nextPageToken) break;
    pageToken = body.nextPageToken;
  }
  return { files };
}

async function listSubfolders(folderId: string, token: string, fetchImpl: typeof fetch): Promise<string[]> {
  const params = new URLSearchParams({
    q: `${folderQuery(folderId)} and mimeType = 'application/vnd.google-apps.folder'`,
    fields: 'files(id,name)',
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const response = await driveFetch(`${DRIVE_API}?${params.toString()}`, token, fetchImpl);
  if (!response?.ok) return [];
  const body = await response.json().catch(() => null) as { files?: Array<{ id?: string }> } | null;
  return (body?.files || []).map((file) => file.id).filter((id): id is string => Boolean(id && /^[A-Za-z0-9_-]+$/.test(id)));
}

async function downloadFile(file: DriveListedFile, target: DriveTarget, token: string, maxBytes: number, fetchImpl: typeof fetch): Promise<{ bytes: Uint8Array } | { error: string }> {
  if (!file.id) return { error: 'drive_file_id_missing' };
  const url = target.export
    ? `${DRIVE_API}/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(target.export)}`
    : `${DRIVE_API}/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`;
  const response = await driveFetch(url, token, fetchImpl);
  if (!response) return { error: 'drive_unavailable' };
  if (response.status === 404) return { error: 'drive_file_unavailable' };
  if (response.status === 401 || response.status === 403) return { error: 'drive_permission_denied' };
  if (response.status === 429) return { error: 'drive_rate_limited' };
  if (!response.ok) return { error: 'drive_download_failed' };
  const declared = Number(response.headers.get('content-length'));
  const limit = target.export ? Math.min(maxBytes, MAX_EXPORT_BYTES) : maxBytes;
  if (Number.isFinite(declared) && declared > limit) return { error: 'drive_file_too_large' };
  const buffer = await response.arrayBuffer().catch(() => null);
  if (!buffer) return { error: 'drive_download_failed' };
  if (buffer.byteLength > limit) return { error: 'drive_file_too_large' };
  return { bytes: new Uint8Array(buffer) };
}

/**
 * Scheduled Drive polling. Reads configured folders with a read-only service account,
 * imports supported new files (or a new revision of a previously finished file) into the
 * same private intake queue as website uploads, and never re-downloads a Drive file
 * revision that was already imported. It never moves, renames, edits or deletes Drive
 * files. Original bytes remain private in the engine until an administrator approves.
 */
export async function pollDriveSources(env: EngineBindings, fetchImpl: typeof fetch = fetch): Promise<DriveSyncSummary> {
  const fetcher = env.APP_ENV === 'test' && env.TEST_FETCH ? env.TEST_FETCH : fetchImpl;
  return pollDriveSourcesWith(env, fetcher);
}

async function pollDriveSourcesWith(env: EngineBindings, fetchImpl: typeof fetch): Promise<DriveSyncSummary> {
  const summary: DriveSyncSummary = { configured: false, foldersScanned: 0, filesSeen: 0, imported: 0, skipped: 0, errors: 0, documentsQueued: [] };
  const account: ServiceAccount | null = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const rootFolders = configuredFolders(env);
  if (!account || !rootFolders.length) return summary;
  summary.configured = true;

  const token = await getServiceAccountAccessToken(account, DRIVE_SCOPE, fetchImpl);
  if (!token) {
    console.error('Google Drive scan could not obtain a service-account access token', { code: 'drive_auth_failed' });
    summary.errors += 1;
    return summary;
  }

  const db = getDatabase(env);
  const maxBytes = Math.min(Math.max(Number(env.MAX_DOCUMENT_MB) || 20, 1), 24) * 1024 * 1024;
  const category = (env.GOOGLE_DRIVE_DEFAULT_CATEGORY || 'Other').trim().slice(0, 60) || 'Other';
  const includeSubfolders = env.GOOGLE_DRIVE_INCLUDE_SUBFOLDERS === 'true';
  const folders: string[] = [...rootFolders];

  let filesHandled = 0;
  for (let index = 0; index < folders.length && filesHandled < MAX_FILES_PER_SCAN && summary.foldersScanned < MAX_FOLDERS_PER_SCAN; index++) {
    const folderId = folders[index];
    summary.foldersScanned += 1;
    const { files, error } = await listFolderFiles(folderId, token, fetchImpl);
    await db.insert(driveCursors).values({ folderId, lastScanAt: utcNow(), updatedAt: utcNow() })
      .onConflictDoUpdate({ target: driveCursors.folderId, set: { lastScanAt: utcNow(), updatedAt: utcNow() } }).catch(() => undefined);
    if (error) {
      summary.errors += 1;
      console.error('Google Drive folder scan failed', { code: error });
      if (error === 'drive_permission_denied' || error === 'drive_unavailable' || error === 'drive_rate_limited') break;
      continue;
    }
    if (includeSubfolders && folders.length < MAX_FOLDERS_PER_SCAN) {
      const subfolders = await listSubfolders(folderId, token, fetchImpl);
      for (const child of subfolders) if (!folders.includes(child) && folders.length < MAX_FOLDERS_PER_SCAN) folders.push(child);
    }

    for (const file of files) {
      if (filesHandled >= MAX_FILES_PER_SCAN) break;
      filesHandled += 1;
      summary.filesSeen += 1;
      await handleDriveFile(env, db, token, fetchImpl, file, folderId, { maxBytes, category }, summary);
    }
  }
  return summary;
}

async function recordDriveSkip(
  db: ReturnType<typeof getDatabase>, file: DriveListedFile, folderId: string, revision: string,
  status: DriveFileStatus, errorCode: string | null, documentId: string | null,
): Promise<void> {
  const now = utcNow();
  await db.insert(driveFiles).values({
    driveFileId: file.id!, folderId, name: file.name || 'drive-document', mimeType: file.mimeType || 'application/octet-stream',
    revision, sizeBytes: Number.isFinite(Number(file.size)) ? Number(file.size) : null, documentId,
    status, lastErrorCode: errorCode, updatedAt: now,
  }).onConflictDoUpdate({
    target: driveFiles.driveFileId,
    set: { folderId, name: file.name || 'drive-document', mimeType: file.mimeType || 'application/octet-stream', revision, documentId, status, lastErrorCode: errorCode, updatedAt: now },
  });
  await recordEvent(db, { eventType: 'drive_file_skipped', message: `Google Drive file was not imported (${errorCode || status}).`, details: { driveFileId: file.id, folderId, revision, status, errorCode } }).catch(() => undefined);
}

async function handleDriveFile(
  env: EngineBindings, db: ReturnType<typeof getDatabase>, token: string, fetchImpl: typeof fetch,
  file: DriveListedFile, folderId: string, options: { maxBytes: number; category: string }, summary: DriveSyncSummary,
): Promise<void> {
  if (!file.id || !/^[A-Za-z0-9_-]+$/.test(file.id)) { summary.skipped += 1; return; }
  const driveFileId = file.id;
  const revision = String(file.version || file.modifiedTime || file.md5Checksum || '').slice(0, 120);
  if (!revision) { await recordDriveSkip(db, file, folderId, 'unknown', 'error', 'drive_revision_missing', null); summary.errors += 1; return; }
  const target = supportedTypes[file.mimeType || ''];

  const [existing] = await db.select().from(driveFiles).where(eq(driveFiles.driveFileId, driveFileId)).limit(1);
  if (existing) {
    if (existing.revision === revision) { summary.skipped += 1; return; }
    if (existing.status === 'error' && existing.updatedAt && Date.now() - existing.updatedAt.getTime() < ERROR_RETRY_MS) { summary.skipped += 1; return; }
    // A new revision of a file already in the engine: wait until the previous document
    // is finished (published or rejected) so a re-upload cannot race an active review.
    if (existing.documentId) {
      const [prior] = await db.select({ id: documents.id, status: documents.status }).from(documents).where(eq(documents.id, existing.documentId)).limit(1);
      if (prior && !['sent_to_counsel', 'counsel_approved', 'rejected'].includes(prior.status)) {
        if (existing.pendingRevision !== revision) {
          await db.update(driveFiles).set({ pendingRevision: revision, updatedAt: utcNow() }).where(eq(driveFiles.driveFileId, driveFileId));
          await recordEvent(db, { documentId: prior.id, eventType: 'drive_revision_pending', message: 'The Drive file changed while this document is still in review; the new revision will be imported after the current document finishes.', details: { driveFileId, revision } }).catch(() => undefined);
        }
        summary.skipped += 1;
        return;
      }
    }
  }

  if (!target) {
    await recordDriveSkip(db, file, folderId, revision, 'skipped_unsupported', 'drive_type_unsupported', existing?.documentId ?? null);
    summary.skipped += 1;
    return;
  }
  const declaredSize = Number(file.size);
  if (!target.export && Number.isFinite(declaredSize) && declaredSize > options.maxBytes) {
    await recordDriveSkip(db, file, folderId, revision, 'skipped_too_large', 'drive_file_too_large', existing?.documentId ?? null);
    summary.skipped += 1;
    return;
  }

  const downloaded = await downloadFile(file, target, token, options.maxBytes, fetchImpl);
  if ('error' in downloaded) {
    const status: DriveFileStatus = downloaded.error === 'drive_file_too_large' ? 'skipped_too_large' : 'error';
    await recordDriveSkip(db, file, folderId, revision, status, downloaded.error, existing?.documentId ?? null);
    if (status === 'error') summary.errors += 1; else summary.skipped += 1;
    return;
  }

  const fileName = safeName(file.name, target.extension);
  let inspected;
  try {
    inspected = await inspectFileBytes(downloaded.bytes, fileName);
  } catch {
    await recordDriveSkip(db, file, folderId, revision, 'skipped_unsupported', 'drive_file_signature_mismatch', existing?.documentId ?? null);
    summary.skipped += 1;
    return;
  }

  const [duplicate] = await db.select({ id: documents.id }).from(documents).where(eq(documents.sha256, inspected.sha256)).limit(1);
  if (duplicate) {
    await db.insert(driveFiles).values({
      driveFileId, folderId, name: file.name || fileName, mimeType: target.mimeType, revision,
      sizeBytes: downloaded.bytes.length, documentId: duplicate.id, status: 'skipped_duplicate', pendingRevision: null,
      lastErrorCode: 'duplicate_document', lastImportedAt: utcNow(), updatedAt: utcNow(),
    }).onConflictDoUpdate({
      target: driveFiles.driveFileId,
      set: { revision, documentId: duplicate.id, status: 'skipped_duplicate', pendingRevision: null, lastErrorCode: 'duplicate_document', updatedAt: utcNow(), lastImportedAt: utcNow() },
    });
    await recordEvent(db, { documentId: duplicate.id, eventType: 'drive_duplicate_skipped', message: 'A Drive file matched an existing document by SHA-256 and was not imported again.', details: { driveFileId, folderId, revision } }).catch(() => undefined);
    summary.skipped += 1;
    return;
  }

  const id = crypto.randomUUID();
  const storageKey = `sources/${id}/original`;
  const now = utcNow();
  const sourceReference = `https://drive.google.com/file/d/${driveFileId}/view`;
  try {
    await env.DOCUMENTS.put(storageKey, downloaded.bytes, { httpMetadata: { contentType: inspected.mimeType, cacheControl: 'private, no-store' }, customMetadata: { documentId: id, sha256: inspected.sha256, driveFileId } });
    await db.insert(documents).values({
      id, title: titleFromName(fileName), fileName, mimeType: inspected.mimeType, sizeBytes: downloaded.bytes.length, sha256: inspected.sha256,
      storageKey, category: options.category, source: 'google_drive', sourceReference, sourceRevision: revision,
      status: 'queued', progress: 5, createdBy: null, createdAt: now, updatedAt: now,
      metadata: { drive_file_id: driveFileId, drive_folder_id: folderId, drive_original_name: file.name || fileName, drive_revision: revision },
    });
    await db.insert(driveFiles).values({
      driveFileId, folderId, name: file.name || fileName, mimeType: target.mimeType, revision,
      sizeBytes: downloaded.bytes.length, documentId: id, status: 'imported', pendingRevision: null, lastErrorCode: null, lastImportedAt: now, updatedAt: now,
    }).onConflictDoUpdate({
      target: driveFiles.driveFileId,
      set: { folderId, name: file.name || fileName, mimeType: target.mimeType, revision, sizeBytes: downloaded.bytes.length, documentId: id, status: 'imported', pendingRevision: null, lastErrorCode: null, lastImportedAt: now, updatedAt: now },
    });
  } catch {
    await env.DOCUMENTS.delete(storageKey).catch(() => undefined);
    await recordDriveSkip(db, file, folderId, revision, 'error', 'drive_import_failed', existing?.documentId ?? null);
    summary.errors += 1;
    return;
  }

  await recordEvent(db, { documentId: id, eventType: 'drive_document_imported', message: 'Google Drive file imported into the private intake queue for batched extraction.', details: { driveFileId, folderId, revision, sizeBytes: downloaded.bytes.length } }).catch(() => undefined);
  await env.DOCUMENT_QUEUE.send({ documentId: id, attempt: 0, requestedAt: new Date().toISOString() } satisfies ProcessingMessage);
  void notifyEngineAdmins(env, 'upload_received', { title: titleFromName(fileName), documentId: id, status: 'queued', source: 'Google Drive', detail: `Category: ${options.category}` });
  summary.imported += 1;
  summary.documentsQueued.push(id);
}
