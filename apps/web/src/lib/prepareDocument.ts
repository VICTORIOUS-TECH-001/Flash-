export type PreparedPage = { pageNumber: number; rawText: string; imageBase64?: string; imageMimeType?: string };
const PAGE_LIMIT = 200;
const IMAGE_MAX_BASE64 = 1_200_000;

function base64Payload(dataUrl: string) { return dataUrl.slice(dataUrl.indexOf(',') + 1); }

function textFromPdfItems(items: Array<{ str?: string; hasEOL?: boolean }>) {
  return items.map((item) => `${item.str || ''}${item.hasEOL ? '\n' : item.str ? ' ' : ''}`).join('').replace(/[ \t]+\n/g, '\n').trim();
}

async function canvasImage(canvas: HTMLCanvasElement, maxBase64 = IMAGE_MAX_BASE64): Promise<string> {
  let scale = 1;
  for (let attempt = 0; attempt < 4; attempt++) {
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(canvas.width * scale));
    output.height = Math.max(1, Math.round(canvas.height * scale));
    const context = output.getContext('2d', { alpha: false });
    if (!context) throw new Error('This browser could not prepare a private page preview.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, output.width, output.height);
    context.drawImage(canvas, 0, 0, output.width, output.height);
    const data = output.toDataURL('image/jpeg', 0.66 - attempt * 0.08);
    output.width = 0;
    output.height = 0;
    const encoded = base64Payload(data);
    if (encoded.length <= maxBase64) return encoded;
    scale *= 0.78;
  }
  throw new Error('A rendered page is too large to send safely. Reduce the page count or upload a clearer, compressed source.');
}

export async function* preparePages(file: File): AsyncGenerator<PreparedPage, number, void> {
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension === 'pdf') {
    const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const buffer = new Uint8Array(await file.arrayBuffer());
    const task = pdfjs.getDocument({ data: buffer, isEvalSupported: false, useSystemFonts: false, disableFontFace: true });
    const pdf = await task.promise;
    if (pdf.numPages < 1 || pdf.numPages > PAGE_LIMIT) {
      await task.destroy();
      throw new Error(`The document must have between 1 and ${PAGE_LIMIT} pages.`);
    }
    try {
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        const rawText = textFromPdfItems(content.items as Array<{ str?: string; hasEOL?: boolean }>);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(1.25, 1200 / Math.max(baseViewport.width, baseViewport.height));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) throw new Error('This browser could not render a source page.');
        await page.render({ canvasContext: context, viewport }).promise;
        const imageBase64 = await canvasImage(canvas);
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
        yield { pageNumber, rawText, imageBase64, imageMimeType: 'image/jpeg' };
      }
      return pdf.numPages;
    } finally { await task.destroy().catch(() => {}); }
  }

  if (extension === 'docx') {
    const mammoth = await import('mammoth/mammoth.browser');
    const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    if (result.value.length > 2_000_000) throw new Error('The extracted Word document exceeds the 2,000,000-character limit.');
    yield { pageNumber: 1, rawText: result.value.trim() };
    return 1;
  }

  if (extension === 'txt') {
    const text = await file.text();
    if (text.length > 2_000_000) throw new Error('The text file exceeds the 2,000,000-character limit.');
    yield { pageNumber: 1, rawText: text };
    return 1;
  }

  if (['png', 'jpg', 'jpeg', 'webp'].includes(extension || '')) {
    const bitmap = await createImageBitmap(file);
    if (bitmap.width > 10_000 || bitmap.height > 10_000) { bitmap.close(); throw new Error('Image dimensions exceed the 10,000-pixel limit.'); }
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) { bitmap.close(); throw new Error('This browser could not prepare the image preview.'); }
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const imageBase64 = await canvasImage(canvas);
    canvas.width = 0; canvas.height = 0; bitmap.close();
    yield { pageNumber: 1, rawText: '', imageBase64, imageMimeType: 'image/jpeg' };
    return 1;
  }
  throw new Error('Choose a PDF, DOCX, TXT, JPG, PNG or WEBP document.');
}
