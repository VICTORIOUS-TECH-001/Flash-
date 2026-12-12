import { describe, expect, it, vi } from 'vitest';
import type { EngineBindings } from '../apps/api/src/env';
import { verifyPage } from '../apps/api/src/providers/router';

describe('development provider mock', () => {
  it('copies only extracted source text, flags required human comparison, and makes no network call', async () => {
    const fetcher = vi.fn(async () => { throw new Error('network must not be called'); });
    const env = { APP_ENV: 'development', MOCK_PROVIDERS: 'true' } as EngineBindings;
    const result = await verifyPage(env, { pageNumber: 1, rawText: 'FC-SAMPLE-014 stays exactly as extracted.' }, fetcher as unknown as typeof fetch);
    expect(result.provider).toBe('mock');
    expect(result.transcription).toBe('FC-SAMPLE-014 stays exactly as extracted.');
    expect(result.flags.join(' ')).toContain('compare this page against the original');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not invent OCR for an image-only page', async () => {
    const env = { APP_ENV: 'development', MOCK_PROVIDERS: 'true' } as EngineBindings;
    const result = await verifyPage(env, { pageNumber: 4, rawText: '', imageBase64: 'synthetic' });
    expect(result.transcription).toBe('');
    expect(result.flags.join(' ')).toContain('cannot read a scanned page');
  });
});
