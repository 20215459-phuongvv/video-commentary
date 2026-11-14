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

async function seed(o: { segs?: boolean; proxy?: boolean } = {}) {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'U');
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, proxy_path) VALUES ($1,'t','raw',$2) RETURNING id", [u.id, o.proxy === false ? null : '/tmp/p.mp4']);
  const id = Number(p.id);
  if (o.segs !== false) await query('INSERT INTO segments (project_id, idx, start_sec, end_sec) VALUES ($1,1,0,5)', [id]);
  return id;
}
const post = (id: number | string, body?: unknown) =>
  POST(new Request(`http://x/api/projects/${id}/describe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: { id: String(id) } });

describe('POST /api/projects/:id/describe', () => {
  it('enqueues a describe job with options and logs', async () => {
    const id = await seed();
    const res = await post(id, { onlySegmentIdx: 1, overwriteEdited: true });
    expect(res.status).toBe(200);
    const { jobId } = await res.json();
    const [j] = await query<any>('SELECT type, status, payload FROM jobs WHERE id=$1', [jobId]);
    expect(j).toMatchObject({ type: 'describe', status: 'queued', payload: { onlySegmentIdx: 1, overwriteEdited: true } });
    expect(await query("SELECT 1 FROM activity_logs WHERE action='project.describe_requested'")).toHaveLength(1);
  });
  it('accepts an empty body', async () => {
    expect((await post(await seed())).status).toBe(200);
  });
  it('400 for an invalid body, 404 for unknown project', async () => {
    const id = await seed();
    expect((await post(id, { onlySegmentIdx: 0 })).status).toBe(400);
    expect((await post(99999)).status).toBe(404);
  });
  it('409 for no segments, no proxy, and an active describe job', async () => {
    expect((await post(await seed({ segs: false }))).status).toBe(409);
    expect((await post(await seed({ proxy: false }))).status).toBe(409);
    const id = await seed();
    expect((await post(id)).status).toBe(200);
    expect((await post(id)).status).toBe(409);
    await query("UPDATE jobs SET status='running' WHERE project_id=$1", [id]);
    expect((await post(id)).status).toBe(409);
    await query("UPDATE jobs SET status='done' WHERE project_id=$1", [id]);
    expect((await post(id)).status).toBe(200);
  });
  it('maps a lost enqueue race to 409', async () => {
    const id = await seed();
    const { enqueue } = await import('@/lib/jobs/queue');
    await enqueue('describe', id, {}); // simulates a job that slipped in after the pre-check
    const res = await post(id);
    expect(res.status).toBe(409);
  });
});
