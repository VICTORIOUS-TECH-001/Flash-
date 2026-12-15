import { bytesToBase64 } from '../utils/base64';

export type ServiceAccount = { clientEmail: string; privateKeyPem: string; tokenUri: string };

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function toBase64UrlText(text: string): string {
  return toBase64Url(new TextEncoder().encode(text));
}

/**
 * Parses a Google service-account key supplied as JSON (optionally base64-encoded, which
 * is convenient for secret stores that struggle with multi-line values). Returns null
 * for missing or malformed input so callers can degrade to "not configured" without
 * logging any part of the key.
 */
export function parseServiceAccount(raw?: string): ServiceAccount | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let text = trimmed;
  if (!text.startsWith('{')) {
    try {
      const decoded = atob(text);
      if (decoded.trim().startsWith('{')) text = decoded.trim();
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(text) as { client_email?: unknown; private_key?: unknown; token_uri?: unknown };
    if (typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string') return null;
    if (!/^[^\s@]+@[^\s@]+$/.test(parsed.client_email) || !parsed.private_key.includes('PRIVATE KEY')) return null;
    const tokenUri = typeof parsed.token_uri === 'string' && parsed.token_uri.startsWith('https://') ? parsed.token_uri : 'https://oauth2.googleapis.com/token';
    return { clientEmail: parsed.client_email, privateKeyPem: parsed.private_key, tokenUri };
  } catch {
    return null;
  }
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const base64 = pem.replace(/-----BEGIN [A-Z ]+-----/g, '').replace(/-----END [A-Z ]+-----/g, '').replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

export async function signServiceAccountJwt(account: ServiceAccount, scope: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const header = toBase64UrlText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = toBase64UrlText(JSON.stringify({
    iss: account.clientEmail,
    scope,
    aud: account.tokenUri,
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  }));
  const signingInput = `${header}.${claims}`;
  const key = await crypto.subtle.importKey('pkcs8', pemToPkcs8(account.privateKeyPem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput)));
  return `${signingInput}.${toBase64Url(signature)}`;
}

type CachedToken = { value: string; expiresAt: number; cacheKey: string };
let cachedToken: CachedToken | null = null;

export function resetServiceAccountTokenCacheForTests(): void {
  cachedToken = null;
}

/** Exchanges a signed JWT assertion for a short-lived Google OAuth access token. */
export async function getServiceAccountAccessToken(account: ServiceAccount, scope: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const cacheKey = `${account.clientEmail}:${scope}`;
  if (cachedToken && cachedToken.cacheKey === cacheKey && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  let assertion: string;
  try {
    assertion = await signServiceAccountJwt(account, scope);
  } catch {
    return null;
  }
  const response = await fetchImpl(account.tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!response) return null;
  const body = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number };
  if (!response.ok || !body.access_token) return null;
  cachedToken = { value: body.access_token, cacheKey, expiresAt: Date.now() + (body.expires_in || 3600) * 1000 };
  return body.access_token;
}
