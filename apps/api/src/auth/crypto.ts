import { bytesToBase64 } from '../utils/base64';

const encoder = new TextEncoder();
const PBKDF2_ROUNDS = 310_000;

function bytesToHex(bytes: Uint8Array): string { return [...bytes].map((part) => part.toString(16).padStart(2, '0')).join(''); }
function hexToBytes(hex: string): Uint8Array { return new Uint8Array(hex.match(/.{1,2}/g)?.map((part) => Number.parseInt(part, 16)) || []); }
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer { const result = new ArrayBuffer(bytes.length); new Uint8Array(result).set(bytes); return result; }

export function randomToken(bytes = 32): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return bytesToBase64(data).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export async function hashToken(token: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(encoder.encode(token)))));
}

export async function derivePassword(password: string, saltHex: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', toArrayBuffer(encoder.encode(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: toArrayBuffer(hexToBytes(saltHex)), iterations: PBKDF2_ROUNDS }, key, 256);
  return bytesToHex(new Uint8Array(bits));
}

export async function hashPassword(password: string): Promise<{ salt: string; hash: string }> {
  const salt = bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  return { salt, hash: await derivePassword(password, salt) };
}

export function safeEqual(left: string, right: string): boolean {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

// Compare two secrets as fixed-length SHA-256 digests so the comparison is
// constant-time and never leaks the configured secret's length.
export async function safeEqualDigest(left: string, right: string): Promise<boolean> {
  return safeEqual(await hashToken(left), await hashToken(right));
}
