import { ApiError } from '../utils/errors';

export const MAX_TEXT_CHARS = 2_000_000;
export const MAX_PAGES = 200;
export const allowedExtensions = new Set(['pdf', 'docx', 'txt', 'png', 'jpg', 'jpeg', 'webp']);

export type CheckedFile = { fileName: string; mimeType: string; extension: string; size: number; bytes: Uint8Array; sha256: string };

export async function validateDocumentFile(file: File, maxBytes: number): Promise<CheckedFile> {
  if (!file || file.size <= 0) throw new ApiError(400, 'empty_file', 'Choose a non-empty document.');
  if (file.size > maxBytes) throw new ApiError(413, 'file_too_large', `This document is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
  const sanitized = file.name.replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim().slice(0, 200) || 'document';
  const extension = sanitized.split('.').pop()?.toLowerCase() || '';
  if (!allowedExtensions.has(extension)) throw new ApiError(415, 'unsupported_file', 'Upload PDF, DOCX, TXT, JPG, PNG or WEBP.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const prefix = bytes.slice(0, 16);
  const starts = (...values: number[]) => values.every((value, index) => prefix[index] === value);
  let mimeType: string;
  if (extension === 'pdf' && starts(0x25, 0x50, 0x44, 0x46, 0x2d)) mimeType = 'application/pdf';
  else if (extension === 'docx' && starts(0x50, 0x4b, 0x03, 0x04)) mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  else if (extension === 'txt' && !prefix.includes(0)) mimeType = 'text/plain';
  else if ((extension === 'jpg' || extension === 'jpeg') && starts(0xff, 0xd8, 0xff)) mimeType = 'image/jpeg';
  else if (extension === 'png' && starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) mimeType = 'image/png';
  else if (extension === 'webp' && String.fromCharCode(...prefix.slice(0, 4)) === 'RIFF' && String.fromCharCode(...prefix.slice(8, 12)) === 'WEBP') mimeType = 'image/webp';
  else throw new ApiError(415, 'file_signature_mismatch', 'The file content does not match its allowed file type.');
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((part) => part.toString(16).padStart(2, '0')).join('');
  return { fileName: sanitized, mimeType, extension, size: bytes.length, bytes, sha256 };
}

export type PageUpload = { pageNumber: number; rawText: string; imageBase64?: string; imageMimeType?: string };
export function validatePageUpload(value: unknown, maxPages: number = MAX_PAGES): PageUpload[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) throw new ApiError(400, 'pages_invalid', 'Send between one and ten pages per upload batch.');
  const pages: PageUpload[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (!item || typeof item !== 'object') throw new ApiError(400, 'page_invalid', 'A page record is invalid.');
    const page = item as Record<string, unknown>;
    const pageNumber = Number(page.pageNumber);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > maxPages || seen.has(pageNumber)) throw new ApiError(400, 'page_number_invalid', `Page numbers must be unique integers from 1 to ${maxPages}.`);
    if (typeof page.rawText !== 'string' || page.rawText.length > 100_000) throw new ApiError(400, 'page_text_invalid', 'Page text must be a string of at most 100,000 characters.');
    if (page.imageBase64 != null && (typeof page.imageBase64 !== 'string' || page.imageBase64.length > 1_300_000)) throw new ApiError(413, 'page_image_too_large', 'Page preview image is larger than 1 MB.');
    const imageMimeType = page.imageMimeType == null ? undefined : String(page.imageMimeType);
    if (imageMimeType && !['image/jpeg', 'image/png', 'image/webp'].includes(imageMimeType)) throw new ApiError(415, 'page_image_invalid', 'Page previews must be JPG, PNG or WEBP.');
    if (page.imageBase64 && !imageMimeType) throw new ApiError(400, 'page_image_mime_missing', 'Page preview image MIME type is required.');
    pages.push({ pageNumber, rawText: page.rawText, ...(typeof page.imageBase64 === 'string' ? { imageBase64: page.imageBase64 } : {}), ...(imageMimeType ? { imageMimeType } : {}) });
    seen.add(pageNumber);
  }
  const totalText = pages.reduce((sum, page) => sum + page.rawText.length, 0);
  if (totalText > MAX_TEXT_CHARS) throw new ApiError(413, 'document_text_too_large', 'The extracted text exceeds the two million character limit.');
  return pages;
}
