import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import { encryptKey } from './crypto';
import { AuthError, RateLimitError, TransientError, type GeminiTransport } from './client';
import { GeminiPool, NoKeyAvailableError } from './pool';

type Call = { fn: 'generate' | 'upload'; apiKey: string };

function fake(behave: (call: Call, n: number) => void = () => {}) {
  const calls: Call[] = [];
  const uploads: string[] = [];
  const t: GeminiTransport = {
    async generate(apiKey) {
      const c: Call = { fn: 'generate', apiKey };
      calls.push(c);
      behave(c, calls.length);
      return { text: `ok:${apiKey}`, usage: { inputTokens: 10, outputTokens: 5 } };
    },
    async uploadFile(apiKey, path) {
      const c: Call = { fn: 'upload', apiKey };
      calls.push(c);
      behave(c, calls.length);
      uploads.push(`${apiKey}:${path}`);
      return { fileUri: `files/${apiKey}`, mimeType: 'video/mp4' };
    },
  };
  return { t, calls, uploads };
}

const addKey = async (label: string, plain: string) =>
  (await query<{ id: number }>('INSERT INTO api_keys (label, key_ciphertext) VALUES ($1, $2) RETURNING id', [label, encryptKey(plain)]))[0].id;
const req = { model: 'gemini-x', parts: [{ text: 'hi' }] };
const ctx = { userId: 1, projectId: undefined };
const noSleep = async () => {};
const row = async (id: number) =>
  (await query<{ status: string; last_error: string | null; cooldown_until: Date | null }>('SELECT status, last_error, cooldown_until FROM api_keys WHERE id=$1', [id]))[0];

beforeAll(() => createTestDb());
afterAll(() => closeDb());
beforeEach(async () => {
  await resetDb();
  process.env.MODE = 'test';
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.SESSION_SECRET = 's';
  process.env.KEY_ENCRYPTION_SECRET = 'pool-test-secret';
  await query("INSERT INTO users (email, name, role) VALUES ('a@x.com', 'A', 'admin'), ('b@x.com', 'B', 'user')");
});

