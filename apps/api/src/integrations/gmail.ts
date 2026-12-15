import { bytesToBase64 } from '../utils/base64';
import type { EngineBindings } from '../env';

let cachedAccessToken: { value: string; expiresAt: number; key: string } | null = null;

/** Gmail OAuth settings. `GMAIL_OAUTH_*` is the documented name; the generic
 * `GOOGLE_OAUTH_*` aliases from `.env.example` are accepted so existing deployments do
 * not silently stop sending mail after the rename. */
export function gmailOAuthSettings(env: EngineBindings) {
  return {
    clientId: env.GMAIL_OAUTH_CLIENT_ID?.trim() || env.GOOGLE_OAUTH_CLIENT_ID?.trim() || '',
    clientSecret: env.GMAIL_OAUTH_CLIENT_SECRET?.trim() || env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() || '',
    refreshToken: env.GMAIL_OAUTH_REFRESH_TOKEN?.trim() || env.GOOGLE_OAUTH_REFRESH_TOKEN?.trim() || '',
  };
}

export function gmailConfigured(env: EngineBindings): boolean {
  const settings = gmailOAuthSettings(env);
  return Boolean(settings.clientId && settings.clientSecret && settings.refreshToken);
}

export function resetGmailTokenCacheForTests(): void {
  cachedAccessToken = null;
}

async function accessToken(env: EngineBindings, fetchImpl: typeof fetch): Promise<string | null> {
  const { clientId, clientSecret, refreshToken } = gmailOAuthSettings(env);
  if (!clientId || !clientSecret || !refreshToken) return null;
  const cacheKey = `${clientId}:${refreshToken.slice(-12)}`;
  if (cachedAccessToken && cachedAccessToken.key === cacheKey && cachedAccessToken.expiresAt > Date.now() + 60_000) return cachedAccessToken.value;
  const response = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
    redirect: 'error', signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response) return null;
  const body = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number };
  if (!response.ok || !body.access_token) return null;
  cachedAccessToken = { value: body.access_token, key: cacheKey, expiresAt: Date.now() + (body.expires_in || 3600) * 1000 };
  return body.access_token;
}

/** Gmail API uses HTTPS; Cloudflare Workers do not connect directly to SMTP. */
export async function sendGmailNotice(env: EngineBindings, input: { to: string; subject: string; text: string }, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const from = env.GMAIL_SENDER?.trim();
  const to = input.to.trim();
  const safeHeader = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
  // Validate the envelope before requesting a token so invalid recipients never cause
  // an OAuth round trip.
  if (!from || /[\r\n]/.test(from) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || /[\r\n]/.test(to) || /[\r\n]/.test(input.subject)) return false;
  const token = await accessToken(env, fetchImpl);
  if (!token) return false;
  const rawMessage = [
    `From: ${safeHeader(from)}`, `To: ${to}`, `Subject: ${safeHeader(input.subject)}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', '', input.text,
  ].join('\r\n');
  const encoded = bytesToBase64(new TextEncoder().encode(rawMessage)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const response = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: encoded }), redirect: 'error', signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  return Boolean(response?.ok);
}
