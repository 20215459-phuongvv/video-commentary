import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { SESSION_COOKIE, signSession } from '@/lib/auth/session';
import { PUT } from './route';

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

type Opt = { id: number; optionNo: number; selected: boolean; edited: boolean; texts: Record<string, string>; anchors: Record<string, string>; problems: string[] };

/** Two projects; project a has segments 1 and 2, segment 1 has three valid options (option 2 flagged too_few_options), project b one segment with one option. */
async function seed(status = 'commented') {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'U');
  const mk = async (n: number) => {
    const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, status) VALUES ($1,'t','raw',$2) RETURNING id", [u.id, status]);
    const pid = Number(p.id);
    const [s1] = await query<{ id: number }>("INSERT INTO segments (project_id, idx, start_sec, end_sec, description, comments_stale) VALUES ($1,1,0,5,'d',true) RETURNING id", [pid]);
    const [s2] = await query<{ id: number }>("INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,2,5,9,'d') RETURNING id", [pid]);
    const opts: number[] = [];
    for (let i = 1; i <= n; i++) {
      const [o] = await query<{ id: number }>(
        `INSERT INTO comment_options (segment_id, option_no, reasoning, selected, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt, problems)
         VALUES ($1,$2,'r',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [s1.id, i, i === 1, `neo${i}`, `ancla${i}`, `ancora${i}`, `câu có neo${i} ở đây`, `frase con ancla${i} aquí`, `frase com ancora${i} aqui`, i === 2 ? ['too_few_options'] : []],
      );
      opts.push(Number(o.id));
    }
    const [o2] = await query<{ id: number }>(
      "INSERT INTO comment_options (segment_id, option_no, reasoning, anchor_vi, anchor_es, anchor_pt, text_vi, text_es, text_pt) VALUES ($1,1,'r','x','y','z','x','y','z') RETURNING id",
      [s2.id],
    );
    return { pid, s1: Number(s1.id), s2: Number(s2.id), opts, other: Number(o2.id) };
  };
  return { a: await mk(3), b: await mk(1) };
}
const put = (pid: number | string, oid: number | string, body: unknown, headers: Record<string, string> = {}) =>
  PUT(new Request(`http://x/api/projects/${pid}/options/${oid}`, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }), {
    params: { id: String(pid), optionId: String(oid) },
  });
const selectedOf = async (segId: number) =>
  (await query<{ id: number }>('SELECT id FROM comment_options WHERE segment_id = $1 AND selected ORDER BY id', [segId])).map((r) => Number(r.id));

