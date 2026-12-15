// Shared test fixtures: a tiny multi-page PDF generator, a synthetic source bucket
// and the shipped engine migrations applied to an in-memory PGlite database.
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../apps/api/src/db/schema';

/** Builds a minimal valid PDF with Helvetica text lines, one entry per page. */
export function makePdf(pages: string[][]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const objects: Array<string | null> = [];
  const add = (body: string | null) => { objects.push(body); return objects.length; };
  const catalogId = add(null);
  const pagesId = add(null);
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds: number[] = [];
  for (const lines of pages) {
    const ops = ['BT', '/F1 12 Tf', '72 720 Td', '14 TL'];
    lines.forEach((line, index) => {
      const escaped = line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
      ops.push(index === 0 ? `(${escaped}) Tj` : `T* (${escaped}) Tj`);
    });
    ops.push('ET');
    const stream = ops.join('\n');
    const contentId = add(`<< /Length ${encoder.encode(stream).length} >>\nstream\n${stream}\nendstream`);
    const pageId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(encoder.encode(out).length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = encoder.encode(out).length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index++) out += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return encoder.encode(out);
}

export function makeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  return {
    objects,
    async put(key: string, value: ArrayBuffer | ArrayBufferView | Blob | string, options?: { httpMetadata?: { contentType?: string } }) {
      let bytes: Uint8Array;
      if (typeof value === 'string') bytes = new TextEncoder().encode(value);
      else if (value instanceof Blob) bytes = new Uint8Array(await value.arrayBuffer());
      else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
      else bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
      objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType || 'application/octet-stream' });
    },
    async get(key: string) {
      const entry = objects.get(key);
      if (!entry) return null;
      const owned = new Uint8Array(entry.bytes);
      return { body: new Response(owned).body, arrayBuffer: async () => owned.buffer, httpMetadata: { contentType: entry.contentType } };
    },
    async delete(key: string) { objects.delete(key); },
  };
}

export async function makeEngineDatabase() {
  const pg = new PGlite();
  for (const file of ['0001_engine.sql', '0002_document_intelligence.sql']) {
    let migration = await readFile(new URL(`../../apps/api/migrations/${file}`, import.meta.url), 'utf8');
    migration = migration.replace(/^CREATE EXTENSION IF NOT EXISTS pgcrypto;\s*$/m, '');
    await pg.exec(migration);
  }
  return { pg, db: drizzle(pg, { schema }) };
}

export function cookieFrom(response: Response) {
  const value = response.headers.get('set-cookie');
  if (!value) throw new Error('Expected an engine session cookie.');
  return value.split(';')[0];
}
