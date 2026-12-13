import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { Context } from 'hono';
import type { WorkerContext } from '../env';
import { ApiError } from '../utils/errors';

const COOKIE = 'fc_engine_session';
const SESSION_HOURS = 12;
export type EngineUser = { id: string; email: string; displayName: string; role: 'engine_admin' | 'editor'; active: boolean };

// Stateless HMAC-signed session cookie, following the New-engine- admin session
// design: login never writes to the database, so authentication cannot fail on
// a storage round trip. Claims carry the identity; the signature is verified
// with crypto.subtle.verify (constant time) on every request.
type SessionClaims = { sub: string; email: string; name: string; role: 'engine_admin' | 'editor'; exp: number };

type Ctx = Context<WorkerContext>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const result = new ArrayBuffer(bytes.length);
  new Uint8Array(result).set(bytes);
  return result;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(text: string): Uint8Array {
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized + '='.repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', toArrayBuffer(encoder.encode(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function sessionSecret(c: Ctx): string {
  const secret = c.env.ADMIN_SESSION_SECRET?.trim();
  if (!secret) throw new ApiError(503, 'admin_auth_not_configured', 'Admin sign-in secrets are not configured. Set the ADMIN_PASSWORD and ADMIN_SESSION_SECRET Worker secrets.');
  return secret;
}

export async function createSession(c: Ctx, user: EngineUser): Promise<void> {
  const secret = sessionSecret(c);
  const exp = Math.floor(Date.now() / 1000) + SESSION_HOURS * 60 * 60;
  const payload = toBase64Url(encoder.encode(JSON.stringify({ sub: user.id, email: user.email, name: user.displayName, role: user.role, exp } satisfies SessionClaims)));
  const signature = toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(payload))));
  setCookie(c, COOKIE, `${payload}.${signature}`, {
    httpOnly: true,
    secure: c.env.APP_ENV !== 'development',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_HOURS * 60 * 60,
  });
}

export async function currentUser(c: Ctx): Promise<EngineUser | null> {
  const secret = c.env.ADMIN_SESSION_SECRET?.trim();
  const token = getCookie(c, COOKIE);
  if (!token || !secret || token.length > 2048) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return null;
  try {
    const valid = await crypto.subtle.verify('HMAC', await hmacKey(secret), toArrayBuffer(fromBase64Url(signature)), encoder.encode(payload));
    if (!valid) return null;
    const claims = JSON.parse(decoder.decode(fromBase64Url(payload))) as SessionClaims;
    if ((claims.role !== 'engine_admin' && claims.role !== 'editor') || !claims.sub || !Number.isFinite(claims.exp) || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    return { id: claims.sub, email: claims.email, displayName: claims.name, role: claims.role, active: true };
  } catch {
    return null;
  }
}

export async function requireUser(c: Ctx): Promise<EngineUser> {
  const user = await currentUser(c);
  if (!user) throw new ApiError(401, 'authentication_required', 'Sign in to use the document engine.');
  return user;
}

export async function requireEngineAdmin(c: Ctx): Promise<EngineUser> {
  const user = await requireUser(c);
  if (user.role !== 'engine_admin') throw new ApiError(403, 'engine_admin_required', 'Engine administrator permission is required.');
  return user;
}

export async function destroySession(c: Ctx) {
  deleteCookie(c, COOKIE, { path: '/' });
}