describe('GeminiPool', () => {
  it('rotates across keys', async () => {
    await addKey('a', 'KA');
    await addKey('b', 'KB');
    await addKey('c', 'KC');
    const { t } = fake();
    const pool = new GeminiPool({ transport: t, sleep: noSleep });
    const used = [];
    for (let i = 0; i < 6; i++) used.push((await pool.generate(req, ctx)).text);
    expect(used.slice(0, 3).sort()).toEqual(['ok:KA', 'ok:KB', 'ok:KC']);
    expect(used.slice(3)).toEqual(used.slice(0, 3)); // least recently used first
  });

  it('429 puts key in cooldown and retries on next key', async () => {
    const a = await addKey('a', 'KA');
    await addKey('b', 'KB');
    const { t, calls } = fake((c) => {
      if (c.apiKey === 'KA') throw new RateLimitError('quota');
    });
    const pool = new GeminiPool({ transport: t, sleep: noSleep, cooldownMs: 60_000 });
    const r = await pool.generate(req, ctx);
    expect(r.text).toBe('ok:KB');
    expect(calls.map((c) => c.apiKey)).toEqual(['KA', 'KB']);
    const ra = await row(a);
    expect(ra.status).toBe('active');
    const secs = (new Date(ra.cooldown_until!).getTime() - Date.now()) / 1000;
    expect(secs).toBeGreaterThan(50);
    expect(secs).toBeLessThanOrEqual(61);
    // still cooling: not picked again
    await pool.generate(req, ctx);
    expect(calls.filter((c) => c.apiKey === 'KA')).toHaveLength(1);
  });

  it('401 disables the key', async () => {
    const a = await addKey('a', 'KA');
    await addKey('b', 'KB');
    const { t } = fake((c) => {
      if (c.apiKey === 'KA') throw new AuthError('API key not valid');
    });
    const pool = new GeminiPool({ transport: t, sleep: noSleep });
    expect((await pool.generate(req, ctx)).text).toBe('ok:KB');
    const ra = await row(a);
    expect(ra.status).toBe('disabled');
    expect(ra.last_error).toContain('API key not valid');
  });

  it('all keys disabled throws NoKeyAvailableError with counts', async () => {
    await addKey('a', 'KA');
    await addKey('b', 'KB');
    await addKey('c', 'KC');
    await query("UPDATE api_keys SET status='disabled' WHERE label IN ('a','b')");
    await query("UPDATE api_keys SET cooldown_until = now() + interval '1 minute' WHERE label='c'");
    const pool = new GeminiPool({ transport: fake().t, sleep: noSleep });
    const err = await pool.generate(req, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(NoKeyAvailableError);
    expect(err.message).toMatch(/2 disabled/);
    expect(err.message).toMatch(/1 cooling down/);
    expect(err.message).toMatch(/3 total/);
    expect(err).toMatchObject({ total: 3, disabled: 2, coolingDown: 1 });
  });

  it('throws NoKeyAvailableError when there are no keys at all', async () => {
    const pool = new GeminiPool({ transport: fake().t, sleep: noSleep });
    await expect(pool.generate(req, ctx)).rejects.toThrow(/0 total/);
  });

  it('records usage_logs with input and output tokens per key and user', async () => {
    const a = await addKey('a', 'KA');
    await query("INSERT INTO projects (owner_id, name) VALUES (2, 'p')").catch(() => {});
    const pool = new GeminiPool({ transport: fake().t, sleep: noSleep });
    const r = await pool.generate({ ...req, model: 'gemini-x' }, { userId: 2 });
    expect(r).toMatchObject({ text: 'ok:KA', inputTokens: 10, outputTokens: 5, apiKeyId: a });
    const rows = await query('SELECT api_key_id, user_id, model, input_tokens, output_tokens FROM usage_logs');
    expect(rows).toEqual([{ api_key_id: a, user_id: 2, model: 'gemini-x', input_tokens: 10, output_tokens: 5 }]);
  });

  it('a failed usage insert does not lose the response', async () => {
    await addKey('a', 'KA');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = new GeminiPool({ transport: fake().t, sleep: noSleep });
    const r = await pool.generate(req, { userId: 999 }); // FK violation
    expect(r.text).toBe('ok:KA');
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    expect(await query('SELECT 1 FROM usage_logs')).toHaveLength(0);
  });

  it('cooldown expiry makes the key usable again', async () => {
    const a = await addKey('a', 'KA');
    let now = Date.now();
    let limited = true;
    const { t } = fake((c) => {
      if (limited && c.apiKey === 'KA') throw new RateLimitError('q');
    });
    const pool = new GeminiPool({ transport: t, sleep: noSleep, cooldownMs: 60_000, now: () => now });
    await expect(pool.generate(req, ctx)).rejects.toBeInstanceOf(NoKeyAvailableError);
    limited = false;
    await expect(pool.generate(req, ctx)).rejects.toBeInstanceOf(NoKeyAvailableError);
    now += 61_000;
    await query("UPDATE api_keys SET cooldown_until = now() - interval '1 second' WHERE id=$1", [a]);
    expect((await pool.generate(req, ctx)).text).toBe('ok:KA');
  });

  describe('transient errors', () => {
    it('retries up to 2 times on the same key with backoff, then succeeds', async () => {
      await addKey('a', 'KA');
      await addKey('b', 'KB');
      const sleep = vi.fn(async () => {});
      const { t, calls } = fake((_c, n) => {
        if (n <= 2) throw new TransientError('503');
      });
      const pool = new GeminiPool({ transport: t, sleep });
      expect((await pool.generate(req, ctx)).text).toBe('ok:KA');
      expect(calls.map((c) => c.apiKey)).toEqual(['KA', 'KA', 'KA']);
      expect(sleep).toHaveBeenCalledTimes(2);
    });

    it('a transport timeout is retried like any transient error and the key stays active', async () => {
      const id = await addKey('a', 'KA');
      const { t, calls } = fake((_c, n) => {
        if (n === 1) throw new TransientError('Gemini request timed out');
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      expect((await pool.generate(req, ctx)).text).toBe('ok:KA');
      expect(calls).toHaveLength(2);
      expect((await row(id)).status).toBe('active');
    });

    it('moves to the next key after 3 failed tries and total attempts stay bounded', async () => {
      await addKey('a', 'KA');
      await addKey('b', 'KB');
      const { t, calls } = fake(() => {
        throw new TransientError('503');
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      await expect(pool.generate(req, ctx)).rejects.toBeInstanceOf(TransientError);
      expect(calls.length).toBeLessThanOrEqual(2 + 2); // keys + 2
      expect(calls.some((c) => c.apiKey === 'KB')).toBe(true);
    });
  });

  describe('file API', () => {
    it('uploadVideo returns key id; later calls prefer that key', async () => {
      await addKey('a', 'KA');
      const b = await addKey('b', 'KB');
      const { t, calls } = fake();
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      const first = await pool.generate(req, ctx); // uses KA, so KB is least recently used
      expect(first.text).toBe('ok:KA');
      const up = await pool.uploadVideo('/tmp/v.mp4', ctx);
      expect(up).toEqual({ fileUri: 'files/KB', mimeType: 'video/mp4', apiKeyId: b });
      calls.length = 0;
      await pool.generate({ model: 'm', parts: [{ localPath: '/tmp/v.mp4', fileUri: up.fileUri, mimeType: up.mimeType, fileKeyId: b }] }, ctx);
      await pool.generate({ model: 'm', parts: [{ localPath: '/tmp/v.mp4', fileUri: up.fileUri, mimeType: up.mimeType, fileKeyId: b }] }, ctx);
      expect(calls.map((c) => `${c.fn}:${c.apiKey}`)).toEqual(['generate:KB', 'generate:KB']);
    });

    it('re-uploads to another key when the owning key fails', async () => {
      const a = await addKey('a', 'KA');
      const b = await addKey('b', 'KB');
      const { t, calls, uploads } = fake((c) => {
        if (c.apiKey === 'KA' && c.fn === 'generate') throw new AuthError('revoked');
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      const r = await pool.generate(
        { model: 'm', parts: [{ localPath: '/tmp/v.mp4', fileUri: 'files/KA', mimeType: 'video/mp4', fileKeyId: a }] },
        ctx,
      );
      expect(r.apiKeyId).toBe(b);
      expect(uploads).toEqual(['KB:/tmp/v.mp4']);
      expect(calls.map((c) => `${c.fn}:${c.apiKey}`)).toEqual(['generate:KA', 'upload:KB', 'generate:KB']);
    });

    it('uploads on a different key when the file has no key yet', async () => {
      await addKey('a', 'KA');
      const { t, uploads } = fake();
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      await pool.generate({ model: 'm', parts: [{ localPath: '/tmp/x.mp4' }] }, ctx);
      expect(uploads).toEqual(['KA:/tmp/x.mp4']);
    });

    const stale = (a: number) => ({
      model: 'm',
      parts: [{ localPath: '/tmp/v.mp4', fileUri: 'files/old', mimeType: 'video/mp4', fileKeyId: a }],
    });

    it('403 on a request with a file keeps the key active, re-uploads and succeeds, logging usage', async () => {
      const a = await addKey('a', 'KA');
      let rejected = false;
      const { t, uploads } = fake((c) => {
        if (c.fn === 'generate' && !rejected) {
          rejected = true;
          throw new AuthError('PERMISSION_DENIED file', 403);
        }
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      const r = await pool.generate(stale(a), ctx);
      expect(r.text).toBe('ok:KA');
      expect((await row(a)).status).toBe('active');
      expect(uploads).toEqual(['KA:/tmp/v.mp4']);
      expect(r.file).toEqual({ localPath: '/tmp/v.mp4', fileUri: 'files/KA', mimeType: 'video/mp4', apiKeyId: a });
      expect(await query('SELECT api_key_id FROM usage_logs')).toEqual([{ api_key_id: a }]);
    });

    it('403 persisting after a fresh upload does not disable the key', async () => {
      const a = await addKey('a', 'KA');
      const { t } = fake((c) => {
        if (c.fn === 'generate') throw new AuthError('denied', 403);
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      await expect(pool.generate(stale(a), ctx)).rejects.toBeInstanceOf(AuthError);
      expect((await row(a)).status).toBe('active');
    });

    it('403 without file parts still disables the key; 401 with file parts disables too', async () => {
      const a = await addKey('a', 'KA');
      const b = await addKey('b', 'KB');
      const { t } = fake((c) => {
        if (c.apiKey === 'KA' && c.fn === 'generate') throw new AuthError('forbidden', 403);
        if (c.apiKey === 'KB' && c.fn === 'generate') throw new AuthError('bad key', 401);
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      await expect(pool.generate(req, ctx)).rejects.toBeInstanceOf(NoKeyAvailableError);
      expect((await row(a)).status).toBe('disabled');
      expect((await row(b)).status).toBe('disabled');
    });

    it('a re-upload is cached: a second call with the same stale caller info uploads nothing', async () => {
      const a = await addKey('a', 'KA');
      let rejected = false;
      const { t, uploads, calls } = fake((c) => {
        if (c.fn === 'generate' && !rejected) {
          rejected = true;
          throw new AuthError('expired', 403);
        }
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      await pool.generate(stale(a), ctx);
      expect(uploads).toHaveLength(1);
      const before = calls.length;
      const r2 = await pool.generate(stale(a), ctx);
      expect(uploads).toHaveLength(1);
      expect(calls.length - before).toBe(1);
      expect(r2.file?.fileUri).toBe('files/KA');
    });

    it('cache follows the file to another key after the owner is disabled', async () => {
      const a = await addKey('a', 'KA');
      const b = await addKey('b', 'KB');
      const { t, uploads } = fake((c) => {
        if (c.apiKey === 'KA' && c.fn === 'generate') throw new AuthError('revoked', 401);
      });
      const pool = new GeminiPool({ transport: t, sleep: noSleep });
      const r1 = await pool.generate(stale(a), ctx);
      expect(r1.file).toMatchObject({ apiKeyId: b });
      await pool.generate(stale(a), ctx);
      expect(uploads).toEqual(['KB:/tmp/v.mp4']);
    });
  });
});
