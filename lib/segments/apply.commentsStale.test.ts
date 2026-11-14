import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applySegmentOp, type SegmentOpInput } from './apply';

beforeAll(async () => {
  await createTestDb();
});
afterAll(async () => {
  await closeDb();
});
beforeEach(async () => {
  await resetDb();
  // applySegmentOp clears a stale numbered render under DATA_DIR after each op.
  Object.assign(process.env, { MODE: 'test', DATABASE_URL: 'x', SESSION_SECRET: 's', KEY_ENCRYPTION_SECRET: 'k', DATA_DIR: path.join(tmpdir(), 'apply-comments-stale-unused') });
});

async function setup() {
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ('a@x','A','user') RETURNING id");
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, duration_sec) VALUES ($1,'t','raw',40) RETURNING id", [u.id]);
  const pid = Number(p.id);
  for (let i = 0; i < 4; i++) await query("INSERT INTO segments (project_id, idx, start_sec, end_sec, description) VALUES ($1,$2,$3,$4,'d')", [pid, i + 1, i * 10, (i + 1) * 10]);
  return pid;
}
const flags = async (pid: number) => (await query<{ comments_stale: boolean }>('SELECT comments_stale FROM segments WHERE project_id = $1 ORDER BY idx', [pid])).map((r) => r.comments_stale);

describe('applySegmentOp marks comments_stale on changed segments only', () => {
  it.each<[string, SegmentOpInput, boolean[]]>([
    ['setStart', { op: 'setStart', idx: 3, startSec: 25, expect: { startSec: 20, endSec: 30 } }, [false, true, true, false]],
    ['merge', { op: 'merge', idx: 2, expect: { startSec: 10, endSec: 20 } }, [false, true, false]],
    ['split', { op: 'split', idx: 2, atSec: 15, expect: { startSec: 10, endSec: 20 } }, [false, true, true, false, false]],
  ])('%s', async (_n, op, want) => {
    const pid = await setup();
    await applySegmentOp(pid, op);
    expect(await flags(pid)).toEqual(want);
  });
  it('a second change to an already stale segment flags it again after comments were regenerated', async () => {
    const pid = await setup();
    await applySegmentOp(pid, { op: 'setStart', idx: 3, startSec: 25, expect: { startSec: 20, endSec: 30 } });
    await query('UPDATE segments SET comments_stale = false WHERE project_id = $1', [pid]); // comment run cleared it; stale stays true
    await applySegmentOp(pid, { op: 'setStart', idx: 3, startSec: 24, expect: { startSec: 25, endSec: 30 } });
    expect(await flags(pid)).toEqual([false, true, true, false]);
  });
});