describe('PUT /api/projects/:id/options/:optionId', () => {
  it('select is exclusive and idempotent, returns the segment options and logs without texts', async () => {
    const { a } = await seed();
    const res = await put(a.pid, a.opts[2], { select: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { segment: { segmentId: number; idx: number; options: Opt[] } };
    expect(body.segment.segmentId).toBe(a.s1);
    expect(body.segment.idx).toBe(1);
    expect(body.segment.options.map((o) => [o.optionNo, o.selected])).toEqual([[1, false], [2, false], [3, true]]);
    expect(await selectedOf(a.s1)).toEqual([a.opts[2]]);
    expect((await put(a.pid, a.opts[2], { select: true })).status).toBe(200);
    expect(await selectedOf(a.s1)).toEqual([a.opts[2]]);
    // Other segment untouched, comments_stale not cleared, option not marked edited.
    const [o] = await query<{ edited: boolean }>('SELECT edited FROM comment_options WHERE id = $1', [a.opts[2]]);
    expect(o.edited).toBe(false);
    const [s] = await query<{ comments_stale: boolean }>('SELECT comments_stale FROM segments WHERE id = $1', [a.s1]);
    expect(s.comments_stale).toBe(true);
    const logs = await query<{ action: string; target: string; detail: unknown }>("SELECT action, target, detail FROM activity_logs WHERE action LIKE 'options.%'");
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({ action: 'options.select', target: String(a.pid) });
    expect(JSON.stringify(logs[0].detail)).toBe('{"idx":1,"optionNo":3}');
  });

  it('edit trims texts, sets edited, recomputes problems and keeps too_few_options; logs without texts', async () => {
    const { a } = await seed();
    const long = Array.from({ length: 18 }, (_, i) => `w${i}`).join(' ');
    const res = await put(a.pid, a.opts[1], { texts: { vi: '  câu mới không có gì  ', es: long + ' ancla2' } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { segment: { options: Opt[] } };
    const o = body.segment.options.find((x) => x.id === a.opts[1])!;
    expect(o.edited).toBe(true);
    expect(o.texts).toEqual({ vi: 'câu mới không có gì', es: long + ' ancla2', pt: 'frase com ancora2 aqui' });
    expect(o.problems.sort()).toEqual(['anchor_missing_vi', 'too_few_options', 'too_long_es'].sort());
    const [row] = await query<{ problems: string[]; text_vi: string }>('SELECT problems, text_vi FROM comment_options WHERE id = $1', [a.opts[1]]);
    expect(row.text_vi).toBe('câu mới không có gì');
    expect([...row.problems].sort()).toEqual(o.problems);
    // Fixing the text clears the problems again.
    const res2 = await put(a.pid, a.opts[1], { texts: { vi: 'đã có neo2 rồi', es: 'con ancla2' } });
    const o2 = ((await res2.json()) as { segment: { options: Opt[] } }).segment.options.find((x) => x.id === a.opts[1])!;
    expect(o2.problems).toEqual(['too_few_options']);
    const logs = await query<{ action: string; detail: unknown }>("SELECT action, detail FROM activity_logs WHERE action = 'options.edit'");
    expect(logs).toHaveLength(2);
    expect(JSON.stringify(logs[0].detail)).toBe('{"idx":1,"optionNo":2}');
    const all = JSON.stringify(await query('SELECT * FROM activity_logs'));
    expect(all).not.toContain('neo2');
    expect(all).not.toContain('ancla2');
  });

  it('anchor edit flags duplicate_anchor on both options and clears it again', async () => {
    const { a } = await seed();
    let res = await put(a.pid, a.opts[0], { anchors: { vi: 'NEO2' }, texts: { vi: 'có neo2 ở đây' } });
    expect(res.status).toBe(200);
    let opts = ((await res.json()) as { segment: { options: Opt[] } }).segment.options;
    expect(opts[0].problems).toEqual(['duplicate_anchor']);
    expect(opts[1].problems.sort()).toEqual(['duplicate_anchor', 'too_few_options']);
    expect(opts[2].problems).toEqual([]);
    expect(opts[0].anchors.vi).toBe('NEO2');
    res = await put(a.pid, a.opts[0], { anchors: { vi: 'neo1' }, texts: { vi: 'có neo1 ở đây' } });
    opts = ((await res.json()) as { segment: { options: Opt[] } }).segment.options;
    expect(opts.map((o) => o.problems)).toEqual([[], ['too_few_options'], []]);
  });

  it('rejects bad bodies with 400', async () => {
    const { a } = await seed();
    for (const body of [{}, { select: false }, { texts: {} }, { texts: { vi: '   ' } }, { texts: { vi: 'x'.repeat(401) } }, { anchors: { vi: '' } }, { texts: { de: 'x' } }, { texts: { vi: 5 } }]) {
      expect((await put(a.pid, a.opts[0], body)).status, JSON.stringify(body)).toBe(400);
    }
    const bad = await PUT(new Request('http://x', { method: 'PUT', body: '{nope', headers: { 'content-type': 'application/json' } }), { params: { id: String(a.pid), optionId: String(a.opts[0]) } });
    expect(bad.status).toBe(400);
  });

  it('404 OPTION_NOT_FOUND for an option of another project or an unknown one', async () => {
    const { a, b } = await seed();
    for (const oid of [b.opts[0], 999999, 'abc']) {
      const res = await put(a.pid, oid, { select: true });
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code: string }).code).toBe('OPTION_NOT_FOUND');
    }
    expect(await selectedOf(b.s1)).toEqual([b.opts[0]]);
    expect((await put(999999, a.opts[0], { select: true })).status).toBe(404);
  });

  it('409 COMMENTING while a comment job is writing options; nothing changes', async () => {
    const { a } = await seed('commenting');
    const res = await put(a.pid, a.opts[1], { select: true, texts: { vi: 'mới' } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('COMMENTING');
    expect(await selectedOf(a.s1)).toEqual([a.opts[0]]);
    const [o] = await query<{ text_vi: string }>('SELECT text_vi FROM comment_options WHERE id = $1', [a.opts[1]]);
    expect(o.text_vi).toBe('câu có neo2 ở đây');
  });

  it('403 for a non-owner', async () => {
    const { a } = await seed();
    Object.assign(process.env, { MODE: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    expect((await put(a.pid, a.opts[1], { select: true }, { cookie })).status).toBe(403);
    expect(await selectedOf(a.s1)).toEqual([a.opts[0]]);
  });

  it('concurrent select calls leave exactly one selected option', async () => {
    for (let i = 0; i < 10; i++) {
      await resetDb();
      const { a } = await seed();
      const res = await Promise.all([put(a.pid, a.opts[1], { select: true }), put(a.pid, a.opts[2], { select: true }), put(a.pid, a.opts[0], { select: true })]);
      expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(await selectedOf(a.s1)).toHaveLength(1);
    }
  }, 60000);
});
