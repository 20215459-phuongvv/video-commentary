import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { SESSION_COOKIE, signSession } from '@/lib/auth/session';
import { POST } from './route';

const race = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/jobs/queue', async (orig) => {
  const real = await orig<typeof import('@/lib/jobs/queue')>();
  return {
    ...real,
    enqueue: async (...a: Parameters<typeof real.enqueue>) => {
      if (race.on) throw new real.JobAlreadyActiveError('comment');
      return real.enqueue(...a);
    },
  };
});

beforeAll(async () => {
  await createTestDb();
});
afterAll(async () => {
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
  race.on = false;
  Object.assign(process.env, { MODE: 'test', SESSION_SECRET: 'test-secret-0123456789-0123456789-abcdef', KEY_ENCRYPTION_SECRET: 'k'.repeat(32), DATABASE_URL: 'postgres://unused' });
});

async function seed(o: { segs?: boolean; proxy?: boolean; described?: boolean; status?: string } = {}) {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'U');
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, proxy_path, status) VALUES ($1,'t','raw',$2,$3) RETURNING id", [
    u.id, o.proxy === false ? null : '/tmp/p.mp4', o.status ?? 'described',
  ]);
  const id = Number(p.id);
  if (o.segs !== false) {
    await query('INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,1,0,5,$2),($1,2,5,9,NULL)', [id, o.described === false ? ' ' : 'mô tả']);
  }
  return id;
}
const post = (id: number | string, body?: unknown, headers: Record<string, string> = {}) =>
  POST(new Request(`http://x/api/projects/${id}/comment`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: { id: String(id) } });
const code = async (res: Response) => ((await res.json()) as { code?: string }).code;

describe('POST /api/projects/:id/comment', () => {
  it('enqueues a comment job with options and logs', async () => {
    const id = await seed();
    const res = await post(id, { onlySegmentIdx: 1, force: true });
    expect(res.status).toBe(200);
    const { jobId } = await res.json();
    const [j] = await query<any>('SELECT type, status, payload FROM jobs WHERE id=$1', [jobId]);
    expect(j).toMatchObject({ type: 'comment', status: 'queued', payload: { onlySegmentIdx: 1, force: true } });
    expect(await query("SELECT 1 FROM activity_logs WHERE action='project.comment_requested'")).toHaveLength(1);
  });
  it('accepts an empty body', async () => {
    expect((await post(await seed())).status).toBe(200);
  });
  it('400 for an invalid body, 404 for an unknown project or segment', async () => {
    const id = await seed();
    expect((await post(id, { onlySegmentIdx: 0 })).status).toBe(400);
    expect((await post(id, { force: 'yes' })).status).toBe(400);
    expect((await post(99999)).status).toBe(404);
    expect((await post(id, { onlySegmentIdx: 7 })).status).toBe(404);
  });
  it('403 for a non-owner non-admin', async () => {
    const id = await seed();
    Object.assign(process.env, { MODE: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    expect((await post(id, undefined, { cookie })).status).toBe(403);
    expect(await query('SELECT 1 FROM jobs')).toHaveLength(0);
  });
  it('409 with stable codes: no segments, no proxy, describing, no descriptions', async () => {
    let res = await post(await seed({ segs: false }));
    expect([res.status, await code(res)]).toEqual([409, 'NO_SEGMENTS']);
    res = await post(await seed({ proxy: false }));
    expect([res.status, await code(res)]).toEqual([409, 'NO_PROXY']);
    res = await post(await seed({ status: 'describing' }));
    expect([res.status, await code(res)]).toEqual([409, 'DESCRIBING']);
    res = await post(await seed({ described: false }));
    expect([res.status, await code(res)]).toEqual([409, 'NO_DESCRIPTIONS']);
  });
  it('409 JOB_ACTIVE for a queued or running comment job; ok again once done', async () => {
    const id = await seed();
    expect((await post(id)).status).toBe(200);
    const res = await post(id);
    expect([res.status, await code(res)]).toEqual([409, 'JOB_ACTIVE']);
    await query("UPDATE jobs SET status='running' WHERE project_id=$1", [id]);
    expect((await post(id)).status).toBe(409);
    await query("UPDATE jobs SET status='done' WHERE project_id=$1", [id]);
    expect((await post(id)).status).toBe(200);
  });
  it('maps a lost enqueue race to 409 JOB_ACTIVE', async () => {
    const id = await seed();
    race.on = true; // a job slipped in after the pre-check: enqueue hits the unique index
    const res = await post(id);
    expect([res.status, await code(res)]).toEqual([409, 'JOB_ACTIVE']);
  });
});
