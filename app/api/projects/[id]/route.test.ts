import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { GET } from './route';
import { SESSION_COOKIE, signSession } from '@/lib/auth/session';

beforeAll(async () => {
  await createTestDb();
});
afterAll(async () => {
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
  process.env.MODE = 'test';
  process.env.SESSION_SECRET = 'test-secret-0123456789-0123456789-abcdef';
  process.env.KEY_ENCRYPTION_SECRET = 'k'.repeat(32);
  process.env.DATABASE_URL = 'postgres://unused';
});

async function seed() {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'Test Admin');
  const [p] = await query<{ id: number }>(
    "INSERT INTO projects (owner_id, title, mode, duration_sec, status, source_path, proxy_path) VALUES ($1,'Tiêu đề','raw',12.5,'ready_for_edit','/secret/source.mp4','/secret/proxy.mp4') RETURNING id",
    [u.id],
  );
  return Number(p.id);
}
const get = (pid: number | string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://x/api/projects/${pid}`, { headers }), { params: { id: String(pid) } });

describe('project detail API', () => {
  it('returns the project shape without filesystem paths', async () => {
    const pid = await seed();
    const res = await get(pid);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ id: pid, title: 'Tiêu đề', mode: 'raw', status: 'ready_for_edit', durationSec: 12.5, hasSource: expect.any(Boolean), hasProxy: expect.any(Boolean), hasNumbered: false });
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('404 for an unknown or malformed id', async () => {
    expect((await get(999999)).status).toBe(404);
    expect((await get('abc')).status).toBe(404);
  });

  it('403 for a non-owner non-admin', async () => {
    const pid = await seed();
    process.env.MODE = 'production';
    process.env.GOOGLE_CLIENT_ID = 'id';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    expect((await get(pid, { cookie })).status).toBe(403);
  });
});
