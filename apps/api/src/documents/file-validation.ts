import { ApiError } from '../utils/errors';

export const MAX_TEXT_CHARS = 2_000_000;
export const MAX_PAGES = 200;
export const allowedExtensions = new Set(['pdf', 'docx', 'txt', 'png', 'jpg', 'jpeg', 'webp']);

export type CheckedFile = { fileName: string; mimeType: string; extension: string; size: number; bytes: Uint8Array; sha256: string };

export type InspectedFile = { fileName: string; mimeType: string; extension: string; sha256: string };

export function sanitizeFileName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f/\\]/g, '_').trim().slice(0, 200) || 'document';
}

/** Detects the real document type from its signature bytes. The file name only supplies
 * the allowed extension; content that does not match the extension is rejected. */
export async function inspectFileBytes(bytes: Uint8Array, rawName: string): Promise<InspectedFile> {
  const fileName = sanitizeFileName(rawName);
  const extension = fileName.split('.').pop()?.toLowerCase() || '';
  if (!allowedExtensions.has(extension)) throw new ApiError(415, 'unsupported_file', 'Upload PDF, DOCX, TXT, JPG, PNG or WEBP.');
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
  const digestInput = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', digestInput))].map((part) => part.toString(16).padStart(2, '0')).join('');
  return { fileName, mimeType, extension, sha256 };
}

export async function validateDocumentFile(file: File, maxBytes: number): Promise<CheckedFile> {
  if (!file || file.size <= 0) throw new ApiError(400, 'empty_file', 'Choose a non-empty document.');
  if (file.size > maxBytes) throw new ApiError(413, 'file_too_large', `This document is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const inspected = await inspectFileBytes(bytes, file.name);
  return { ...inspected, size: bytes.length, bytes };
}
