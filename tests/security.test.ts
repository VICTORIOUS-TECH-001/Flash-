import { describe, expect, it } from 'vitest';
import { derivePassword, hashPassword, hashToken, safeEqual } from '../apps/api/src/auth/crypto';
import { decryptSecret, encryptSecret } from '../apps/api/src/providers/vault';

describe('engine secret handling', () => {
  it('hashes passwords with per-password salts and verifies only matching derivations', async () => {
    const first = await hashPassword('long-demo-password-01');
    const second = await hashPassword('long-demo-password-01');
    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).toBe(await derivePassword('long-demo-password-01', first.salt));
    expect(first.hash).not.toBe(await derivePassword('different-password', first.salt));
  });

  it('stores only a deterministic token digest and compares values without early exit', async () => {
    expect(await hashToken('session-secret')).toHaveLength(64);
    expect(safeEqual('constant-time-check', 'constant-time-check')).toBe(true);
    expect(safeEqual('one', 'two')).toBe(false);
  });

  it('encrypts provider credentials with authenticated encryption', async () => {
    const key = 'b'.repeat(64);
    const encrypted = await encryptSecret('engine-owned-test-key', key);
    expect(encrypted).not.toContain('engine-owned-test-key');
    expect(await decryptSecret(encrypted, key)).toBe('engine-owned-test-key');
    await expect(decryptSecret(encrypted, 'c'.repeat(64))).rejects.toThrow();
  });
});
