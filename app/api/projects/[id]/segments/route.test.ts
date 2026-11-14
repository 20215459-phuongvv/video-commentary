import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET as getProject } from '../route';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { GET, PUT } from './route';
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

type Row = { id: number; idx: number; startSec: number; endSec: number; description: string; stale: boolean };

async function seed(duration: number | null = 100, starts = [0, 10, 30, 60]) {
  // Test mode user is the fixed admin; create it by owning the project.
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'Test Admin');
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, duration_sec) VALUES ($1,'t','raw',$2) RETURNING id", [u.id, duration]);
  const pid = Number(p.id);
  for (let i = 0; i < starts.length; i++) {
    await query('INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,$2,$3,$4,$5)', [
      pid, i + 1, starts[i], starts[i + 1] ?? (duration ?? 100), `d${i + 1}`,
    ]);
  }
  return pid;
}
const put = (pid: number | string, body: unknown, headers: Record<string, string> = {}) =>
  PUT(new Request(`http://x/api/projects/${pid}/segments`, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }), { params: { id: String(pid) } });
const get = async (pid: number | string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://x/api/projects/${pid}/segments`, { headers }), { params: { id: String(pid) } });
const list = async (pid: number) => ((await (await get(pid)).json()) as { segments: Row[] }).segments;
const addOption = async (segId: number, no = 1) => query('INSERT INTO comment_options (segment_id, option_no, text_vi) VALUES ($1,$2,$3)', [segId, no, 'x']);

describe('segments API', () => {
  it('merge in the middle renumbers, keeps ids and options of the survivors, and deletes the absorbed segment options', async () => {
    const pid = await seed();
    const before = await list(pid);
    await addOption(before[1].id);
    await addOption(before[2].id);
    await addOption(before[3].id);
    const res = await put(pid, { op: 'merge', idx: 2, expect: { startSec: 10, endSec: 30 } });
    expect(res.status).toBe(200);
    const after = await list(pid);
    expect(after.map((s) => [s.idx, s.startSec, s.endSec])).toEqual([[1, 0, 10], [2, 10, 60], [3, 60, 100]]);
    expect(after[1]).toMatchObject({ id: before[1].id, description: '', stale: true });
    expect(after[2]).toMatchObject({ id: before[3].id, description: 'd4', stale: false });
    const opts = await query<{ segment_id: number }>('SELECT segment_id FROM comment_options ORDER BY segment_id');
    expect(opts.map((o) => Number(o.segment_id))).toEqual([before[1].id, before[3].id]);
    const log = await query<{ action: string }>("SELECT action FROM activity_logs WHERE action LIKE 'segments.%'");
    expect(log.map((l) => l.action)).toEqual(['segments.merge']);
  });

  it('split inserts a segment, shifts later ones (options follow by id) and marks halves stale', async () => {
    const pid = await seed();
    const before = await list(pid);
    await addOption(before[3].id);
    const res = await put(pid, { op: 'split', idx: 2, atSec: 20, expect: { startSec: 10, endSec: 30 } });
    expect(res.status).toBe(200);
    const after = await list(pid);
    expect(after.map((s) => [s.idx, s.startSec, s.endSec, s.stale])).toEqual([[1, 0, 10, false], [2, 10, 20, true], [3, 20, 30, true], [4, 30, 60, false], [5, 60, 100, false]]);
    expect(after[4].id).toBe(before[3].id);
    const [o] = await query<{ segment_id: number }>('SELECT segment_id FROM comment_options');
    expect(Number(o.segment_id)).toBe(before[3].id);
  });

  it('setStart moves the boundary and marks both neighbours stale', async () => {
    const pid = await seed();
    const res = await put(pid, { op: 'setStart', idx: 3, startSec: 28, expect: { startSec: 30, endSec: 60 } });
    expect(res.status).toBe(200);
    const after = await list(pid);
    expect(after.map((s) => [s.startSec, s.endSec, s.stale])).toEqual([[0, 10, false], [10, 28, true], [28, 60, true], [60, 100, false]]);
    expect(after[2].description).toBe('d3');
  });

  it('is idempotent to re-fetch', async () => {
    const pid = await seed();
    await put(pid, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } });
    expect(await list(pid)).toEqual(await list(pid));
  });

  it('rule violations are 422 with the message and leave data untouched', async () => {
    const pid = await seed();
    const before = await list(pid);
    for (const body of [{ op: 'merge', idx: 4, expect: { startSec: 60, endSec: 100 } }, { op: 'setStart', idx: 1, startSec: 3, expect: { startSec: 0, endSec: 10 } }, { op: 'split', idx: 2, atSec: 10, expect: { startSec: 10, endSec: 30 } }, { op: 'setStart', idx: 3, startSec: 61, expect: { startSec: 30, endSec: 60 } }]) {
      const res = await put(pid, body);
      expect(res.status).toBe(422);
      expect(typeof ((await res.json()) as { error: string }).error).toBe('string');
    }
    expect(await list(pid)).toEqual(before);
  });

  it('validates the body (400)', async () => {
    const pid = await seed();
    for (const body of [{}, { op: 'nope' }, { op: 'merge', expect: { startSec: 0, endSec: 1 } }, { op: 'merge', idx: 0, expect: { startSec: 0, endSec: 1 } }, { op: 'merge', idx: 1.5, expect: { startSec: 0, endSec: 1 } }, { op: 'split', idx: 1, expect: { startSec: 0, endSec: 10 } }, { op: 'setStart', idx: 2, startSec: 'a', expect: { startSec: 10, endSec: 30 } }, { op: 'replaceAll', starts: 'x' }]) {
      expect((await put(pid, body)).status).toBe(400);
    }
    const bad = await PUT(new Request('http://x/', { method: 'PUT', body: '{not json', headers: { 'content-type': 'application/json' } }), { params: { id: String(pid) } });
    expect(bad.status).toBe(400);
  });

  it('404 for unknown or non-numeric project; 400 when duration is unknown', async () => {
    expect((await put(9999, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } })).status).toBe(404);
    expect((await get(9999)).status).toBe(404);
    expect((await put('abc', { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } })).status).toBe(404);
    const pid = await seed(null, []);
    expect((await put(pid, { op: 'replaceAll', starts: [0, 5] })).status).toBe(400);
  });

  it('replaceAll builds segments from boundaries without confirmation when nothing would be lost', async () => {
    const pid = await seed(100, []);
    const res = await put(pid, { op: 'replaceAll', starts: [0, 25, 50] });
    expect(res.status).toBe(200);
    expect((await list(pid)).map((s) => [s.idx, s.startSec, s.endSec])).toEqual([[1, 0, 25], [2, 25, 50], [3, 50, 100]]);
  });

  it('replaceAll requires confirm when descriptions or options exist (409), then replaces everything', async () => {
    const pid = await seed();
    const before = await list(pid);
    const res = await put(pid, { op: 'replaceAll', starts: [0, 50] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/confirm/i);
    expect(await list(pid)).toEqual(before);
    await addOption(before[0].id);
    expect((await put(pid, { op: 'replaceAll', starts: [0, 50], confirm: true })).status).toBe(200);
    expect((await list(pid)).map((s) => [s.idx, s.startSec, s.endSec, s.description])).toEqual([[1, 0, 50, ''], [2, 50, 100, '']]);
    expect(await query('SELECT 1 FROM comment_options')).toHaveLength(0);
    // options without descriptions also need confirmation
    const seg = (await list(pid))[0];
    await addOption(seg.id);
    expect((await put(pid, { op: 'replaceAll', starts: [0, 70] })).status).toBe(409);
  });

  it('only the owner or an admin may read or edit', async () => {
    const pid = await seed();
    process.env.MODE = 'production';
    process.env.GOOGLE_CLIENT_ID = 'id';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
    await query("INSERT INTO allowed_emails (email, role, added_by) VALUES ('other@x','user','t')");
    await query("INSERT INTO users (email, name, role) VALUES ('other@x','other','user')");
    const cookie = `${SESSION_COOKIE}=${await signSession('other@x')}`;
    expect([403, 404]).toContain((await get(pid, { cookie })).status);
    expect([403, 404]).toContain((await put(pid, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } }, { cookie })).status);
    expect((await get(pid)).status).toBe(401);
    process.env.MODE = 'test';
    expect(await list(pid)).toHaveLength(4);
  });

  it('requires expect for merge, split and setStart (400)', async () => {
    const pid = await seed();
    for (const body of [{ op: 'merge', idx: 1 }, { op: 'split', idx: 2, atSec: 20 }, { op: 'setStart', idx: 3, startSec: 28 }, { op: 'merge', idx: 1, expect: { startSec: 0 } }]) {
      expect((await put(pid, body)).status).toBe(400);
    }
  });

  const snapshot = async (pid: number) => ({
    segs: await list(pid),
    opts: await query('SELECT segment_id, option_no FROM comment_options ORDER BY id'),
  });

  it('stale expect after another merge shifted indices -> 409, nothing changes', async () => {
    const pid = await seed();
    const segs = await list(pid);
    for (const s of segs) await addOption(s.id);
    expect((await put(pid, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } })).status).toBe(200);
    const before = await snapshot(pid);
    const res = await put(pid, { op: 'merge', idx: 2, expect: { startSec: 10, endSec: 30 } });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/reload/i);
    expect(await snapshot(pid)).toEqual(before);
  });

  it('double click: second identical merge is 409 and only one merge happened', async () => {
    const pid = await seed();
    const segs = await list(pid);
    for (const s of segs) await addOption(s.id);
    const body = { op: 'merge', idx: 2, expect: { startSec: 10, endSec: 30 } };
    expect((await put(pid, body)).status).toBe(200);
    expect((await put(pid, body)).status).toBe(409);
    const after = await list(pid);
    expect(after.map((s) => [s.startSec, s.endSec])).toEqual([[0, 10], [10, 60], [60, 100]]);
    const opts = await query<{ segment_id: number }>('SELECT segment_id FROM comment_options ORDER BY segment_id');
    expect(opts.map((o) => Number(o.segment_id))).toEqual([segs[0].id, segs[1].id, segs[3].id]);
  });

  it('stale split and setStart -> 409 with no writes; missing idx -> 409', async () => {
    const pid = await seed();
    await put(pid, { op: 'merge', idx: 1, expect: { startSec: 0, endSec: 10 } });
    const before = await snapshot(pid);
    expect((await put(pid, { op: 'split', idx: 2, atSec: 20, expect: { startSec: 10, endSec: 30 } })).status).toBe(409);
    expect((await put(pid, { op: 'setStart', idx: 2, startSec: 28, expect: { startSec: 10, endSec: 30 } })).status).toBe(409);
    expect((await put(pid, { op: 'merge', idx: 9, expect: { startSec: 0, endSec: 1 } })).status).toBe(409);
    expect(await snapshot(pid)).toEqual(before);
  });

  it('expect matches at millisecond tolerance', async () => {
    const pid = await seed();
    expect((await put(pid, { op: 'merge', idx: 2, expect: { startSec: 10.0004, endSec: 29.9996 } })).status).toBe(200);
  });
});

