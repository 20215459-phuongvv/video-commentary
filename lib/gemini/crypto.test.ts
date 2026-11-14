import { describe, it, expect, beforeEach } from 'vitest';
import { encryptKey, decryptKey } from './crypto';

beforeEach(() => {
  process.env.MODE = 'test';
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.SESSION_SECRET = 's';
  process.env.KEY_ENCRYPTION_SECRET = 'a-test-secret';
});

describe('gemini key crypto', () => {
  it('encrypt/decrypt round trips and ciphertext differs per call', () => {
    const a = encryptKey('AIza-secret-key');
    const b = encryptKey('AIza-secret-key');
    expect(a).not.toBe(b);
    expect(a).not.toContain('AIza');
    expect(decryptKey(a)).toBe('AIza-secret-key');
    expect(decryptKey(b)).toBe('AIza-secret-key');
  });

  it('rejects tampered ciphertext and wrong secret', () => {
    const c = encryptKey('k1');
    const buf = Buffer.from(c.slice(3), 'base64');
    buf[buf.length - 1] ^= 1;
    expect(() => decryptKey('v1:' + buf.toString('base64'))).toThrow();
    process.env.KEY_ENCRYPTION_SECRET = 'another-secret';
    expect(() => decryptKey(c)).toThrow();
  });

  it('rejects unknown version prefix', () => {
    expect(() => decryptKey('v9:abcd')).toThrow(/version/);
  });
});
