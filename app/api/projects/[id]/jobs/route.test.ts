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
  const mk = async () => Number((await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode) VALUES ($1,'t','raw') RETURNING id", [u.id]))[0].id);
  return { a: await mk(), b: await mk() };
}
const job = async (pid: number, type: string, status: string, progress = 0, error: string | null = null) =>
  Number((await query<{ id: number }>('INSERT INTO jobs (type, project_id, status, progress, error) VALUES ($1,$2,$3,$4,$5) RETURNING id', [type, pid, status, progress, error]))[0].id);
const get = (pid: number | string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://x/api/projects/${pid}/jobs`, { headers }), { params: { id: String(pid) } });

describe('project jobs API', () => {
  it('returns the latest job per type for this project only', async () => {
    const { a, b } = await seed();
    await job(a, 'describe', 'failed', 10, 'old');
    const latest = await job(a, 'describe', 'running', 40);
    const cuts = await job(a, 'detect_cuts', 'done', 100);
    await job(b, 'proxy', 'running', 5);
    const res = await get(a);
    expect(res.status).toBe(200);
    const { jobs } = (await res.json()) as { jobs: { id: number; type: string; status: string; progress: number; error: string | null }[] };
    expect(jobs.map((j) => j.type).sort()).toEqual(['describe', 'detect_cuts']);
    expect(jobs.find((j) => j.type === 'describe')).toEqual({ id: latest, type: 'describe', status: 'running', progress: 40, error: null });
    expect(jobs.find((j) => j.type === 'detect_cuts')).toEqual({ id: cuts, type: 'detect_cuts', status: 'done', progress: 100, error: null });
  });

  it('includes only error text for failed jobs', async () => {
    const { a } = await seed();
    await job(a, 'render', 'failed', 3, 'ffmpeg failed');
    const { jobs } = (await (await get(a)).json()) as { jobs: Record<string, unknown>[] };
    expect(Object.keys(jobs[0]).sort()).toEqual(['error', 'id', 'progress', 'status', 'type']);
    expect(jobs[0].error).toBe('ffmpeg failed');
  });

  it('404 unknown project, 403 non-owner', async () => {
    const { a } = await seed();
    expect((await get(999999)).status).toBe(404);
    process.env.MODE = 'production';
    process.env.GOOGLE_CLIENT_ID = 'id';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    expect((await get(a, { cookie })).status).toBe(403);
  });
});
