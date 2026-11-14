import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import { SESSION_COOKIE, signSession } from '@/lib/auth/session';
import { GET as listKeys, POST as addKey } from '@/app/api/admin/keys/route';
import { PATCH, DELETE } from '@/app/api/admin/keys/[id]/route';
import { GET as usage } from '@/app/api/admin/usage/route';
import { decryptKey } from './crypto';

const SECRET = 'AIzaSyVERYSECRETKEY1234';
let adminCookie: string;
let userCookie: string;

const hdr = (cookie: string) => ({ cookie });
const post = (body: unknown, cookie = adminCookie) =>
  addKey(
    new Request('http://x/api/admin/keys', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { ...hdr(cookie), 'content-type': 'application/json' },
    }),
  );
const patch = (id: string, body: unknown) =>
  PATCH(new Request('http://x', { method: 'PATCH', body: JSON.stringify(body), headers: { ...hdr(adminCookie), 'content-type': 'application/json' } }), {
    params: { id },
  });
const del = (id: string) =>
  DELETE(new Request('http://x', { method: 'DELETE', headers: hdr(adminCookie) }), { params: { id } });
const list = (cookie = adminCookie) => listKeys(new Request('http://x/api/admin/keys', { headers: hdr(cookie) }));
const getUsage = (qs = '', cookie = adminCookie) =>
  usage(new Request(`http://x/api/admin/usage?${qs}`, { headers: hdr(cookie) }));
const actions = () =>
  query<{ action: string; target: string; detail: unknown }>('SELECT action, target, detail FROM activity_logs ORDER BY id');

beforeAll(async () => {
  await createTestDb();
});
afterAll(() => closeDb());
beforeEach(async () => {
  await resetDb();
  process.env.MODE = 'production';
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.SESSION_SECRET = 'test-secret-0123456789-0123456789-abcdef';
  process.env.KEY_ENCRYPTION_SECRET = 'k'.repeat(40);
  process.env.GOOGLE_CLIENT_ID = 'id';
  process.env.GOOGLE_CLIENT_SECRET = 's';
  await query("INSERT INTO users (email, name, role) VALUES ('a@x.com','A','admin'), ('u@x.com','U','user')");
  await query("INSERT INTO allowed_emails (email, role) VALUES ('a@x.com','admin'), ('u@x.com','user')");
  adminCookie = `${SESSION_COOKIE}=${await signSession('a@x.com')}`;
  userCookie = `${SESSION_COOKIE}=${await signSession('u@x.com')}`;
});

describe('admin keys api', () => {
  it('list endpoint never returns plaintext key (only label, status, last4)', async () => {
    const res = await post({ label: 'main', key: SECRET });
    expect(res.status).toBe(201);
    const body = await (await list()).text();
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain('key_ciphertext');
    const { keys } = JSON.parse(body);
    expect(keys).toEqual([
      { id: 1, label: 'main', status: 'active', last4: '1234', last_error: null, cooldown_until: null },
    ]);
    const [stored] = await query<{ key_ciphertext: string }>('SELECT key_ciphertext FROM api_keys');
    expect(stored.key_ciphertext).not.toContain(SECRET);
    expect(decryptKey(stored.key_ciphertext)).toBe(SECRET);
  });

  it('rejects empty input and duplicate keys, without leaking secrets in the activity log', async () => {
    expect((await post({ label: '', key: 'x' })).status).toBe(400);
    expect((await post({ label: 'a', key: '  ' })).status).toBe(400);
    expect((await post({ label: 'a', key: SECRET })).status).toBe(201);
    const dup = await post({ label: 'b', key: SECRET });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ code: 'KEY_EXISTS' });
    expect(JSON.stringify(await actions())).not.toContain(SECRET);
    expect(await actions()).toEqual([{ action: 'admin.key_add', target: '1', detail: { label: 'a' } }]);
  });

  it('requires admin', async () => {
    expect((await post({ label: 'a', key: 'k' }, userCookie)).status).toBe(403);
    expect((await list(userCookie)).status).toBe(403);
    expect((await getUsage('', userCookie)).status).toBe(403);
  });

  it('PATCH disables/enables (clearing error and cooldown) and DELETE removes; each is logged', async () => {
    await post({ label: 'a', key: SECRET });
    expect((await patch('1', { status: 'disabled' })).status).toBe(200);
    await query("UPDATE api_keys SET last_error='boom', cooldown_until=now() WHERE id=1");
    expect((await patch('1', { status: 'active' })).status).toBe(200);
    const [r] = await query('SELECT status, last_error, cooldown_until FROM api_keys');
    expect(r).toEqual({ status: 'active', last_error: null, cooldown_until: null });
    expect((await patch('1', { status: 'exhausted' })).status).toBe(400);
    expect((await patch('abc', { status: 'active' })).status).toBe(400);
    expect((await patch('99', { status: 'active' })).status).toBe(404);
    expect((await del('1')).status).toBe(200);
    expect((await del('1')).status).toBe(404);
    expect((await actions()).map((a) => a.action)).toEqual([
      'admin.key_add',
      'admin.key_disable',
      'admin.key_enable',
      'admin.key_delete',
    ]);
  });
});

describe('admin usage api', () => {
  beforeEach(async () => {
    await query("INSERT INTO api_keys (label, key_ciphertext) VALUES ('k1','c'), ('k2','c')");
    await query(`INSERT INTO usage_logs (api_key_id, user_id, model, input_tokens, output_tokens, created_at) VALUES
      (1, 1, 'm', 100, 10, '2026-01-01T10:00:00Z'),
      (1, 2, 'm', 50, 5, '2026-01-02T10:00:00Z'),
      (2, 2, 'm', 7, 3, '2026-01-02T12:00:00Z')`);
  });

  it('groups totals by key and by user', async () => {
    const j = await (await getUsage()).json();
    expect(j.total).toEqual({ inputTokens: 157, outputTokens: 18, calls: 3 });
    expect(j.byKey).toEqual([
      { apiKeyId: 1, label: 'k1', inputTokens: 150, outputTokens: 15, calls: 2 },
      { apiKeyId: 2, label: 'k2', inputTokens: 7, outputTokens: 3, calls: 1 },
    ]);
    expect(j.byUser).toEqual([
      { userId: 1, email: 'a@x.com', inputTokens: 100, outputTokens: 10, calls: 1 },
      { userId: 2, email: 'u@x.com', inputTokens: 57, outputTokens: 8, calls: 2 },
    ]);
  });

  it('filters by date (date-only "to" includes the whole day)', async () => {
    const j = await (await getUsage('from=2026-01-02&to=2026-01-02')).json();
    expect(j.total.calls).toBe(2);
    expect(j.total.inputTokens).toBe(57);
  });

  it('returns 400 on invalid params and is injection safe', async () => {
    expect((await getUsage('from=notadate')).status).toBe(400);
    expect((await getUsage("to=2026-01-01';DROP TABLE usage_logs;--")).status).toBe(400);
    expect((await query('SELECT 1 FROM usage_logs')).length).toBe(3);
  });
});
