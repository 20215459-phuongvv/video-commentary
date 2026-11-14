import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { getConfig } from '@/lib/config';

// Ciphertext format: "v1:" + base64(iv[12] | authTag[16] | data). AES-256-GCM.
const VERSION = 'v1:';
const SALT = 'video-commentary/api-key-encryption/v1';
let cached: { secret: string; key: Buffer } | null = null;

function deriveKey(): Buffer {
  const secret = getConfig().keyEncryptionSecret;
  if (cached?.secret !== secret) cached = { secret, key: scryptSync(secret, SALT, 32) };
  return cached.key;
}

export function encryptKey(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', deriveKey(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return VERSION + Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}

export function decryptKey(cipher: string): string {
  if (!cipher.startsWith(VERSION)) throw new Error('Unsupported key ciphertext version');
  const buf = Buffer.from(cipher.slice(VERSION.length), 'base64');
  if (buf.length < 28) throw new Error('Malformed key ciphertext');
  const d = createDecipheriv('aes-256-gcm', deriveKey(), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8');
}
