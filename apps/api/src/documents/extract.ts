import { Buffer } from 'node:buffer';
import { ApiError } from '../utils/errors';
import { MAX_PAGES, MAX_TEXT_CHARS } from './file-validation';

export type ExtractedPage = { pageNumber: number; rawText: string };

export type SourceExtractor = {
  /** Total pages in the stored source document. */
  totalPages: number;
  /** Extract only the requested page numbers. Already-extracted pages are never requested. */
  extractPages(pageNumbers: number[]): Promise<ExtractedPage[]>;
  close(): Promise<void>;
};

export type SourceInput = {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  maxPages: number;
};

function clampMaxPages(value: number): number {
  return Math.min(Math.max(Math.trunc(value) || MAX_PAGES, 1), MAX_PAGES);
}

function textFromPdfItems(items: Array<{ str?: string; hasEOL?: boolean }>) {
  return items.map((item) => `${item.str || ''}${item.hasEOL ? '\n' : item.str ? ' ' : ''}`).join('').replace(/[ \t]+\n/g, '\n').trim();
}

async function openPdfExtractor(bytes: Uint8Array, maxPages: number): Promise<SourceExtractor> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
  const scope = globalThis as { pdfjsWorker?: unknown };
  // Cloudflare Workers has no separate worker thread for pdf.js; installing the worker
  // module on globalThis lets pdf.js run its in-thread ("fake worker") message handler.
  if (!scope.pdfjsWorker) scope.pdfjsWorker = worker;
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  let pdf: Awaited<typeof task.promise>;
  try {
    pdf = await task.promise;
  } catch {
    await task.destroy().catch(() => undefined);
    throw new ApiError(422, 'pdf_unreadable', 'The PDF could not be opened for text extraction. Check that the file is not corrupt or password-protected.');
  }
  if (pdf.numPages < 1) {
    await task.destroy().catch(() => undefined);
    throw new ApiError(422, 'document_empty', 'The document has no pages.');
  }
  if (pdf.numPages > maxPages) {
    await task.destroy().catch(() => undefined);
    throw new ApiError(422, 'document_too_many_pages', `The document has ${pdf.numPages} pages; the engine limit is ${maxPages}.`);
  }
  return {
    totalPages: pdf.numPages,
    async extractPages(pageNumbers: number[]): Promise<ExtractedPage[]> {
      const extracted: ExtractedPage[] = [];
      for (const pageNumber of pageNumbers) {
        const page = await pdf.getPage(pageNumber);
        try {
          const content = await page.getTextContent();
          const items = content.items.flatMap((item) => ('str' in item ? [{ str: item.str, hasEOL: item.hasEOL }] : []));
          extracted.push({ pageNumber, rawText: textFromPdfItems(items) });
        } finally {
          page.cleanup();
        }
      }
      return extracted;
    },
    async close() {
      await task.destroy().catch(() => undefined);
    },
  };
}

type MammothLike = { extractRawText(input: { buffer: Buffer; arrayBuffer: ArrayBuffer }): Promise<{ value: string }> };

async function openDocxExtractor(bytes: Uint8Array, maxPages: number): Promise<SourceExtractor> {
  if (maxPages < 1) throw new ApiError(422, 'document_empty', 'The document has no readable page.');
  const module = await import('mammoth') as unknown as { default?: MammothLike } & MammothLike;
  const mammoth = module.default ?? module;
  const buffer = Buffer.from(bytes);
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
  let value: string;
  try {
    value = (await mammoth.extractRawText({ buffer, arrayBuffer })).value;
  } catch {
    throw new ApiError(422, 'docx_unreadable', 'The Word document could not be read for text extraction.');
  }
  const rawText = value.replace(/\r\n/g, '\n').trim();
  if (rawText.length > MAX_TEXT_CHARS) throw new ApiError(413, 'document_text_too_large', 'The extracted Word document exceeds the two million character limit.');
  return {
    totalPages: 1,
    async extractPages(pageNumbers: number[]) {
      return pageNumbers.includes(1) ? [{ pageNumber: 1, rawText }] : [];
    },
    async close() {},
  };
}

async function openTextExtractor(bytes: Uint8Array): Promise<SourceExtractor> {
  const rawText = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (rawText.length > MAX_TEXT_CHARS) throw new ApiError(413, 'document_text_too_large', 'The text file exceeds the two million character limit.');
  return {
    totalPages: 1,
    async extractPages(pageNumbers: number[]) {
      return pageNumbers.includes(1) ? [{ pageNumber: 1, rawText }] : [];
    },
    async close() {},
  };
}

function openImageExtractor(): SourceExtractor {
  return {
    totalPages: 1,
    // Images have no text layer. The original image stays the source page and can be
    // read later by a configured vision provider or transcribed by an administrator.
    async extractPages(pageNumbers: number[]) {
      return pageNumbers.includes(1) ? [{ pageNumber: 1, rawText: '' }] : [];
    },
    async close() {},
  };
}

export async function openSourceExtractor(input: SourceInput): Promise<SourceExtractor> {
  const maxPages = clampMaxPages(input.maxPages);
  if (input.mimeType === 'application/pdf') return openPdfExtractor(input.bytes, maxPages);
  if (input.mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return openDocxExtractor(input.bytes, maxPages);
  if (input.mimeType === 'text/plain') return openTextExtractor(input.bytes);
  if (input.mimeType.startsWith('image/')) return openImageExtractor();
  throw new ApiError(422, 'unsupported_document_type', 'Only PDF, DOCX, TXT, JPG, PNG and WEBP documents can be extracted.');
}