describe('segment ops invalidate the numbered render', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'seg-numbered-'));
    process.env.DATA_DIR = dataDir;
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
    delete process.env.DATA_DIR;
  });
  const withNumbered = async () => {
    const pid = await seed();
    const file = path.join(dataDir, String(pid), 'numbered.mp4');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'old render');
    await query('UPDATE projects SET numbered_path = $2 WHERE id = $1', [pid, file]);
    return { pid, file };
  };
  const hasNumbered = async (pid: number) =>
    ((await (await getProject(new Request(`http://x/api/projects/${pid}`), { params: { id: String(pid) } })).json()) as { hasNumbered: boolean }).hasNumbered;

  it.each([
    ['merge', { op: 'merge', idx: 2, expect: { startSec: 10, endSec: 30 } }],
    ['split', { op: 'split', idx: 2, atSec: 20, expect: { startSec: 10, endSec: 30 } }],
    ['setStart', { op: 'setStart', idx: 2, startSec: 12, expect: { startSec: 10, endSec: 30 } }],
    ['replaceAll', { op: 'replaceAll', starts: [0, 50], confirm: true }],
  ])('after a %s the numbered file is gone, numbered_path is null and hasNumbered is false', async (_n, body) => {
    const { pid, file } = await withNumbered();
    expect(await hasNumbered(pid)).toBe(true);
    expect((await put(pid, body)).status).toBe(200);
    expect(existsSync(file)).toBe(false);
    expect((await query<any>('SELECT numbered_path FROM projects WHERE id = $1', [pid]))[0].numbered_path).toBeNull();
    expect(await hasNumbered(pid)).toBe(false);
  });

  it('a rejected op (STALE) keeps the numbered render', async () => {
    const { pid, file } = await withNumbered();
    const res = await put(pid, { op: 'merge', idx: 2, expect: { startSec: 11, endSec: 30 } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'STALE' });
    expect(existsSync(file)).toBe(true);
  });
});
