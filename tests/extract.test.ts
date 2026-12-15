// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { openSourceExtractor } from '../apps/api/src/documents/extract';
import { makePdf } from './helpers/fixtures';

describe('server-side source extraction', () => {
  it('reads PDF page text from the stored bytes in batches, preserving exact strings', async () => {
    const pdf = makePdf([
      ['Page one alpha. Citation: Adebayo v Okonkwo (2024) LPELR-5512(SC)'],
      ['Page two beta.'],
      ['Page three gamma.'],
    ]);
    const source = await openSourceExtractor({ bytes: pdf, mimeType: 'application/pdf', fileName: 'sample.pdf', maxPages: 200 });
    try {
      expect(source.totalPages).toBe(3);
      const [first] = await source.extractPages([1]);
      expect(first.rawText).toContain('Adebayo v Okonkwo (2024) LPELR-5512(SC)');
      const second = await source.extractPages([3]);
      expect(second[0]).toMatchObject({ pageNumber: 3 });
      expect(second[0].rawText).toContain('Page three gamma');
    } finally {
      await source.close();
    }
  });

  it('rejects a PDF that exceeds the configured page limit', async () => {
    const pdf = makePdf([['One'], ['Two'], ['Three']]);
    await expect(openSourceExtractor({ bytes: pdf, mimeType: 'application/pdf', fileName: 'sample.pdf', maxPages: 2 })).rejects.toMatchObject({ code: 'document_too_many_pages' });
  });

  it('rejects a corrupt PDF with a safe error code', async () => {
    const bad = new TextEncoder().encode('%PDF-1.4 not really a pdf');
    await expect(openSourceExtractor({ bytes: bad, mimeType: 'application/pdf', fileName: 'bad.pdf', maxPages: 200 })).rejects.toMatchObject({ code: 'pdf_unreadable' });
  });

  it('extracts UTF-8 text files exactly, including Nigerian diacritics and names', async () => {
    const text = 'Ọ̀rọ̀ àkọ́kọ́\nAdebayo v Okonkwo (2024) LPELR-5512(SC)\n1(a)(i) 10 marks\n';
    const source = await openSourceExtractor({ bytes: new TextEncoder().encode(text), mimeType: 'text/plain', fileName: 'notes.txt', maxPages: 200 });
    try {
      expect(source.totalPages).toBe(1);
      const [page] = await source.extractPages([1]);
      expect(page.rawText).toBe(text);
    } finally {
      await source.close();
    }
  });

  it('treats an image as a single page with no text layer (OCR is a separate step)', async () => {
    const source = await openSourceExtractor({ bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mimeType: 'image/jpeg', fileName: 'scan.jpg', maxPages: 200 });
    try {
      expect(source.totalPages).toBe(1);
      expect((await source.extractPages([1]))[0]).toEqual({ pageNumber: 1, rawText: '' });
    } finally {
      await source.close();
    }
  });
});
