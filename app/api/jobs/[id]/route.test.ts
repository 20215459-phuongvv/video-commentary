import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { GET } from './route';

beforeAll(() => createTestDb());
afterAll(() => closeDb());
beforeEach(async () => {
  await resetDb();
  process.env.MODE = 'test';
  process.env.SESSION_SECRET = 'test-secret-0123456789-0123456789-abcdef';
  process.env.KEY_ENCRYPTION_SECRET = 'k'.repeat(32);
  process.env.DATABASE_URL = 'postgres://unused';
});

const call = (id: string) => GET(new Request('http://localhost/api/jobs/' + id), { params: { id } });

async function mkJob(ownerEmail: string) {
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ($1, 'o', 'user') ON CONFLICT (email) DO UPDATE SET name='o' RETURNING id", [ownerEmail]);
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode) VALUES ($1, 't', 'raw') RETURNING id", [u.id]);
  const [j] = await query<{ id: number }>("INSERT INTO jobs (type, project_id, status, progress, error) VALUES ('proxy', $1, 'failed', 30, 'bad') RETURNING id", [p.id]);
  return Number(j.id);
}

describe('GET /api/jobs/:id', () => {
  it('returns exactly status, progress, error (admin)', async () => {
    const id = await mkJob('someone@x');
    const res = await call(String(id));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'failed', progress: 30, error: 'bad' });
  });
  it('404 for unknown id, 400 for malformed', async () => {
    expect((await call('999')).status).toBe(404);
    expect((await call('abc')).status).toBe(400);
  });
  it('403 for a non-owner non-admin; 200 for owner', async () => {
    const id = await mkJob('o2@x');
    process.env.MODE = 'production';
    process.env.GOOGLE_CLIENT_ID = 'id';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
    const { signSession } = await import('@/lib/auth/session');
    const { SESSION_COOKIE } = await import('@/lib/auth/session');
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('o2@x','user','t'), ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const as = async (email: string) =>
      GET(new Request('http://localhost/x', { headers: { cookie: `${SESSION_COOKIE}=${await signSession(email)}` } }), { params: { id: String(id) } });
    expect((await as('other@x')).status).toBe(403);
    expect((await as('o2@x')).status).toBe(200);
  });
});
