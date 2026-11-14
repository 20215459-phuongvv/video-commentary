import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { PUT } from './route';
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

async function seed(status = 'described') {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'Test Admin');
  const mk = async () => {
    const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, duration_sec, status) VALUES ($1,'t','raw',100,$2) RETURNING id", [u.id, status]);
    const ids: number[] = [];
    for (let i = 0; i < 2; i++) {
      const [s] = await query<{ id: number }>(
        'INSERT INTO segments (project_id, idx, start_sec, end_sec, description, stale) VALUES ($1,$2,$3,$4,$5,true) RETURNING id',
        [Number(p.id), i + 1, i * 50, (i + 1) * 50, 'old'],
      );
      ids.push(Number(s.id));
    }
    return { pid: Number(p.id), ids };
  };
  return { a: await mk(), b: await mk() };
}
const put = (pid: number | string, sid: number | string, body: unknown, headers: Record<string, string> = {}) =>
  PUT(new Request(`http://x/api/projects/${pid}/segments/${sid}/description`, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }), {
    params: { id: String(pid), segmentId: String(sid) },
  });

describe('segment description API', () => {
  it('saves the text, marks it edited and not stale, logs without the text', async () => {
    const { a } = await seed();
    const res = await put(a.pid, a.ids[1], { description: '  Xin chào  ', expect: { startSec: 50, endSec: 100 } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { segment: Record<string, unknown> };
    expect(body.segment).toMatchObject({ id: a.ids[1], idx: 2, description: 'Xin chào', descriptionEdited: true, stale: false });
    const log = await query<{ action: string; target: string; detail: unknown }>("SELECT action, target, detail FROM activity_logs WHERE action = 'segments.edit_description'");
    expect(log).toHaveLength(1);
    expect(log[0].target).toBe(String(a.pid));
    expect(JSON.stringify(log[0].detail)).toBe('{"idx":2}');
    expect(JSON.stringify(log)).not.toContain('Xin');
  });

  it('flags comments_stale only when the text actually changes', async () => {
    const { a } = await seed();
    const cs = async (sid: number) => (await query<{ comments_stale: boolean }>('SELECT comments_stale FROM segments WHERE id = $1', [sid]))[0].comments_stale;
    expect((await put(a.pid, a.ids[0], { description: '  old ' })).status).toBe(200);
    expect(await cs(a.ids[0])).toBe(false);
    expect((await put(a.pid, a.ids[0], { description: 'new text' })).status).toBe(200);
    expect(await cs(a.ids[0])).toBe(true);
    expect(await cs(a.ids[1])).toBe(false);
  });

  it('works without expect and rejects over-long or non-string text', async () => {
    const { a } = await seed();
    expect((await put(a.pid, a.ids[0], { description: 'x' })).status).toBe(200);
    expect((await put(a.pid, a.ids[0], { description: 'x'.repeat(2001) })).status).toBe(400);
    expect((await put(a.pid, a.ids[0], { description: 5 })).status).toBe(400);
  });

  it('404 for a segment of another project or an unknown one', async () => {
    const { a, b } = await seed();
    expect((await put(a.pid, b.ids[0], { description: 'x' })).status).toBe(404);
    expect((await put(a.pid, 999999, { description: 'x' })).status).toBe(404);
    expect((await put(999999, a.ids[0], { description: 'x' })).status).toBe(404);
    expect((await put(a.pid, 'abc', { description: 'x' })).status).toBe(404);
  });

  it('409 when expect does not match, text is unchanged', async () => {
    const { a } = await seed();
    const res = await put(a.pid, a.ids[1], { description: 'new', expect: { startSec: 40, endSec: 100 } });
    expect(res.status).toBe(409);
    const [r] = await query<{ description: string }>('SELECT description FROM segments WHERE id = $1', [a.ids[1]]);
    expect(r.description).toBe('old');
    expect((await put(a.pid, a.ids[1], { description: 'new', expect: { startSec: 50.0004, endSec: 100 } })).status).toBe(200);
  });

  it('409 while the project is describing', async () => {
    const { a } = await seed('describing');
    const res = await put(a.pid, a.ids[0], { description: 'x' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('DESCRIBING');
  });

  it('only the owner or an admin may edit', async () => {
    const { a } = await seed();
    process.env.MODE = 'production';
    process.env.GOOGLE_CLIENT_ID = 'id';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    expect(await put(a.pid, a.ids[0], { description: 'x' }, { cookie }).then((r) => r.status)).toBe(403);
  });
});

describe('description PUT racing a structural op', () => {
  it('never loses the edited text: final text is the edit, or the PUT got a 409', async () => {
    const { PUT: opPut } = await import('../../route');
    for (let i = 0; i < 20; i++) {
      await resetDb();
      const { a } = await seed();
      const text = `edited-${i}`;
      const op = () =>
        opPut(new Request('http://x', { method: 'PUT', body: JSON.stringify({ op: 'setStart', idx: 2, startSec: 40 + (i % 5), expect: { startSec: 50, endSec: 100 } }), headers: { 'content-type': 'application/json' } }), { params: { id: String(a.pid) } });
      const edit = () => put(a.pid, a.ids[0], { description: text });
      const jobs = i % 2 ? [edit(), op()] : [op(), edit()];
      if (i % 3 === 0) await new Promise((r) => setTimeout(r, 0));
      const res = await Promise.all(jobs);
      const editStatus = (i % 2 ? res[0] : res[1]).status;
      const [row] = await query<{ description: string }>('SELECT description FROM segments WHERE id = $1', [a.ids[0]]);
      if (editStatus === 200) expect(row.description).toBe(text);
      else expect(editStatus).toBe(409);
    }
  }, 60000);
});
