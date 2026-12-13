import { describe, expect, it, vi } from 'vitest';
import type { EngineBindings } from '../apps/api/src/env';
import { isBlockedProviderHost, verifyPage } from '../apps/api/src/providers/router';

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

describe('provider endpoint SSRF guard', () => {
  it('blocks loopback, private and link-local targets including bracketed IPv6', () => {
    // WHATWG URL keeps brackets around IPv6 hostnames, which is exactly what the
    // previous `hostname === '::1'` check failed to match.
    expect(isBlockedProviderHost('[::1]')).toBe(true);
    expect(isBlockedProviderHost('localhost')).toBe(true);
    expect(isBlockedProviderHost('api.internal')).toBe(true);
    expect(isBlockedProviderHost('127.0.0.1')).toBe(true);
    expect(isBlockedProviderHost('10.1.2.3')).toBe(true);
    expect(isBlockedProviderHost('192.168.0.10')).toBe(true);
    expect(isBlockedProviderHost('172.16.4.5')).toBe(true);
    expect(isBlockedProviderHost('169.254.169.254')).toBe(true);
    expect(isBlockedProviderHost('0.0.0.0')).toBe(true);
    expect(isBlockedProviderHost('[fd00::1]')).toBe(true);
    expect(isBlockedProviderHost('[fe80::1]')).toBe(true);
    expect(isBlockedProviderHost('[::ffff:127.0.0.1]')).toBe(true);
  });

  it('allows ordinary public hostnames', () => {
    expect(isBlockedProviderHost('api.openai.com')).toBe(false);
    expect(isBlockedProviderHost('llm.example.com')).toBe(false);
    expect(isBlockedProviderHost('172.32.0.1')).toBe(false);
    expect(isBlockedProviderHost('')).toBe(true);
  });
});
