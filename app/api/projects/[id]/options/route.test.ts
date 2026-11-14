import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { SESSION_COOKIE, signSession } from '@/lib/auth/session';
import { GET } from './route';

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

async function seed() {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'U');
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, proxy_path) VALUES ($1,'t','raw','/tmp/p.mp4') RETURNING id", [u.id]);
  const id = Number(p.id);
  const [s1] = await query<{ id: number }>("INSERT INTO segments (project_id, idx, start_sec, end_sec, description, stale, comments_stale) VALUES ($1,2,5,9.5,NULL,true,true) RETURNING id", [id]);
  const [s0] = await query<{ id: number }>("INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,1,0,5,'mô tả') RETURNING id", [id]);
  await query(
    `INSERT INTO comment_options (segment_id, option_no, reasoning, selected, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt, edited, problems)
     VALUES ($1,2,'r2',true,'av','ae','ap','tv','te','tp',true,'{too_long_es}'), ($1,1,'r1',false,'a1','b1','c1','t1','u1','v1',false,'{too_few_options}')`,
    [s0.id],
  );
  return { id, s0: Number(s0.id), s1: Number(s1.id) };
}
const get = (id: number | string, headers: Record<string, string> = {}) => GET(new Request(`http://x/api/projects/${id}/options`, { headers }), { params: { id: String(id) } });

describe('GET /api/projects/:id/options', () => {
  it('returns every segment in idx order with its options in option order', async () => {
    const { id, s0, s1 } = await seed();
    const res = await get(id);
    expect(res.status).toBe(200);
    const body = await res.json();
    const [o1, o2] = body.segments[0].options;
    expect(body).toEqual({
      segments: [
        {
          segmentId: s0, idx: 1, startSec: 0, endSec: 5, description: 'mô tả', stale: false, commentsStale: false,
          options: [
            { id: o1.id, optionNo: 1, reasoning: 'r1', selected: false, edited: false, anchors: { vi: 'a1', es: 'b1', pt: 'c1' }, texts: { vi: 't1', es: 'u1', pt: 'v1' }, problems: ['too_few_options'] },
            { id: o2.id, optionNo: 2, reasoning: 'r2', selected: true, edited: true, anchors: { vi: 'av', es: 'ae', pt: 'ap' }, texts: { vi: 'tv', es: 'te', pt: 'tp' }, problems: ['too_long_es'] },
          ],
        },
        { segmentId: s1, idx: 2, startSec: 5, endSec: 9.5, description: '', stale: true, commentsStale: true, options: [] },
      ],
    });
    expect(typeof o1.id).toBe('number');
  });
  it('404 for an unknown project, 403 for a non-owner', async () => {
    const { id } = await seed();
    expect((await get(99999)).status).toBe(404);
    Object.assign(process.env, { MODE: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    expect((await get(id, { cookie })).status).toBe(403);
  });
});
