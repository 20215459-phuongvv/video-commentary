import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { loadExportRows } from './rows';

beforeAll(async () => { await createTestDb(); });
afterAll(async () => { await closeDb(); });
beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, { MODE: 'test', SESSION_SECRET: 'test-secret-0123456789-0123456789-abcdef', KEY_ENCRYPTION_SECRET: 'k'.repeat(32), DATABASE_URL: 'postgres://unused' });
});

async function project() {
  const { upsertUser } = await import('@/lib/auth/provider');
  const u = await upsertUser('test-admin@local', 'admin', 'U');
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode) VALUES ($1,'t','raw') RETURNING id", [u.id]);
  return Number(p.id);
}
async function seg(pid: number, idx: number, start: number, end: number, desc: string | null, stale = false) {
  const [s] = await query<{ id: number }>('INSERT INTO segments (project_id, idx, start_sec, end_sec, description, comments_stale) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [pid, idx, start, end, desc, stale]);
  return Number(s.id);
}
const opt = (sid: number, no: number, selected: boolean, problems = '{}') =>
  query('INSERT INTO comment_options (segment_id, option_no, selected, text_vi, text_es, text_pt, problems) VALUES ($1,$2,$3,$4,$5,$6,$7)', [sid, no, selected, `v${no}`, `e${no}`, `p${no}`, problems]);

describe('loadExportRows', () => {
  it('returns selected texts in idx order, missing and warnings', async () => {
    const pid = await project();
    const s2 = await seg(pid, 2, 10, 20, 'b');
    const s1 = await seg(pid, 1, 0, 10, 'a');
    const s3 = await seg(pid, 3, 20, 30, 'c');
    await seg(pid, 4, 30, 40, null);
    const s5 = await seg(pid, 5, 40, 50, 'e', true);
    await opt(s1, 1, false); await opt(s1, 2, true);
    await opt(s2, 1, true, '{too_long_es}');
    await opt(s3, 1, false);
    await opt(s5, 1, true);
    const r = await loadExportRows(pid);
    expect(r.rows.map((x) => [x.startSec, x.description, x.vi])).toEqual([[0, 'a', 'v2'], [10, 'b', 'v1'], [40, 'e', 'v1']]);
    expect(r.missing).toEqual([3, 4]);
    expect(r.warnings).toEqual([
      { idx: 2, code: 'PROBLEMS' },
      { idx: 4, code: 'EMPTY_DESCRIPTION' },
      { idx: 5, code: 'COMMENTS_STALE' },
    ]);
  });
});
