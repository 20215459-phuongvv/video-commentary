import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { POST } from './route';

beforeAll(async () => {
  await createTestDb();
});
afterAll(async () => {
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, { MODE: 'test', SESSION_SECRET: 'test-secret-0123456789-0123456789-abcdef', KEY_ENCRYPTION_SECRET: 'k'.repeat(32), DATABASE_URL: 'postgres://unused' });
});

async function seed(mode: 'raw' | 'numbered' = 'raw', segs = true, owner = 'test-admin@local') {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser(owner, owner === 'test-admin@local' ? 'admin' : 'user', 'U');
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode) VALUES ($1,'t',$2) RETURNING id", [u.id, mode]);
  const id = Number(p.id);
  if (segs) await query('INSERT INTO segments (project_id, idx, start_sec, end_sec) VALUES ($1,1,0,5)', [id]);
  return id;
}
const post = (id: number | string) => POST(new Request(`http://x/api/projects/${id}/render`, { method: 'POST', headers: { 'content-type': 'application/json' } }), { params: { id: String(id) } });

describe('POST /api/projects/:id/render', () => {
  it('enqueues a burn_in job and logs', async () => {
    const id = await seed();
    const res = await post(id);
    expect(res.status).toBe(200);
    const { jobId } = await res.json();
    const [j] = await query<any>('SELECT type, status, project_id FROM jobs WHERE id=$1', [jobId]);
    expect(j).toMatchObject({ type: 'burn_in', status: 'queued' });
    expect(Number(j.project_id)).toBe(id);
    expect(await query("SELECT 1 FROM activity_logs WHERE action='project.burn_in_requested'")).toHaveLength(1);
  });
  it('404 for unknown or malformed ids', async () => {
    expect((await post(99999)).status).toBe(404);
    expect((await post('abc')).status).toBe(404);
  });
  it('409 for numbered mode, no segments, and an active burn_in job', async () => {
    const notRaw = await post(await seed('numbered'));
    expect(notRaw.status).toBe(409);
    expect(await notRaw.json()).toMatchObject({ code: 'NOT_RAW' });
    expect((await post(await seed('raw', false))).status).toBe(409);
    const id = await seed();
    expect((await post(id)).status).toBe(200);
    expect((await post(id)).status).toBe(409);
    await query("UPDATE jobs SET status='running' WHERE project_id=$1", [id]);
    expect((await post(id)).status).toBe(409);
    await query("UPDATE jobs SET status='done' WHERE project_id=$1", [id]);
    expect((await post(id)).status).toBe(200);
  });
});
