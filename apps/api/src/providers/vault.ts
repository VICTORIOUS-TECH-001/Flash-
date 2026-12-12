import { bytesToBase64 } from '../utils/base64';
import { ApiError } from '../utils/errors';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function decodeKey(source: string): Uint8Array {
  const clean = source.trim();
  if (/^[0-9a-f]{64}$/i.test(clean)) return new Uint8Array(clean.match(/.{2}/g)!.map((part) => Number.parseInt(part, 16)));
  const normalized = clean.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(normalized), (char) => char.charCodeAt(0));
  if (bytes.length !== 32) throw new ApiError(503, 'encryption_key_invalid', 'Engine credential encryption is not configured correctly.');
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer { const result = new ArrayBuffer(bytes.length); new Uint8Array(result).set(bytes); return result; }

async function keyFor(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', toArrayBuffer(decodeKey(secret)), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plaintext: string, secret: string): Promise<string> {
  if (!secret) throw new ApiError(503, 'encryption_key_missing', 'Engine credential encryption is not configured.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, await keyFor(secret), toArrayBuffer(encoder.encode(plaintext)));
  return [bytesToBase64(iv), bytesToBase64(new Uint8Array(ciphertext))].join('.');
}

export async function decryptSecret(payload: string, secret: string): Promise<string> {
  if (!secret) throw new ApiError(503, 'encryption_key_missing', 'Engine credential encryption is not configured.');
  const [ivPart, ciphertextPart] = payload.split('.');
  if (!ivPart || !ciphertextPart) throw new ApiError(500, 'encrypted_secret_invalid', 'Stored provider credential cannot be decrypted.');
  try {
    const iv = Uint8Array.from(atob(ivPart), (char) => char.charCodeAt(0));
    const data = Uint8Array.from(atob(ciphertextPart), (char) => char.charCodeAt(0));
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, await keyFor(secret), toArrayBuffer(data));
    return decoder.decode(clear);
  } catch { throw new ApiError(500, 'credential_decryption_failed', 'Stored provider credential cannot be decrypted.'); }
}
