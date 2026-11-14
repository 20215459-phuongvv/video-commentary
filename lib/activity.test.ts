import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import { SESSION_COOKIE, STATE_COOKIE, signSession } from '@/lib/auth/session';
import { handleCallback } from '@/lib/auth/google-provider';
import { POST as logout } from '@/app/api/auth/logout/route';
import { logActivity } from './activity';
import { GET } from '@/app/api/admin/logs/route';

function setEnv(mode: 'test' | 'production') {
  process.env.MODE = mode;
  process.env.SESSION_SECRET = 'test-secret-0123456789-0123456789-abcdef';
  process.env.KEY_ENCRYPTION_SECRET = 'k'.repeat(32);
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.GOOGLE_CLIENT_ID = 'id';
  process.env.GOOGLE_CLIENT_SECRET = 'secret';
}

const admin = { id: 1, email: 'a@x.com', name: 'A', role: 'admin' as const };
const get = (qs = '', cookie?: string) =>
  GET(new Request(`http://localhost/api/admin/logs?${qs}`, cookie ? { headers: { cookie } } : undefined));

beforeAll(() => createTestDb());
afterAll(() => closeDb());
beforeEach(async () => {
  await resetDb();
  setEnv('test');
  await query("INSERT INTO users (email, name, role) VALUES ('a@x.com', 'A', 'admin')");
});

describe('logActivity', () => {
  it('logActivity inserts a row', async () => {
    await logActivity(admin, 'key.create', 'k1', { a: 1 });
    const rows = await query('SELECT user_id, action, target, detail FROM activity_logs');
    expect(rows).toEqual([{ user_id: 1, action: 'key.create', target: 'k1', detail: { a: 1 } }]);
  });

  it('logActivity does not throw when the insert fails', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    // user_id 999 violates the users foreign key
    await expect(logActivity({ ...admin, id: 999 }, 'x')).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe('GET /api/admin/logs', () => {
  it('logs endpoint rejects non-admin', async () => {
    setEnv('production');
    await query("INSERT INTO allowed_emails (email, role) VALUES ('u@x.com', 'user')");
    const res = await get('', `${SESSION_COOKIE}=${await signSession('u@x.com')}`);
    expect(res.status).toBe(403);
    expect((await get()).status).toBe(401);
  });

  it('logs endpoint filters by action and date range', async () => {
    await query(
      `INSERT INTO activity_logs (user_id, action, created_at) VALUES
       (1, 'a.one', '2026-01-01T10:00:00Z'), (1, 'a.one', '2026-01-05T10:00:00Z'),
       (1, 'a.two', '2026-01-05T11:00:00Z'), (NULL, 'a.one', '2026-01-09T10:00:00Z')`,
    );
    const r = await (await get('action=a.one&from=2026-01-02&to=2026-01-08')).json();
    expect(r.total).toBe(1);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ action: 'a.one', userId: 1, userEmail: 'a@x.com' });

    const all = await (await get('userId=1')).json();
    expect(all.total).toBe(3);
    expect(all.rows.map((x: { action: string }) => x.action)).toEqual(['a.two', 'a.one', 'a.one']); // newest first

    expect((await get('page=0')).status).toBe(400);
    expect((await get('from=garbage')).status).toBe(400);
  });
});

describe('auth handlers write activity rows', () => {
  const fake = async () => ({ email: 'ok@x.com', name: 'Ok' });
  const cb = (qs: string, cookie?: string) =>
    handleCallback(new Request(`http://localhost/api/auth/callback?${qs}`, cookie ? { headers: { cookie } } : undefined), fake);

  it('logs login, login denied and logout', async () => {
    setEnv('production');
    await cb('code=c&state=s', `${STATE_COOKIE}=s`);
    await query("INSERT INTO allowed_emails (email, role) VALUES ('ok@x.com', 'user')");
    await cb('code=c&state=s', `${STATE_COOKIE}=s`);
    await logout(new Request('http://localhost/api/auth/logout', { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${await signSession('ok@x.com')}` } }));
    const rows = await query<{ action: string; target: string | null; user_id: number | null }>(
      'SELECT action, target, user_id FROM activity_logs ORDER BY id',
    );
    expect(rows.map((r) => r.action)).toEqual(['auth.login_denied', 'auth.login', 'auth.logout']);
    expect(rows[0]).toMatchObject({ target: 'ok@x.com', user_id: null });
    expect(rows[1].user_id).not.toBeNull();
    expect(rows[2].user_id).toBe(rows[1].user_id);
  });
});
