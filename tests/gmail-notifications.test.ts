// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { EngineBindings } from '../apps/api/src/env';
import { resetGmailTokenCacheForTests, sendGmailNotice } from '../apps/api/src/integrations/gmail';
import { notifyEngineAdmins } from '../apps/api/src/integrations/notifications';

const env: EngineBindings = {
  GMAIL_OAUTH_CLIENT_ID: 'synthetic-client', GMAIL_OAUTH_CLIENT_SECRET: 'synthetic-secret',
  GMAIL_OAUTH_REFRESH_TOKEN: 'synthetic-refresh', GMAIL_SENDER: 'engine@example.test',
  GMAIL_NOTIFY_TO: 'admin@example.test', ENGINE_PUBLIC_URL: 'https://engine.example.test',
} as EngineBindings;

describe('Gmail status notifications', () => {
  it('sends a status-only notification through Gmail HTTPS API', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'synthetic-access-token', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ id: 'message-id' }, { status: 200 }));
    const ok = await sendGmailNotice(env, { to: 'admin@example.test', subject: 'Synthetic notice', text: 'Status only; no document content.' }, fetcher as typeof fetch);
    expect(ok).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[0][0])).toContain('oauth2.googleapis.com/token');
    const [url, init] = fetcher.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toContain('gmail.googleapis.com/gmail/v1/users/me/messages/send');
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer synthetic-access-token');
  });

  it('accepts the GOOGLE_OAUTH_* aliases documented in .env.example', async () => {
    resetGmailTokenCacheForTests();
    const aliasEnv = {
      GOOGLE_OAUTH_CLIENT_ID: 'alias-client', GOOGLE_OAUTH_CLIENT_SECRET: 'alias-secret',
      GOOGLE_OAUTH_REFRESH_TOKEN: 'alias-refresh', GMAIL_SENDER: 'engine@example.test', GMAIL_NOTIFY_TO: 'admin@example.test',
    } as EngineBindings;
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'alias-access-token', expires_in: 3600 }))
      .mockResolvedValueOnce(Response.json({ id: 'message-id' }, { status: 200 }));
    const ok = await sendGmailNotice(aliasEnv, { to: 'admin@example.test', subject: 'Alias notice', text: 'Status only.' }, fetcher as unknown as typeof fetch);
    expect(ok).toBe(true);
    const [tokenUrl, tokenInit] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(tokenUrl).toContain('oauth2.googleapis.com/token');
    expect(String(tokenInit.body)).toContain('client_id=alias-client');
  });

  it('refuses header injection and returns false when mail config is absent', async () => {
    const fetcher = vi.fn();
    expect(await sendGmailNotice(env, { to: 'admin@example.test\r\nBcc: victim@example.test', subject: 'x', text: 'test' }, fetcher as typeof fetch)).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await notifyEngineAdmins({} as EngineBindings, 'upload_received', { title: 'x', documentId: 'id', status: 'uploaded' })).toBe(false);
  });
});
