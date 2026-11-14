import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { seedAdmin } from '@/db/seed';
import { getCurrentUser, requireAdmin, requireUser } from './provider';
import { handleCallback, startLogin } from './google-provider';
import { SESSION_COOKIE, STATE_COOKIE, signSession } from './session';
import { HttpError } from '@/lib/http';

const URL_ = 'http://localhost/api/x';
const withCookie = (cookie?: string) => new Request(URL_, cookie ? { headers: { cookie } } : undefined);
const sessionReq = async (email: string) => withCookie(`${SESSION_COOKIE}=${await signSession(email)}`);

function setEnv(mode: 'test' | 'production') {
  process.env.MODE = mode;
  process.env.SESSION_SECRET = 'test-secret-0123456789-0123456789-abcdef';
  process.env.KEY_ENCRYPTION_SECRET = 'k'.repeat(32);
  process.env.DATABASE_URL = 'postgres://unused';
  process.env.GOOGLE_CLIENT_ID = 'id';
  process.env.GOOGLE_CLIENT_SECRET = 'secret';
}

beforeAll(() => createTestDb());
afterAll(() => closeDb());
beforeEach(async () => {
  await resetDb();
  setEnv('test');
});

describe('auth', () => {
  it('test mode returns fixed admin without cookie', async () => {
    const u = await getCurrentUser(withCookie());
    expect(u).toMatchObject({ email: 'test-admin@local', role: 'admin' });
    expect(typeof u!.id).toBe('number');
    const rows = await query('SELECT id FROM users WHERE email = $1', ['test-admin@local']);
    expect(rows).toHaveLength(1);
  });

  it('production returns null without cookie', async () => {
    setEnv('production');
    expect(await getCurrentUser(withCookie())).toBeNull();
    expect(await getCurrentUser(withCookie(`${SESSION_COOKIE}=garbage`))).toBeNull();
    await expect(requireUser(withCookie())).rejects.toMatchObject({ status: 401 });
  });

  it('production rejects email not in allowed_emails with 403', async () => {
    setEnv('production');
    const err = await requireUser(await sessionReq('stranger@x.com')).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err.status).toBe(403);
  });

  it('session of an email later removed from allowed_emails is rejected on next request', async () => {
    setEnv('production');
    await query("INSERT INTO allowed_emails (email, role) VALUES ('a@x.com', 'user')");
    const req = await sessionReq('a@x.com');
    expect(await requireUser(req)).toMatchObject({ email: 'a@x.com', role: 'user' });
    await query("DELETE FROM allowed_emails WHERE email = 'a@x.com'");
    await expect(requireUser(req)).rejects.toMatchObject({ status: 403 });
  });

  it('requireAdmin rejects role user', async () => {
    setEnv('production');
    await query("INSERT INTO allowed_emails (email, role) VALUES ('u@x.com', 'user'), ('ad@x.com', 'admin')");
    await expect(requireAdmin(await sessionReq('u@x.com'))).rejects.toMatchObject({ status: 403 });
    expect(await requireAdmin(await sessionReq('ad@x.com'))).toMatchObject({ role: 'admin' });
  });

  it('seed inserts deadlinerunnerr@gmail.com as admin and is idempotent', async () => {
    await seedAdmin();
    await seedAdmin();
    const rows = await query("SELECT email, role FROM allowed_emails WHERE email = 'deadlinerunnerr@gmail.com'");
    expect(rows).toEqual([{ email: 'deadlinerunnerr@gmail.com', role: 'admin' }]);
  });
});

describe('google callback', () => {
  const fake = async () => ({ email: 'Ok@X.com', name: 'Ok User' });
  const cb = (qs: string, cookie?: string) =>
    handleCallback(new Request(`http://localhost/api/auth/callback?${qs}`, cookie ? { headers: { cookie } } : undefined), fake);

  beforeEach(() => setEnv('production'));

  it('rejects missing or mismatched state', async () => {
    expect((await cb('code=c&state=s')).headers.get('location')).toContain('/login?error=invalid_state');
    expect((await cb('code=c&state=s', `${STATE_COOKIE}=other`)).headers.get('location')).toContain('invalid_state');
  });

  it('rejects emails not allowed, no session cookie set', async () => {
    const res = await cb('code=c&state=s', `${STATE_COOKIE}=s`);
    expect(res.headers.get('location')).toContain('error=not_allowed');
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${SESSION_COOKIE}=`) && !c.includes('Max-Age=0'))).toBe(false);
  });

  it('sets httpOnly session cookie for allowed email and upserts the user', async () => {
    await query("INSERT INTO allowed_emails (email, role) VALUES ('ok@x.com', 'user')");
    const res = await cb('code=c&state=s', `${STATE_COOKIE}=s`);
    expect(new URL(res.headers.get('location')!).pathname).toBe('/');
    const set = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(set).toMatch(/Secure/);
    expect(await query("SELECT name FROM users WHERE email = 'ok@x.com'")).toEqual([{ name: 'Ok User' }]);
  });

  describe('APP_URL', () => {
    afterEach(() => {
      delete process.env.APP_URL;
    });
    const cbAt = (host: string) =>
      handleCallback(
        new Request(`http://${host}/api/auth/callback?code=c&state=s`, { headers: { cookie: `${STATE_COOKIE}=s` } }),
        async (_c, redirectUri) => {
          seen = redirectUri;
          return { email: 'ok@x.com', name: 'Ok' };
        },
      );
    let seen = '';

    it('unset: redirect_uri and post-login redirect follow the request URL', async () => {
      await query("INSERT INTO allowed_emails (email, role) VALUES ('ok@x.com', 'user')");
      const res = await cbAt('localhost:3000');
      expect(seen).toBe('http://localhost:3000/api/auth/callback');
      expect(res.headers.get('location')).toBe('http://localhost:3000/');
      const login = startLogin(new Request('http://localhost:3000/api/auth/google'));
      expect(new URL(login.headers.get('location')!).searchParams.get('redirect_uri')).toBe('http://localhost:3000/api/auth/callback');
    });

    it('set: a spoofed Host does not change redirect_uri or the post-login redirect', async () => {
      process.env.APP_URL = 'https://app.example.com';
      await query("INSERT INTO allowed_emails (email, role) VALUES ('ok@x.com', 'user')");
      const res = await cbAt('evil.test');
      expect(seen).toBe('https://app.example.com/api/auth/callback');
      expect(res.headers.get('location')).toBe('https://app.example.com/');
      const login = startLogin(new Request('http://evil.test/api/auth/google'));
      expect(new URL(login.headers.get('location')!).searchParams.get('redirect_uri')).toBe('https://app.example.com/api/auth/callback');
      const denied = await handleCallback(new Request('http://evil.test/api/auth/callback?code=c'));
      expect(denied.headers.get('location')).toBe('https://app.example.com/login?error=invalid_state');
    });
  });
});
